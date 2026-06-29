const express = require('express');
const cors = require('cors');
require('dotenv').config();

// Fail fast if JWT_SECRET is missing — a missing secret would let the server
// start but every authenticated request would crash inside authMiddleware.
if (!process.env.JWT_SECRET) {
  console.error('FATAL: JWT_SECRET environment variable is not set. Refusing to start.');
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

// Routes
app.use('/api/auth',      require('./routes/auth'));
app.use('/api/tasks',     require('./routes/tasks'));
app.use('/api/teams',     require('./routes/teams'));
app.use('/api/dashboard', require('./routes/dashboard'));

app.get('/', (_req, res) => {
  res.json({ message: 'TaskFlow API is running' });
});

// Centralised error handler — catches anything passed via next(err)
app.use((err, _req, res, _next) => {
  console.error('Unhandled error:', err.stack);
  res.status(500).json({ message: 'An unexpected server error occurred' });
});

app.listen(PORT, () => {
  console.log(`TaskFlow server running on port ${PORT}`);
});
