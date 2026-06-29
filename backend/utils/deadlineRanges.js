/**
 * Utility helpers for deadline-based query filtering.
 *
 * The tasks route accepts a ?dueDate= query param ('today' | 'week' | 'overdue').
 * Rather than computing these date boundaries inline inside the route handler,
 * we centralise them here so the same logic can be tested independently and
 * reused if new endpoints ever need it.
 */

/**
 * Return the start-of-today and start-of-tomorrow as ISO strings.
 * Used for "due today" filtering — we want tasks whose deadline falls
 * within the current calendar day, not just "within 24 hours".
 */
const getTodayRange = () => {
  const start = new Date();
  start.setHours(0, 0, 0, 0);

  const end = new Date(start);
  end.setDate(end.getDate() + 1);

  return { start: start.toISOString(), end: end.toISOString() };
};

/**
 * Return start-of-today and start-of-next-week as ISO strings.
 * Tasks with deadlines in this window appear in the "due this week" filter.
 */
const getWeekRange = () => {
  const start = new Date();
  start.setHours(0, 0, 0, 0);

  const end = new Date(start);
  end.setDate(end.getDate() + 7);

  return { start: start.toISOString(), end: end.toISOString() };
};

/**
 * Return the current moment as an ISO string.
 * Tasks whose deadline is before this point (and aren't completed) are overdue.
 */
const getNow = () => new Date().toISOString();

module.exports = { getTodayRange, getWeekRange, getNow };
