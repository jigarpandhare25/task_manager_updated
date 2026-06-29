const express = require('express');
const router = express.Router();
const db = require('../db');
const authMiddleware = require('../authMiddleware');
const { getWeekRange, getNow } = require('../utils/deadlineRanges');

// GET /api/dashboard
router.get('/', authMiddleware, async (req, res) => {
  const userId = req.user.id;

  try {
    // Reusable FROM/WHERE fragment — the same access rule (own tasks + team tasks)
    // applies to every sub-query on this endpoint
    const baseQuery = `
      FROM tasks t
      WHERE (t.user_id = $1 OR t.team_id IN (SELECT team_id FROM team_members WHERE user_id = $1))
    `;

    const [statusCounts, priorityCounts, overdueResult, totalResult, upcomingResult] =
      await Promise.all([
        db.query(`SELECT status, COUNT(*)::int AS count ${baseQuery} GROUP BY status`, [userId]),
        db.query(`SELECT priority, COUNT(*)::int AS count ${baseQuery} GROUP BY priority`, [userId]),
        db.query(
          `SELECT COUNT(*)::int AS count ${baseQuery} AND t.deadline < $2 AND t.status != 'completed'`,
          [userId, getNow()]
        ),
        db.query(`SELECT COUNT(*)::int AS count ${baseQuery}`, [userId]),
        // Upcoming: next 7 days, not yet completed, limited to 5 for the dashboard widget
        db.query(
          `SELECT t.*, tm.name AS team_name
           FROM tasks t
           LEFT JOIN teams tm ON t.team_id = tm.id
           WHERE (t.user_id = $1 OR t.team_id IN (SELECT team_id FROM team_members WHERE user_id = $1))
             AND t.deadline >= $2 AND t.deadline <= $3 AND t.status != 'completed'
           ORDER BY t.deadline ASC
           LIMIT 5`,
          [userId, getNow(), getWeekRange().end]
        ),
      ]);

    const stats = {
      totalTasks: totalResult.rows[0]?.count || 0,
      overdueTasks: overdueResult.rows[0]?.count || 0,
      statusBreakdown: { pending: 0, in_progress: 0, completed: 0 },
      priorityBreakdown: { low: 0, medium: 0, high: 0 },
      upcomingTasks: upcomingResult.rows,
    };

    statusCounts.rows.forEach(({ status, count }) => {
      if (status in stats.statusBreakdown) stats.statusBreakdown[status] = count;
    });

    priorityCounts.rows.forEach(({ priority, count }) => {
      if (priority in stats.priorityBreakdown) stats.priorityBreakdown[priority] = count;
    });

    res.json(stats);
  } catch (error) {
    console.error('Dashboard stats error:', error.message);
    res.status(500).json({ message: 'Failed to load dashboard statistics' });
  }
});

module.exports = router;
