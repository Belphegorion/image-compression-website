'use strict';

const bcrypt = require('bcryptjs');
const jwt    = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const db     = require('./db');

const JWT_SECRET  = process.env.JWT_SECRET || 'compress-compare-dev-secret-2025';
const JWT_EXPIRES = '7d';
const SALT_ROUNDS = 10;

// ── Register ───────────────────────────────────────────────────────────────

async function register(username, email, password) {
  if (!username || !email || !password) {
    throw Object.assign(new Error('All fields are required'), { status: 400 });
  }
  if (username.length < 3 || username.length > 30) {
    throw Object.assign(new Error('Username must be 3–30 characters'), { status: 400 });
  }
  if (!/^[a-zA-Z0-9_]+$/.test(username)) {
    throw Object.assign(new Error('Username can only contain letters, numbers, and underscores'), { status: 400 });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.toLowerCase())) {
    throw Object.assign(new Error('Invalid email address'), { status: 400 });
  }
  if (password.length < 8) {
    throw Object.assign(new Error('Password must be at least 8 characters'), { status: 400 });
  }

  const existing = db.prepare('SELECT id FROM users WHERE username = ? OR email = ?').get(username, email);
  if (existing) {
    throw Object.assign(new Error('Username or email already exists'), { status: 409 });
  }

  const hashedPassword = await bcrypt.hash(password, SALT_ROUNDS);
  const id = uuidv4();

  db.prepare('INSERT INTO users (id, username, email, password) VALUES (?, ?, ?, ?)')
    .run(id, username, email.toLowerCase(), hashedPassword);

  const token = jwt.sign({ userId: id, username }, JWT_SECRET, { expiresIn: JWT_EXPIRES });

  // Store session
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, id, expiresAt);

  return { token, user: { id, username, email: email.toLowerCase() } };
}

// ── Login ──────────────────────────────────────────────────────────────────

async function login(usernameOrEmail, password) {
  if (!usernameOrEmail || !password) {
    throw Object.assign(new Error('Email/username and password are required'), { status: 400 });
  }

  const user = db.prepare('SELECT * FROM users WHERE username = ? OR email = ?')
    .get(usernameOrEmail, usernameOrEmail.toLowerCase());

  if (!user) {
    throw Object.assign(new Error('Invalid credentials'), { status: 401 });
  }

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) {
    throw Object.assign(new Error('Invalid credentials'), { status: 401 });
  }

  const token = jwt.sign({ userId: user.id, username: user.username }, JWT_SECRET, { expiresIn: JWT_EXPIRES });

  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, user.id, expiresAt);

  return { token, user: { id: user.id, username: user.username, email: user.email } };
}

// ── Verify token middleware ────────────────────────────────────────────────

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }

  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET);

    // Check session exists and is not expired
    const session = db.prepare(
      "SELECT * FROM sessions WHERE token = ? AND expires_at > datetime('now')"
    ).get(token);

    if (!session) {
      return res.status(401).json({ error: 'Session expired or revoked' });
    }

    req.user = { id: payload.userId, username: payload.username };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

// ── Logout ─────────────────────────────────────────────────────────────────

function logout(token) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

// ── Get user profile ───────────────────────────────────────────────────────

function getProfile(userId) {
  const user = db.prepare('SELECT id, username, email, created_at FROM users WHERE id = ?').get(userId);
  if (!user) throw Object.assign(new Error('User not found'), { status: 404 });
  return user;
}

module.exports = { register, login, authMiddleware, logout, getProfile };
