const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../db');
const authMiddleware = require('../authMiddleware');

/**
 * Sign a JWT payload and return the token.
 * Extracted from the route handlers because both /register and /login need it —
 * keeping it here avoids duplicating the sign options in two places.
 */
const signToken = (payload) =>
  new Promise((resolve, reject) => {
    jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '24h' }, (err, token) => {
      if (err) reject(err);
      else resolve(token);
    });
  });

// POST /api/auth/register
router.post('/register', async (req, res) => {
  const { username, email, password } = req.body;

  if (!username || !email || !password) {
    return res.status(400).json({ message: 'Username, email and password are all required' });
  }

  try {
    // Check for existing account before hashing to avoid unnecessary bcrypt work
    const existing = await db.query(
      'SELECT email, username FROM users WHERE email = $1 OR username = $2',
      [email.toLowerCase(), username.toLowerCase()]
    );

    if (existing.rows.length > 0) {
      const taken = existing.rows[0];
      const field = taken.email === email.toLowerCase() ? 'Email' : 'Username';
      return res.status(400).json({ message: `${field} is already registered` });
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const { rows } = await db.query(
      'INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3) RETURNING id, username, email, created_at',
      [username, email.toLowerCase(), passwordHash]
    );
    const user = rows[0];

    const token = await signToken({ id: user.id, username: user.username, email: user.email });
    res.status(201).json({ token, user });
  } catch (error) {
    console.error('Registration error:', error.message);
    res.status(500).json({ message: 'Failed to create account — please try again' });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  const { emailOrUsername, password } = req.body;

  if (!emailOrUsername || !password) {
    return res.status(400).json({ message: 'Email/username and password are required' });
  }

  try {
    const { rows } = await db.query(
      'SELECT * FROM users WHERE email = $1 OR username = $2',
      [emailOrUsername.toLowerCase(), emailOrUsername.toLowerCase()]
    );

    if (rows.length === 0) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    const user = rows[0];
    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    const token = await signToken({ id: user.id, username: user.username, email: user.email });
    res.json({
      token,
      user: { id: user.id, username: user.username, email: user.email, created_at: user.created_at },
    });
  } catch (error) {
    console.error('Login error:', error.message);
    res.status(500).json({ message: 'Login failed — please try again' });
  }
});

// GET /api/auth/me
router.get('/me', authMiddleware, async (req, res) => {
  try {
    const { rows } = await db.query(
      'SELECT id, username, email, created_at FROM users WHERE id = $1',
      [req.user.id]
    );
    res.json(rows[0]);
  } catch (error) {
    console.error('Fetch user error:', error.message);
    res.status(500).json({ message: 'Failed to load user profile' });
  }
});

module.exports = router;
