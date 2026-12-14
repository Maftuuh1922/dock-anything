#!/usr/bin/env node
/*
 * DockAnything reference HTTP server — zero dependencies.
 *
 *   GET  /            -> demo page
 *   GET  /engine/*    -> engine + editor scripts
 *   GET  /dock-anything.embed.js -> the embed bundle (ticket #16, Fase 7)
 *   GET  /doc[?file=<name>] -> sample.docx bytes, or a workspace document
 *   POST /save        -> store edited DOCX (raw body)
 *
 * Run:  node server/http.js [port]
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const DOCS = require('./docs');

const ROOT = path.join(__dirname, '..');
const SAVE_DIR = path.join(ROOT, 'server', 'saved');
const DOCX_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_BODY = 50 * 1024 * 1024;

const SAMPLE_CANDIDATES = [
  path.join(ROOT, 'demo', 'sample.docx'),
  '/data/home/superdoc-embed/examples/shared/sample.docx',
];
const SAMPLE = SAMPLE_CANDIDATES.find((p) => fs.existsSync(p));

const STATIC = {
  '/': { file: path.join(ROOT, 'demo', 'index.html'), type: 'text/html; charset=utf-8' },
  '/standalone': { file: path.join(ROOT, 'demo', 'standalone.html'), type: 'text/html; charset=utf-8' },
  '/standalone.html': { file: path.join(ROOT, 'demo', 'standalone.html'), type: 'text/html; charset=utf-8' },
  '/dock-anything.js': { file: path.join(ROOT, 'editor', 'dock-anything.js'), type: 'application/javascript; charset=utf-8' },
  '/dock-anything.embed.js': { file: path.join(ROOT, 'dist', 'dock-anything.embed.js'), type: 'application/javascript; charset=utf-8' },
  '/engine/zip.js': { file: path.join(ROOT, 'engine', 'zip.js'), type: 'application/javascript; charset=utf-8' },
  '/engine/xml.js': { file: path.join(ROOT, 'engine', 'xml.js'), type: 'application/javascript; charset=utf-8' },
  '/engine/docx.js': { file: path.join(ROOT, 'engine', 'docx.js'), type: 'application/javascript; charset=utf-8' },
  '/engine/ops.js': { file: path.join(ROOT, 'engine', 'ops.js'), type: 'application/javascript; charset=utf-8' },
  '/engine/pdf-writer.js': { file: path.join(ROOT, 'engine', 'pdf-writer.js'), type: 'application/javascript; charset=utf-8' },
  '/engine/doc-api.js': { file: path.join(ROOT, 'engine', 'doc-api.js'), type: 'application/javascript; charset=utf-8' },
  '/dock-anything.standalone.js': { file: path.join(ROOT, 'dist', 'dock-anything.standalone.js'), type: 'application/javascript; charset=utf-8' },
};

function send(res, code, body, ctype) {
  res.writeHead(code, { 'Content-Type': ctype, 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendJson(res, code, obj) {
  send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8');
}

const api = require('./api');
const TENANT = require('../lib/tenant');

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const route = `${req.method} ${url.pathname}`;

  const isDocsStoreRoute =
    route === 'POST /api/v1/docs' ||
    /^\/api\/v1\/docs\/[a-z0-9]{8,40}$/i.test(url.pathname) ||
    /^\/api\/v1\/docs\/[a-z0-9]{8,40}\/(meta|share)$/i.test(url.pathname) ||
    (req.method === 'GET' && /^\/api\/v1\/docs\/[a-z0-9]{8,40}\/versions(?:\/\d+)?$/i.test(url.pathname) && !!DOCS.meta(url.pathname.split('/')[4])) ||
    url.pathname.startsWith('/api/v1/share/');
  if (url.pathname.startsWith('/api/') && !isDocsStoreRoute) {
    api.handle(req, res, url).catch((err) => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    });
    return;
  }

  if (route === 'GET /standalone' || route === 'GET /standalone.html') {
    const f = STATIC['/standalone'];
    if (!fs.existsSync(f.file)) return sendJson(res, 404, { ok: false, error: 'demo/standalone.html missing' });
    return send(res, 200, fs.readFileSync(f.file), f.type);
  }

  if (route === 'GET /' || route === 'GET /index.html') {
    const f = STATIC['/'];
    if (!fs.existsSync(f.file)) return sendJson(res, 404, { ok: false, error: 'demo/index.html missing' });
    return send(res, 200, fs.readFileSync(f.file), f.type);
  }

  if (route.startsWith('GET /engine/') || route === 'GET /dock-anything.js' || route === 'GET /dock-anything.embed.js' || route === 'GET /dock-anything.standalone.js') {
    const f = STATIC[url.pathname];
    if (!f || !fs.existsSync(f.file)) return sendJson(res, 404, { ok: false, error: 'not found: ' + url.pathname });
    return send(res, 200, fs.readFileSync(f.file), f.type);
  }

  if (route === 'GET /doc') {
    // Embed support (ticket #16): ?file=<workspace-relative .docx> loads
    // that document into the editor instead of the sample. Same confinement
    // rule as the REST API — relative to the workspace, traversal rejected,
    // 404 when missing. Without ?file= the sample.
    // Per-tenant keys (ticket #17): when enforcement is on, ?key= must be
    // a valid key and the file resolves inside that tenant's workspace.
    const rel = url.searchParams.get('file');
    let ws = path.resolve(process.env.DOCK_WORKSPACE || process.cwd());
    if (TENANT.enforcementOn()) {
      const tenant = TENANT.resolveKey(url.searchParams.get('key'));
      if (!tenant) return sendJson(res, 401, { ok: false, error: 'API key required: add ?key=<tenant key> to the editor URL' });
      ws = tenant.workspace;
    }
    let file = SAMPLE;
    let name = 'sample.docx';
    if (rel) {
      if (path.isAbsolute(rel)) return sendJson(res, 400, { ok: false, error: 'file must be relative to the server working directory' });
      const abs = path.resolve(ws, rel);
      const check = path.relative(ws, abs);
      if (check.startsWith('..') || path.isAbsolute(check)) {
        return sendJson(res, 400, { ok: false, error: 'file escapes the server working directory: ' + rel });
      }
      if (!fs.existsSync(abs)) return sendJson(res, 404, { ok: false, error: 'file not found: ' + rel });
      file = abs;
      name = path.basename(abs);
    }
    if (!file) return sendJson(res, 404, { ok: false, error: 'no sample.docx found' });
    const bytes = fs.readFileSync(file);
    res.writeHead(200, {
      'Content-Type': DOCX_CT,
      'Content-Length': bytes.length,
      'Content-Disposition': 'inline; filename="' + name + '"',
      'Cache-Control': 'no-store',
    });
    return res.end(bytes);
  }

  if (route === 'POST /save') {
    // Per-tenant keys (ticket #17): once enforcement is on, an anonymous
    // save is refused — the editor page appends ?key= to the save URL.
    if (TENANT.enforcementOn() && !TENANT.resolveKey(url.searchParams.get('key'))) {
      return sendJson(res, 401, { ok: false, error: 'API key required: add ?key=<tenant key> to the save URL' });
    }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) req.destroy();
      else chunks.push(c);
    });
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (body.length < 4 || body[0] !== 0x50 || body[1] !== 0x4b) {
        return sendJson(res, 415, { ok: false, error: 'not a DOCX (zip) file' });
      }
      fs.mkdirSync(SAVE_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
      const name = `${stamp}-${crypto.randomBytes(3).toString('hex')}.docx`;
      fs.writeFileSync(path.join(SAVE_DIR, name), body);
      return sendJson(res, 200, { ok: true, saved: name, bytes: body.length });
    });
    return;
  }

  // --- document store: versions + share links ---------------------------
  const readAll = (fn) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
    req.on('end', () => fn(Buffer.concat(chunks)));
  };
  const DOCX = DOCX_CT;

  if (route === 'POST /api/v1/docs') {
    return readAll((body) => {
      let name = 'Dokumen';
      try { name = JSON.parse(body.toString('utf8')).name || name; } catch (e) { /* default */ }
      const m = DOCS.create(name);
      sendJson(res, 201, { ok: true, id: m.id, name: m.name, rev: 0 });
    });
  }
  let dm = /^\/api\/v1\/docs\/([a-z0-9]{8,40})$/i.exec(url.pathname);
  if (dm) {
    const docId = dm[1];
    if (req.method === 'GET') {
      const bytes = DOCS.latest(docId);
      if (!bytes) return sendJson(res, 404, { ok: false, error: 'no saved version yet' });
      res.writeHead(200, { 'Content-Type': DOCX, 'Content-Length': bytes.length, 'Cache-Control': 'no-store' });
      return res.end(bytes);
    }
    if (req.method === 'PUT' || req.method === 'POST') {
      return readAll((body) => {
        if (body.length < 4 || body[0] !== 0x50 || body[1] !== 0x4b) return sendJson(res, 415, { ok: false, error: 'not a DOCX (zip) file' });
        try { const m = DOCS.save(docId, body); sendJson(res, 200, { ok: true, id: docId, rev: m.rev, updatedAt: m.updatedAt }); }
        catch (e) { sendJson(res, e.code === 'NOT_FOUND' ? 404 : 400, { ok: false, error: e.message }); }
      });
    }
  }
  let dmeta = /^\/api\/v1\/docs\/([a-z0-9]{8,40})\/meta$/i.exec(url.pathname);
  if (dmeta && req.method === 'GET') {
    const m = DOCS.meta(dmeta[1]);
    return m ? sendJson(res, 200, { ok: true, doc: m }) : sendJson(res, 404, { ok: false, error: 'not found' });
  }
  let dvers = /^\/api\/v1\/docs\/([a-z0-9]{8,40})\/versions(?:\/(\d+))?$/i.exec(url.pathname);
  if (dvers && req.method === 'GET') {
    if (!dvers[2]) {
      const list = DOCS.versions(dvers[1]);
      return list ? sendJson(res, 200, { ok: true, versions: list }) : sendJson(res, 404, { ok: false, error: 'not found' });
    }
    const bytes = DOCS.version(dvers[1], dvers[2]);
    if (!bytes) return sendJson(res, 404, { ok: false, error: 'version not found' });
    res.writeHead(200, { 'Content-Type': DOCX, 'Content-Length': bytes.length });
    return res.end(bytes);
  }
  let dshare = /^\/api\/v1\/docs\/([a-z0-9]{8,40})\/share$/i.exec(url.pathname);
  if (dshare && req.method === 'POST') {
    return readAll((body) => {
      let mode = 'view';
      try { mode = JSON.parse(body.toString('utf8') || '{}').mode || mode; } catch (e) { /* default */ }
      let ttlDays = 0;
      try { ttlDays = Number(JSON.parse(body.toString('utf8') || '{}').ttlDays) || 0; } catch (e) { /* default */ }
      try {
        const s = DOCS.share(dshare[1], mode, ttlDays * 86400000);
        sendJson(res, 200, { ok: true, token: s.token, mode: s.mode, url: '/api/v1/share/' + s.token });
      } catch (e) { sendJson(res, 404, { ok: false, error: e.message }); }
    });
  }
  let dpublic = /^\/api\/v1\/share\/([a-z0-9]{8,40})$/i.exec(url.pathname);
  if (dpublic) {
    if (req.method === 'DELETE') {
      return sendJson(res, DOCS.revoke(dpublic[1]) ? 200 : 404, { ok: true });
    }
    const s = DOCS.shared(dpublic[1]);
    if (s && s.expired) return sendJson(res, 410, { ok: false, error: 'share link expired' });
    if (!s) return sendJson(res, 404, { ok: false, error: 'share link not found' });
    res.writeHead(200, { 'Content-Type': DOCX, 'Content-Length': s.bytes.length, 'Cache-Control': 'no-store', 'X-Dock-Mode': s.mode });
    return res.end(s.bytes);
  }

  sendJson(res, 404, { ok: false, error: `not found: ${route}` });
});

const numericArg = process.argv.slice(2).reverse().find((a) => /^\d+$/.test(a));
const port = Number(numericArg) || Number(process.env.PORT) || 8000;
const host = process.env.HOST || '127.0.0.1';
api.handle.onRestartRequested = (result) => {
  try {
    const { spawn } = require('node:child_process');
    console.log(`dock-anything: updated to ${result.newVersion || 'latest'}, restarting on http://${host}:${port}...`);
    server.close(() => {
      const child = spawn(process.execPath, [__filename, String(port)], {
        detached: true,
        stdio: 'ignore',
        env: Object.assign({}, process.env, { PORT: String(port), HOST: host }),
      });
      child.unref();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2500).unref();
  } catch (_) {}
};

server.listen(port, host, () => {
  console.log(`dock-anything: http://${host}:${port}`);
});
