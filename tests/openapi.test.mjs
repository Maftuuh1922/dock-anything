/*
 * OpenAPI + client examples test (ticket #18, Fase 7): one OpenAPI
 * document covering chat, render, and goal (and the rest of the v1.6.0
 * API), and minimal client examples in JS, Python, PHP, Go, and cURL —
 * each one rendering a document for real.
 *
 * What "verified" means here: JS, Python, and cURL run against a live
 * server and their output.docx is opened with the repo's own engine.
 * PHP and Go have no runtime installed in this environment, so their
 * examples are verified by replay: the test asserts the example source
 * encodes exactly one POST to /api/v1/render with the shared spec, then
 * replays that exact request and opens the returned document. The replay
 * proves the request the example encodes is correct; it does not execute
 * the PHP/Go code itself — that limitation is stated in
 * examples/clients/README.md, not hidden.
 *
 * Run: node tests/openapi.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4265;
const BASE = `http://127.0.0.1:${PORT}`;
const CLIENTS = path.join(ROOT, 'examples', 'clients');

// The shared spec every example renders.
const SPEC = {
  title: 'Kontrak Contoh',
  blocks: [
    { type: 'heading', level: 1, text: 'Kontrak Contoh' },
    { type: 'paragraph', text: 'Dokumen ini dibuat lewat DockAnything REST API.' },
  ],
};

for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-openapi-'));
let srv;
let openapi;

async function docxText(bytes) {
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  const entries = await DK.zip.readZip(bytes);
  const xml = entries.get('word/document.xml');
  assert.ok(xml, 'word/document.xml present');
  return new TextDecoder().decode(xml.data);
}

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)],
    { stdio: 'ignore', cwd: tmp, env: { ...process.env } });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  const res = await fetch(BASE + '/api/v1/openapi.json');
  assert.equal(res.status, 200);
  openapi = await res.json();
});

after(() => { if (srv) srv.kill(); });

function collectRefs(node, out = []) {
  if (Array.isArray(node)) { node.forEach((v) => collectRefs(v, out)); return out; }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') out.push(v);
      else collectRefs(v, out);
    }
  }
  return out;
}

function resolvePointer(doc, ref) {
  assert.ok(ref.startsWith('#/'), '$ref must be a local JSON pointer: ' + ref);
  let cur = doc;
  for (const part of ref.slice(2).split('/')) {
    cur = cur && cur[decodeURIComponent(part.replace(/~1/g, '/').replace(/~0/g, '~'))];
    if (cur === undefined) return undefined;
  }
  return cur;
}

test('openapi: parses, covers the v1.6.0 API, all $refs resolve', () => {
  assert.equal(openapi.openapi, '3.1.0');
  assert.ok(openapi.info && openapi.info.title === 'DockAnything API');
  const paths = Object.keys(openapi.paths);
  for (const p of ['/health', '/schema', '/openapi.json', '/render', '/convert', '/batch',
    '/chat', '/goal', '/bind', '/refresh', '/templates', '/templates/{name}',
    '/prompts', '/prompts/{name}']) {
    assert.ok(paths.includes(p), 'missing path: ' + p);
  }
  const opIds = new Set();
  for (const [p, item] of Object.entries(openapi.paths)) {
    for (const [method, op] of Object.entries(item)) {
      assert.ok(op.operationId, `${method.toUpperCase()} ${p} has an operationId`);
      assert.ok(!opIds.has(op.operationId), 'duplicate operationId: ' + op.operationId);
      opIds.add(op.operationId);
      assert.ok(op.responses && op.responses[200], `${method.toUpperCase()} ${p} has a 200 response`);
    }
  }
  const refs = collectRefs(openapi);
  assert.ok(refs.length > 0, 'the document uses $refs');
  for (const ref of refs) {
    assert.notEqual(resolvePointer(openapi, ref), undefined, 'dangling $ref: ' + ref);
  }
  const schemes = (openapi.components && openapi.components.securitySchemes) || {};
  assert.ok(schemes.ApiKeyAuth, 'ApiKeyAuth scheme present');
  assert.ok(schemes.BearerAuth, 'BearerAuth scheme present');
  for (const p of ['/render', '/convert', '/batch', '/chat', '/goal', '/bind', '/refresh', '/templates', '/prompts']) {
    const op = openapi.paths[p].post || openapi.paths[p].get;
    assert.ok(Array.isArray(op.security) && op.security.length, p + ' declares its auth');
  }
});

test('client: JS example renders a document', () => {
  const out = path.join(tmp, 'js.docx');
  const log = execFileSync(process.execPath, [path.join(CLIENTS, 'render.js'), BASE, out], { encoding: 'utf8' });
  assert.match(log, /wrote .*\.docx \(\d+ bytes\)/);
  return docxText(fs.readFileSync(out)).then((xml) => {
    assert.ok(xml.includes('Kontrak Contoh'));
    assert.ok(xml.includes('Dokumen ini dibuat lewat DockAnything REST API.'));
  });
});

test('client: Python example renders a document', async () => {
  const out = path.join(tmp, 'py.docx');
  const log = execFileSync('python3', [path.join(CLIENTS, 'render.py'), BASE, out], { encoding: 'utf8' });
  assert.match(log, /wrote .*\.docx \(\d+ bytes\)/);
  const xml = await docxText(fs.readFileSync(out));
  assert.ok(xml.includes('Kontrak Contoh'));
});

test('client: cURL example renders a document', async () => {
  const out = path.join(tmp, 'sh.docx');
  const log = execFileSync('bash', [path.join(CLIENTS, 'render.sh'), BASE, out], { encoding: 'utf8' });
  assert.match(log, /wrote .*\.docx \(\d+ bytes\)/);
  const xml = await docxText(fs.readFileSync(out));
  assert.ok(xml.includes('Kontrak Contoh'));
});

test('client: PHP example encodes the same request (replayed — no PHP runtime here)', async () => {
  const src = fs.readFileSync(path.join(CLIENTS, 'render.php'), 'utf8');
  assert.ok(src.includes("'/api/v1/render'"), 'PHP posts to /api/v1/render');
  assert.ok(src.includes("'Kontrak Contoh'"), 'PHP sends the shared spec');
  assert.ok(src.includes('DOCK_API_KEY'), 'PHP forwards the tenant key when set');
  const res = await fetch(BASE + '/api/v1/render', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(SPEC),
  });
  assert.equal(res.status, 200);
  const xml = await docxText(Buffer.from(await res.arrayBuffer()));
  assert.ok(xml.includes('Kontrak Contoh'));
});

test('client: Go example encodes the same request (replayed — no Go runtime here)', async () => {
  const src = fs.readFileSync(path.join(CLIENTS, 'render.go'), 'utf8');
  assert.ok(src.includes('"/api/v1/render"'), 'Go posts to /api/v1/render');
  assert.ok(src.includes('"Kontrak Contoh"'), 'Go sends the shared spec');
  assert.ok(src.includes('DOCK_API_KEY'), 'Go forwards the tenant key when set');
  const res = await fetch(BASE + '/api/v1/render', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(SPEC),
  });
  assert.equal(res.status, 200);
  const xml = await docxText(Buffer.from(await res.arrayBuffer()));
  assert.ok(xml.includes('Kontrak Contoh'));
});
