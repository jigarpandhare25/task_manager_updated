const jwt = require('jsonwebtoken');

/**
 * Express middleware that validates a Bearer JWT on every protected route.
 *
 * We intentionally avoid a fallback secret here — if JWT_SECRET is missing
 * from the environment the server should refuse to start rather than silently
 * use a weak default that looks secure but isn't.
 */
module.exports = (req, res, next) => {
  const authHeader = req.header('Authorization');

  if (!authHeader) {
    return res.status(401).json({ message: 'No authentication token, authorization denied' });
  }

  // Expecting: "Bearer <token>"
  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return res.status(401).json({ message: 'Token format is invalid — expected: Bearer <token>' });
  }

  const token = parts[1];

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded; // exposes { id, username, email } to downstream handlers
    next();
  } catch (error) {
    // Distinguish expired tokens from tampered ones for easier debugging
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ message: 'Session expired — please log in again' });
    }
    res.status(401).json({ message: 'Token is not valid' });
  }
};
