#!/usr/bin/env node
/*
 * Accounts and per-document comments for DockAnything.
 *
 * Uses Node's built-in SQLite (node:sqlite, Node >= 22.5) so the package stays
 * dependency-free. Passwords are hashed with scrypt + per-user salt; sessions
 * are opaque random tokens stored as SHA-256 hashes with an expiry.
 *
 * Tables
 *   users(id, email, name, hash, salt, created_at)
 *   sessions(token_hash, user_id, expires_at, created_at)
 *   comments(id, doc_id, block_id, user_id, body, resolved, created_at, updated_at)
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (e) {
  DatabaseSync = null;
}

const SESSION_DAYS = 30;
const MAX_BODY = 4000;

function dataDir() {
  const dir = process.env.DOCK_DATA_DIR || path.join(process.cwd(), 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function open(file) {
  if (!DatabaseSync) throw new Error('node:sqlite is unavailable (Node >= 22.5 required)');
  const db = new DatabaseSync(file || path.join(dataDir(), 'accounts.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id TEXT NOT NULL,
      block_id TEXT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS comments_doc ON comments(doc_id, created_at);
    CREATE TABLE IF NOT EXISTS shares (
      token TEXT PRIMARY KEY,
      doc_id TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT,
      filename TEXT,
      bytes BLOB NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS versions_doc ON versions(doc_id, id DESC);
  `);
  return db;
}

function scrypt(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function normEmail(email) { return String(email || '').trim().toLowerCase(); }
function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
function now() { return new Date().toISOString(); }

class Accounts {
  constructor(file) {
    this.db = open(file);
  }

  /** Create a user. Throws EMAIL_TAKEN / WEAK_PASSWORD / INVALID_EMAIL. */
  signup({ email, password, name }) {
    const mail = normEmail(email);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) throw Object.assign(new Error('invalid email'), { code: 'INVALID_EMAIL' });
    if (String(password || '').length < 8) throw Object.assign(new Error('password must be at least 8 characters'), { code: 'WEAK_PASSWORD' });
    const exists = this.db.prepare('SELECT id FROM users WHERE email = ?').get(mail);
    if (exists) throw Object.assign(new Error('email already registered'), { code: 'EMAIL_TAKEN' });
    const salt = crypto.randomBytes(16).toString('hex');
    const display = String(name || mail.split('@')[0]).trim().slice(0, 60) || 'Pengguna';
    const info = this.db.prepare('INSERT INTO users (email, name, hash, salt, created_at) VALUES (?,?,?,?,?)')
      .run(mail, display, scrypt(password, salt), salt, now());
    return this.issue(Number(info.lastInsertRowid));
  }

  /** Verify credentials and open a session. */
  login({ email, password }) {
    const row = this.db.prepare('SELECT * FROM users WHERE email = ?').get(normEmail(email));
    if (!row) throw Object.assign(new Error('email or password is wrong'), { code: 'BAD_CREDENTIALS' });
    const got = Buffer.from(scrypt(password, row.salt), 'hex');
    const want = Buffer.from(row.hash, 'hex');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      throw Object.assign(new Error('email or password is wrong'), { code: 'BAD_CREDENTIALS' });
    }
    return this.issue(row.id);
  }

  issue(userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
    this.db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?,?,?,?)')
      .run(sha256(token), userId, expires, now());
    const user = this.db.prepare('SELECT id, email, name, created_at FROM users WHERE id = ?').get(userId);
    return { token, expires, user };
  }

  /** Resolve a session token to a user, or null. */
  me(token) {
    if (!token) return null;
    const row = this.db.prepare('SELECT s.expires_at, u.id, u.email, u.name, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').get(sha256(token));
    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
      return null;
    }
    return { id: row.id, email: row.email, name: row.name, created_at: row.created_at };
  }

  logout(token) {
    if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  }

  listComments(docId) {
    return this.db.prepare(`
      SELECT c.id, c.doc_id AS docId, c.block_id AS blockId, c.body, c.resolved,
             c.created_at AS createdAt, c.updated_at AS updatedAt,
             u.id AS userId, u.name AS author
      FROM comments c JOIN users u ON u.id = c.user_id
      WHERE c.doc_id = ? ORDER BY c.id ASC`).all(String(docId))
      .map((r) => Object.assign({}, r, { resolved: !!r.resolved, mine: false }));
  }

  addComment({ docId, blockId, body, user }) {
    const text = String(body || '').trim();
    if (!text) throw Object.assign(new Error('comment body is empty'), { code: 'EMPTY_COMMENT' });
    if (text.length > MAX_BODY) throw Object.assign(new Error('comment is too long'), { code: 'COMMENT_TOO_LONG' });
    if (!docId) throw Object.assign(new Error('doc id is required'), { code: 'NO_DOC' });
    const info = this.db.prepare('INSERT INTO comments (doc_id, block_id, user_id, body, resolved, created_at, updated_at) VALUES (?,?,?,?,0,?,?)')
      .run(String(docId), blockId ? String(blockId) : null, user.id, text, now(), now());
    return this.db.prepare(`
      SELECT c.id, c.doc_id AS docId, c.block_id AS blockId, c.body, c.resolved,
             c.created_at AS createdAt, c.updated_at AS updatedAt,
             u.id AS userId, u.name AS author
      FROM comments c JOIN users u ON u.id = c.user_id WHERE c.id = ?`).get(Number(info.lastInsertRowid));
  }

  /** One comment by id (owner check lives at the API boundary), or null. */
  getComment(id) {
    return this.db.prepare(`
      SELECT c.id, c.doc_id AS docId, c.block_id AS blockId, c.user_id AS userId,
             c.body, c.resolved, c.created_at AS createdAt, c.updated_at AS updatedAt
      FROM comments c WHERE c.id = ?`).get(Number(id)) || null;
  }

  /** Only the author may resolve/delete; returns null when not found or not mine. */
  updateComment(id, user, patch) {
    const row = this.db.prepare('SELECT * FROM comments WHERE id = ?').get(Number(id));
    if (!row || row.user_id !== user.id) return null;
    const resolved = patch && patch.resolved != null ? (patch.resolved ? 1 : 0) : row.resolved;
    const body = patch && patch.body != null ? String(patch.body).trim().slice(0, MAX_BODY) : row.body;
    this.db.prepare('UPDATE comments SET resolved = ?, body = ?, updated_at = ? WHERE id = ?')
      .run(resolved, body, now(), Number(id));
    return this.db.prepare(`
      SELECT c.id, c.doc_id AS docId, c.block_id AS blockId, c.body, c.resolved,
             c.created_at AS createdAt, c.updated_at AS updatedAt,
             u.id AS userId, u.name AS author
      FROM comments c JOIN users u ON u.id = c.user_id WHERE c.id = ?`)
      .get(Number(id));
  }

  deleteComment(id, user) {
    const row = this.db.prepare('SELECT * FROM comments WHERE id = ?').get(Number(id));
    if (!row || row.user_id !== user.id) return false;
    this.db.prepare('DELETE FROM comments WHERE id = ?').run(Number(id));
    return true;
  }

  // --- share links ---------------------------------------------------
  createShare(docId, user) {
    const token = crypto.randomBytes(18).toString('base64url');
    this.db.prepare('INSERT INTO shares (token, doc_id, user_id, created_at, revoked) VALUES (?,?,?,?,0)')
      .run(token, String(docId), user.id, now());
    return { token, doc: String(docId), url: '/api/v1/shares/' + token };
  }

  shareByToken(token) {
    const row = this.db.prepare('SELECT s.doc_id AS docId, s.revoked, s.created_at AS createdAt, u.name AS owner FROM shares s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(String(token));
    if (!row || row.revoked) return null;
    return row;
  }

  revokeShare(token, user) {
    const row = this.db.prepare('SELECT * FROM shares WHERE token = ?').get(String(token));
    if (!row || row.user_id !== user.id) return false;
    this.db.prepare('UPDATE shares SET revoked = 1 WHERE token = ?').run(String(token));
    return true;
  }

  // --- version history -----------------------------------------------
  addVersion({ docId, user, label, filename, bytes }) {
    if (!bytes || !bytes.length) throw Object.assign(new Error('empty document'), { code: 'EMPTY_VERSION' });
    const info = this.db.prepare('INSERT INTO versions (doc_id, user_id, label, filename, bytes, created_at) VALUES (?,?,?,?,?,?)')
      .run(String(docId), user.id, (label || '').slice(0, 120) || null, filename || null, bytes, now());
    return { id: Number(info.lastInsertRowid), doc: String(docId), bytes: bytes.length, label: label || null, createdAt: now() };
  }

  listVersions(docId) {
    return this.db.prepare(`SELECT v.id, v.doc_id AS docId, v.label, v.filename, length(v.bytes) AS bytes,
      v.created_at AS createdAt, u.name AS author FROM versions v JOIN users u ON u.id = v.user_id
      WHERE v.doc_id = ? ORDER BY v.id DESC LIMIT 50`).all(String(docId));
  }

  getVersion(docId, id) {
    const row = this.db.prepare('SELECT id, doc_id AS docId, label, filename, bytes, created_at AS createdAt FROM versions WHERE id = ? AND doc_id = ?')
      .get(Number(id), String(docId));
    return row || null;
  }

  close() { try { this.db.close(); } catch (e) { /* ignore */ } }
}

function parseCookie(header, name) {
  const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]+)').exec(String(header || ''));
  return m ? decodeURIComponent(m[1]) : null;
}

function sessionCookie(token, expires) {
  return 'dock_session=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Lax; Expires=' + new Date(expires).toUTCString();
}

function clearCookie() {
  return 'dock_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
}

module.exports = { Accounts, parseCookie, sessionCookie, clearCookie, MAX_BODY };
