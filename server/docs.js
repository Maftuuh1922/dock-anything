#!/usr/bin/env node
/*
 * Document store with versions and read-only share links.
 *
 * Layout under data/docs:
 *   <id>/meta.json          { id, name, createdAt, updatedAt, rev }
 *   <id>/v<rev>.docx        immutable snapshot per save
 *   shares.json             { token: { doc, mode, createdAt } }
 *
 * Ids and tokens are random hex; nothing user-supplied is used as a path.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const DIR = process.env.DOCK_DOCS_DIR || path.join(ROOT, 'data', 'docs');

function ensure() { fs.mkdirSync(DIR, { recursive: true }); }
function id(prefix) { return prefix + crypto.randomBytes(8).toString('hex'); }
function safe(idv) { return typeof idv === 'string' && /^[a-z0-9]{8,40}$/i.test(idv) ? idv : null; }
function docDir(docId) { const d = safe(docId); if (!d) throw Object.assign(new Error('bad id'), { code: 'BAD_ID' }); return path.join(DIR, d); }

function meta(docId) {
  const file = path.join(docDir(docId), 'meta.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function create(name) {
  ensure();
  const docId = id('d');
  const dir = path.join(DIR, docId);
  fs.mkdirSync(dir, { recursive: true });
  const m = { id: docId, name: String(name || 'Dokumen').slice(0, 200), createdAt: Date.now(), updatedAt: Date.now(), rev: 0 };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(m, null, 2));
  return m;
}

function save(docId, bytes) {
  const dir = docDir(docId);
  const m = meta(docId);
  if (!m) throw Object.assign(new Error('document not found'), { code: 'NOT_FOUND' });
  const rev = m.rev + 1;
  fs.writeFileSync(path.join(dir, `v${rev}.docx`), bytes);
  m.rev = rev;
  m.updatedAt = Date.now();
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(m, null, 2));
  return m;
}

function latest(docId) {
  const m = meta(docId);
  if (!m || !m.rev) return null;
  return fs.readFileSync(path.join(docDir(docId), `v${m.rev}.docx`));
}

function version(docId, rev) {
  const m = meta(docId);
  const r = Number(rev);
  if (!m || !Number.isInteger(r) || r < 1 || r > m.rev) return null;
  const file = path.join(docDir(docId), `v${r}.docx`);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

function versions(docId) {
  const m = meta(docId);
  if (!m) return null;
  const out = [];
  for (let r = m.rev; r >= 1; r--) {
    const file = path.join(docDir(docId), `v${r}.docx`);
    if (!fs.existsSync(file)) continue;
    const st = fs.statSync(file);
    out.push({ rev: r, bytes: st.size, savedAt: st.mtimeMs });
  }
  return out;
}

function sharesFile() { ensure(); return path.join(DIR, 'shares.json'); }
function readShares() {
  try { return JSON.parse(fs.readFileSync(sharesFile(), 'utf8')); } catch (e) { return {}; }
}
function writeShares(obj) { fs.writeFileSync(sharesFile(), JSON.stringify(obj, null, 2)); }

function share(docId, mode, ttlMs) {
  if (!meta(docId)) throw Object.assign(new Error('document not found'), { code: 'NOT_FOUND' });
  const token = id('s');
  const all = readShares();
  const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : 0;
  all[token] = {
    doc: docId,
    mode: mode === 'comment' ? 'comment' : 'view',
    createdAt: Date.now(),
    expiresAt: ttl ? Date.now() + ttl : 0,
  };
  writeShares(all);
  audit(docId, 'share', { token, mode: all[token].mode, expiresAt: all[token].expiresAt });
  return { token, mode: all[token].mode, expiresAt: all[token].expiresAt };
}

function revoke(token) {
  const all = readShares();
  const key = safe(token);
  if (!key || !all[key]) return false;
  const doc = all[key].doc;
  delete all[key];
  writeShares(all);
  audit(doc, 'revoke-share', { token: key });
  return true;
}

function audit(docId, action, extra) {
  try {
    ensure();
    fs.appendFileSync(path.join(DIR, 'audit.jsonl'),
      JSON.stringify({ at: new Date().toISOString(), doc: docId, action, ...(extra || {}) }) + '\n');
  } catch (e) { /* audit must never break the request */ }
}

function shared(token) {
  const all = readShares();
  const rec = all[safe(token)];
  if (!rec) return null;
  if (rec.expiresAt && Date.now() > rec.expiresAt) return { expired: true };
  const bytes = latest(rec.doc);
  return bytes ? { bytes, mode: rec.mode, doc: rec.doc } : null;
}

module.exports = { DIR, create, save, latest, version, versions, meta, share, shared, revoke, audit };
