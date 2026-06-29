const express = require('express');
const router = express.Router();
const db = require('../db');
const authMiddleware = require('../authMiddleware');

// GET /api/teams
router.get('/', authMiddleware, async (req, res) => {
  const userId = req.user.id;

  try {
    const result = await db.query(
      `SELECT t.*,
              u.username AS owner_username,
              (SELECT COUNT(*)::int FROM team_members WHERE team_id = t.id) AS members_count,
              (SELECT COUNT(*)::int FROM tasks       WHERE team_id = t.id) AS tasks_count
       FROM teams t
       JOIN team_members tm ON t.id = tm.team_id
       JOIN users u         ON t.owner_id = u.id
       WHERE tm.user_id = $1
       ORDER BY t.created_at DESC`,
      [userId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Fetch teams error:', error.message);
    res.status(500).json({ message: 'Failed to load teams' });
  }
});

// POST /api/teams
router.post('/', authMiddleware, async (req, res) => {
  const { name } = req.body;
  const userId = req.user.id;

  if (!name || !name.trim()) {
    return res.status(400).json({ message: 'Team name is required' });
  }

  try {
    // Wrap in a transaction so we never end up with a team that has no members
    await db.query('BEGIN');
    const { rows } = await db.query(
      'INSERT INTO teams (name, owner_id) VALUES ($1, $2) RETURNING *',
      [name.trim(), userId]
    );
    const newTeam = rows[0];

    await db.query(
      'INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)',
      [newTeam.id, userId]
    );
    await db.query('COMMIT');

    // Fetch the team with owner name so the frontend can render it immediately
    const teamResult = await db.query(
      `SELECT t.*, u.username AS owner_username, 1 AS members_count, 0 AS tasks_count
       FROM teams t JOIN users u ON t.owner_id = u.id
       WHERE t.id = $1`,
      [newTeam.id]
    );
    res.status(201).json(teamResult.rows[0]);
  } catch (error) {
    await db.query('ROLLBACK');
    console.error('Create team error:', error.message);
    res.status(500).json({ message: 'Failed to create team' });
  }
});

// GET /api/teams/:id/members
router.get('/:id/members', authMiddleware, async (req, res) => {
  const teamId = req.params.id;
  const userId = req.user.id;

  try {
    // Only team members may view the member list
    const isMember = await db.query(
      'SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2',
      [teamId, userId]
    );
    if (isMember.rows.length === 0) {
      return res.status(403).json({ message: 'Access denied — you are not a member of this team' });
    }

    const result = await db.query(
      `SELECT u.id, u.username, u.email, u.created_at
       FROM users u
       JOIN team_members tm ON u.id = tm.user_id
       WHERE tm.team_id = $1
       ORDER BY u.username ASC`,
      [teamId]
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Fetch team members error:', error.message);
    res.status(500).json({ message: 'Failed to load team members' });
  }
});

// POST /api/teams/:id/members
router.post('/:id/members', authMiddleware, async (req, res) => {
  const teamId = req.params.id;
  const { identifier } = req.body; // username or email
  const userId = req.user.id;

  if (!identifier || !identifier.trim()) {
    return res.status(400).json({ message: 'A username or email address is required' });
  }

  try {
    const teamCheck = await db.query('SELECT 1 FROM teams WHERE id = $1', [teamId]);
    if (teamCheck.rows.length === 0) {
      return res.status(404).json({ message: 'Team not found' });
    }

    // Only existing members can invite others (prevents outsiders from adding themselves)
    const isMember = await db.query(
      'SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2',
      [teamId, userId]
    );
    if (isMember.rows.length === 0) {
      return res.status(403).json({ message: 'You must be a team member to invite others' });
    }

    const userResult = await db.query(
      'SELECT id, username, email FROM users WHERE email = $1 OR username = $2',
      [identifier.toLowerCase(), identifier.toLowerCase()]
    );
    if (userResult.rows.length === 0) {
      return res.status(404).json({ message: 'No user found with that username or email' });
    }

    const target = userResult.rows[0];

    const alreadyMember = await db.query(
      'SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2',
      [teamId, target.id]
    );
    if (alreadyMember.rows.length > 0) {
      return res.status(400).json({ message: `${target.username} is already a member of this team` });
    }

    await db.query('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [teamId, target.id]);

    res.status(201).json({
      message: `${target.username} has been added to the team`,
      user: { id: target.id, username: target.username, email: target.email },
    });
  } catch (error) {
    console.error('Add team member error:', error.message);
    res.status(500).json({ message: 'Failed to add team member' });
  }
});

// DELETE /api/teams/:id/members/:targetUserId
router.delete('/:id/members/:targetUserId', authMiddleware, async (req, res) => {
  const teamId = req.params.id;
  const targetUserId = parseInt(req.params.targetUserId);
  const userId = req.user.id;

  try {
    const teamResult = await db.query('SELECT * FROM teams WHERE id = $1', [teamId]);
    if (teamResult.rows.length === 0) {
      return res.status(404).json({ message: 'Team not found' });
    }
    const team = teamResult.rows[0];

    const isOwner = team.owner_id === userId;
    const isSelf  = targetUserId === userId;

    if (!isOwner && !isSelf) {
      return res.status(403).json({ message: 'Only the team owner can remove other members' });
    }

    const memberCheck = await db.query(
      'SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2',
      [teamId, targetUserId]
    );
    if (memberCheck.rows.length === 0) {
      return res.status(404).json({ message: 'That user is not a member of this team' });
    }

    // Owners must delete the team rather than leave — otherwise the team would
    // exist with no one able to manage it
    if (isSelf && isOwner) {
      return res.status(400).json({
        message: 'Team owners cannot leave — please delete the team instead',
      });
    }

    await db.query('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [teamId, targetUserId]);

    // Unassign any tasks in this team that were assigned to the removed member
    await db.query(
      'UPDATE tasks SET assigned_to = NULL WHERE team_id = $1 AND assigned_to = $2',
      [teamId, targetUserId]
    );

    res.json({ message: 'Member removed from team', userId: targetUserId });
  } catch (error) {
    console.error('Remove team member error:', error.message);
    res.status(500).json({ message: 'Failed to remove team member' });
  }
});

module.exports = router;
