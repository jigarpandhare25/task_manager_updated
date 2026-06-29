const express = require('express');
const router = express.Router();
const db = require('../db');
const authMiddleware = require('../authMiddleware');
const { getTodayRange, getWeekRange, getNow } = require('../utils/deadlineRanges');

/**
 * The SELECT fragment used whenever we return a task to the frontend.
 * Joining users and teams here means components always get display names
 * (owner_username, assignee_username, team_name) without needing a second
 * request — a deliberate trade-off favouring fewer round-trips over minimal
 * query complexity.
 */
const TASK_SELECT = `
  SELECT t.*,
         u.username        AS owner_username,
         assignee.username AS assignee_username,
         tm.name           AS team_name
  FROM tasks t
  LEFT JOIN users  u        ON t.user_id     = u.id
  LEFT JOIN users  assignee ON t.assigned_to = assignee.id
  LEFT JOIN teams  tm       ON t.team_id     = tm.id
`;

/** Fetch a single fully-joined task row by its id. */
const fetchFullTask = (taskId) =>
  db.query(`${TASK_SELECT} WHERE t.id = $1`, [taskId]).then((r) => r.rows[0]);

// GET /api/tasks
router.get('/', authMiddleware, async (req, res) => {
  const userId = req.user.id;
  const { status, priority, teamId, search, dueDate } = req.query;

  try {
    // Base clause: personal tasks + any task belonging to a team the user is in
    let queryText = `
      ${TASK_SELECT}
      WHERE (t.user_id = $1 OR t.team_id IN (SELECT team_id FROM team_members WHERE user_id = $1))
    `;
    const queryParams = [userId];
    let p = 2; // next parameter index

    if (status) {
      queryText += ` AND t.status = $${p++}`;
      queryParams.push(status);
    }

    if (priority) {
      queryText += ` AND t.priority = $${p++}`;
      queryParams.push(priority);
    }

    if (teamId) {
      if (teamId === 'personal') {
        queryText += ' AND t.team_id IS NULL';
      } else {
        queryText += ` AND t.team_id = $${p++}`;
        queryParams.push(parseInt(teamId));
      }
    }

    if (search) {
      queryText += ` AND (t.title ILIKE $${p} OR t.description ILIKE $${p})`;
      queryParams.push(`%${search}%`);
      p++;
    }

    // Deadline range filtering uses the utility helpers so the date math
    // stays consistent with the dashboard endpoint.
    if (dueDate === 'today') {
      const { start, end } = getTodayRange();
      queryText += ` AND t.deadline >= $${p++} AND t.deadline < $${p++}`;
      queryParams.push(start, end);
    } else if (dueDate === 'week') {
      const { start, end } = getWeekRange();
      queryText += ` AND t.deadline >= $${p++} AND t.deadline < $${p++}`;
      queryParams.push(start, end);
    } else if (dueDate === 'overdue') {
      queryText += ` AND t.deadline < $${p++} AND t.status != 'completed'`;
      queryParams.push(getNow());
    }

    queryText += ' ORDER BY t.deadline ASC NULLS LAST, t.created_at DESC';

    const result = await db.query(queryText, queryParams);
    res.json(result.rows);
  } catch (error) {
    console.error('Fetch tasks error:', error.message);
    res.status(500).json({ message: 'Failed to load tasks' });
  }
});

// POST /api/tasks
router.post('/', authMiddleware, async (req, res) => {
  const userId = req.user.id;
  const { title, description, priority, status, deadline, team_id, assigned_to } = req.body;

  if (!title) {
    return res.status(400).json({ message: 'Task title is required' });
  }

  try {
    if (team_id) {
      // Verify the creator is actually a member of the target team before
      // allowing them to add tasks to it
      const memberCheck = await db.query(
        'SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2',
        [team_id, userId]
      );
      if (memberCheck.rows.length === 0) {
        return res.status(403).json({ message: 'You are not a member of this team' });
      }
    }

    const { rows } = await db.query(
      `INSERT INTO tasks (user_id, team_id, title, description, priority, status, deadline, assigned_to)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        userId,
        team_id   || null,
        title,
        description || '',
        priority  || 'medium',
        status    || 'pending',
        deadline  || null,
        assigned_to || null,
      ]
    );

    // Return the full joined row so the frontend can update its state without
    // a separate GET request
    const task = await fetchFullTask(rows[0].id);
    res.status(201).json(task);
  } catch (error) {
    console.error('Create task error:', error.message);
    res.status(500).json({ message: 'Failed to create task' });
  }
});

// PUT /api/tasks/:id
router.put('/:id', authMiddleware, async (req, res) => {
  const taskId = req.params.id;
  const userId = req.user.id;
  const { title, description, priority, status, deadline, team_id, assigned_to } = req.body;

  try {
    const taskResult = await db.query('SELECT * FROM tasks WHERE id = $1', [taskId]);
    if (taskResult.rows.length === 0) {
      return res.status(404).json({ message: 'Task not found' });
    }
    const task = taskResult.rows[0];

    // Access check: either the task owner or any member of the task's team may edit it
    let hasAccess = task.user_id === userId;
    if (!hasAccess && task.team_id) {
      const memberCheck = await db.query(
        'SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2',
        [task.team_id, userId]
      );
      hasAccess = memberCheck.rows.length > 0;
    }

    if (!hasAccess) {
      return res.status(403).json({ message: 'You do not have permission to edit this task' });
    }

    await db.query(
      `UPDATE tasks
       SET title       = $1,
           description = $2,
           priority    = $3,
           status      = $4,
           deadline    = $5,
           team_id     = $6,
           assigned_to = $7,
           updated_at  = CURRENT_TIMESTAMP
       WHERE id = $8`,
      [
        title       !== undefined ? title       : task.title,
        description !== undefined ? description : task.description,
        priority    !== undefined ? priority    : task.priority,
        status      !== undefined ? status      : task.status,
        deadline    !== undefined ? deadline    : task.deadline,
        team_id     !== undefined ? (team_id || null)      : task.team_id,
        assigned_to !== undefined ? (assigned_to || null)  : task.assigned_to,
        taskId,
      ]
    );

    const updated = await fetchFullTask(taskId);
    res.json(updated);
  } catch (error) {
    console.error('Update task error:', error.message);
    res.status(500).json({ message: 'Failed to update task' });
  }
});

// DELETE /api/tasks/:id
router.delete('/:id', authMiddleware, async (req, res) => {
  const taskId = req.params.id;
  const userId = req.user.id;

  try {
    const taskResult = await db.query('SELECT * FROM tasks WHERE id = $1', [taskId]);
    if (taskResult.rows.length === 0) {
      return res.status(404).json({ message: 'Task not found' });
    }
    const task = taskResult.rows[0];

    // Only the task creator or the owning team's creator can delete a task
    let canDelete = task.user_id === userId;
    if (!canDelete && task.team_id) {
      const teamOwner = await db.query(
        'SELECT owner_id FROM teams WHERE id = $1',
        [task.team_id]
      );
      canDelete = teamOwner.rows[0]?.owner_id === userId;
    }

    if (!canDelete) {
      return res.status(403).json({ message: 'Only the task creator or team owner can delete this task' });
    }

    await db.query('DELETE FROM tasks WHERE id = $1', [taskId]);
    res.json({ message: 'Task deleted', id: parseInt(taskId) });
  } catch (error) {
    console.error('Delete task error:', error.message);
    res.status(500).json({ message: 'Failed to delete task' });
  }
});

module.exports = router;
