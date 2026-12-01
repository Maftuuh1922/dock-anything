/*
 * DockAnything — per-tenant API keys + workspace isolation (ticket #17, Fase 7).
 *
 * One key per tenant, each separately revocable; the key only ever unlocks
 * that tenant's workspace — on every surface (REST, embed, MCP). The store
 * lives outside any tenant workspace (default ~/.config/dock-anything/
 * keys.json, like the AI provider config in server/chat.js; override with
 * DOCK_KEYS_FILE) and keeps only SHA-256 hashes, never the key itself —
 * a created key is shown once and cannot be recovered from the file.
 *
 * Enforcement rule (documented, no silent behaviour): enforcement is ON
 * when the store holds at least one non-revoked key. With no keys at all
 * the server stays open, as before — creating the first key turns
 * enforcement on. Public routes (health, openapi.json, the API index)
 * never need a key; everything else needs a valid, non-revoked one.
 *
 * Key transport: `Authorization: Bearer <key>` or `X-API-Key: <key>` on
 * REST; `?key=` on the embed/editor URLs. MCP takes its tenant from the
 * environment (DOCK_TENANT_KEY, or DOCK_API_KEY) and refuses to start on
 * an invalid or revoked key.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const DEFAULT_KEYS_FILE = path.join(os.homedir(), '.config', 'dock-anything', 'keys.json');

function keysFile(opts) {
  return (opts && opts.keysFile) || process.env.DOCK_KEYS_FILE || DEFAULT_KEYS_FILE;
}

function loadStore(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && typeof data === 'object' && Array.isArray(data.keys)) return data;
  } catch (e) { /* missing or corrupt store reads as empty */ }
  return { version: 1, keys: [] };
}

function saveStore(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function hashKey(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}

function publicRec(r) {
  return {
    id: r.id,
    tenant: r.tenant,
    workspace: r.workspace,
    created: r.created,
    revoked: !!r.revoked,
    revokedAt: r.revokedAt || null,
  };
}

function createKey(opts) {
  const o = opts || {};
  const tenant = String(o.tenant || '').trim();
  if (!tenant) throw new Error('tenant is required: dock keys create <tenant> [--workspace dir]');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tenant)) {
    throw new Error('tenant must be a name (letters, digits, . _ -): ' + tenant);
  }
  const file = keysFile(o);
  const store = loadStore(file);
  const active = store.keys.find((k) => k.tenant === tenant && !k.revoked);
  if (active) {
    throw new Error(`tenant '${tenant}' already has an active key (id ${active.id}) — revoke it first`);
  }
  const workspace = path.resolve(o.workspace || process.env.DOCK_WORKSPACE || process.cwd());
  const key = 'dk_' + crypto.randomBytes(18).toString('hex');
  const rec = {
    id: 'key_' + crypto.randomBytes(6).toString('hex'),
    tenant,
    workspace,
    keyHash: hashKey(key),
    created: new Date().toISOString(),
    revoked: false,
    revokedAt: null,
  };
  store.keys.push(rec);
  saveStore(file, store);
  return Object.assign(publicRec(rec), { key });
}

function listKeys(opts) {
  return loadStore(keysFile(opts)).keys.map(publicRec);
}

function revokeKey(opts) {
  const o = opts || {};
  const q = String(o.tenant || o.id || o.key || '').trim();
  if (!q) throw new Error('revoke needs a tenant, key id, or key value');
  const file = keysFile(o);
  const store = loadStore(file);
  let rec = store.keys.find((k) => !k.revoked && (k.tenant === q || k.id === q));
  if (!rec && o.key) {
    const h = hashKey(o.key);
    rec = store.keys.find((k) => !k.revoked && k.keyHash === h);
  }
  if (!rec) throw new Error(`no active key found for '${q}'`);
  rec.revoked = true;
  rec.revokedAt = new Date().toISOString();
  saveStore(file, store);
  return publicRec(rec);
}

/** Resolve a presented key to its tenant record, or null (unknown/revoked/empty). */
function resolveKey(key, opts) {
  if (!key) return null;
  const store = loadStore(keysFile(opts));
  const hash = Buffer.from(hashKey(key), 'utf8');
  for (const k of store.keys) {
    if (k.revoked) continue;
    const stored = Buffer.from(String(k.keyHash || ''), 'utf8');
    if (stored.length === hash.length && crypto.timingSafeEqual(stored, hash)) {
      return publicRec(k);
    }
  }
  return null;
}

/** True when the store holds at least one non-revoked key (enforcement on). */
function enforcementOn(opts) {
  return loadStore(keysFile(opts)).keys.some((k) => !k.revoked);
}

/** The key a REST request presents: Bearer token or X-API-Key header. */
function keyFromHeaders(headers) {
  const h = headers || {};
  const auth = h.authorization || h.Authorization || '';
  const m = /^Bearer\s+(.+)$/.exec(String(auth).trim());
  if (m) return m[1].trim();
  return (h['x-api-key'] || h['X-API-Key'] || '').toString().trim() || null;
}

/**
 * Resolve a workspace-relative file for a tenant (or for the anonymous
 * caller when rec is null): absolute path, or throws when the path is
 * absolute or escapes the workspace. The single rule every surface uses.
 */
function resolveTenantFile(rec, rel, fallbackWs) {
  const base = path.resolve(rec ? rec.workspace : (fallbackWs || process.cwd()));
  const r = String(rel == null ? '' : rel);
  if (path.isAbsolute(r)) throw new Error('file must be relative to the workspace');
  const abs = path.resolve(base, r);
  const check = path.relative(base, abs);
  if (check.startsWith('..') || path.isAbsolute(check)) {
    throw new Error('file escapes the workspace: ' + r);
  }
  return abs;
}

module.exports = {
  DEFAULT_KEYS_FILE,
  keysFile,
  createKey,
  listKeys,
  revokeKey,
  resolveKey,
  enforcementOn,
  keyFromHeaders,
  resolveTenantFile,
};
