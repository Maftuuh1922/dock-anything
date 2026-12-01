#!/usr/bin/env node
/*
 * DockAnything reference HTTP server — zero dependencies.
 *
 *   GET  /            -> demo page
 *   GET  /engine/*    -> engine + editor scripts
 *   GET  /doc         -> sample.docx bytes
 *   POST /save        -> store edited DOCX (raw body)
 *
 * Run:  node server/http.js [port]
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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
  '/dock-anything.js': { file: path.join(ROOT, 'editor', 'dock-anything.js'), type: 'application/javascript; charset=utf-8' },
  '/engine/zip.js': { file: path.join(ROOT, 'engine', 'zip.js'), type: 'application/javascript; charset=utf-8' },
  '/engine/xml.js': { file: path.join(ROOT, 'engine', 'xml.js'), type: 'application/javascript; charset=utf-8' },
  '/engine/docx.js': { file: path.join(ROOT, 'engine', 'docx.js'), type: 'application/javascript; charset=utf-8' },
  '/engine/ops.js': { file: path.join(ROOT, 'engine', 'ops.js'), type: 'application/javascript; charset=utf-8' },
};

function send(res, code, body, ctype) {
  res.writeHead(code, { 'Content-Type': ctype, 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendJson(res, code, obj) {
  send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8');
}

const api = require('./api');

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const route = `${req.method} ${url.pathname}`;

  if (url.pathname.startsWith('/api/')) {
    api.handle(req, res, url).catch((err) => {
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    });
    return;
  }

  if (route === 'GET /' || route === 'GET /index.html') {
    const f = STATIC['/'];
    if (!fs.existsSync(f.file)) return sendJson(res, 404, { ok: false, error: 'demo/index.html missing' });
    return send(res, 200, fs.readFileSync(f.file), f.type);
  }

  if (route.startsWith('GET /engine/') || route === 'GET /dock-anything.js') {
    const f = STATIC[url.pathname];
    if (!f || !fs.existsSync(f.file)) return sendJson(res, 404, { ok: false, error: 'not found: ' + url.pathname });
    return send(res, 200, fs.readFileSync(f.file), f.type);
  }

  if (route === 'GET /doc') {
    if (!SAMPLE) return sendJson(res, 404, { ok: false, error: 'no sample.docx found' });
    const bytes = fs.readFileSync(SAMPLE);
    res.writeHead(200, {
      'Content-Type': DOCX_CT,
      'Content-Length': bytes.length,
      'Content-Disposition': 'inline; filename="sample.docx"',
      'Cache-Control': 'no-store',
    });
    return res.end(bytes);
  }

  if (route === 'POST /save') {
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

  sendJson(res, 404, { ok: false, error: `not found: ${route}` });
});

const numericArg = process.argv.slice(2).reverse().find((a) => /^\d+$/.test(a));
const port = Number(numericArg) || Number(process.env.PORT) || 8000;
const host = process.env.HOST || '127.0.0.1';
server.listen(port, host, () => {
  console.log(`dock-anything: http://${host}:${port}`);
});
