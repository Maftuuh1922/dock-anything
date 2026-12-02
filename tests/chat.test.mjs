/*
 * Chat test: AI chat while editing (server/chat.js + REST + MCP + CLI).
 *
 *   node tests/chat.test.mjs
 *
 * Covers:
 *   - local (offline) intents: summary, wordcount, structure, find,
 *     replace (tracked), insert paragraph (tracked)
 *   - verify-before-save: a document containing a `___` placeholder refuses
 *     to save and reports FAIL, leaving the file byte-identical
 *   - provider mode against a fake OpenAI-compatible HTTP server spawned
 *     inside this test: request shape (Authorization header present, model,
 *     envelope parsing), unknown-op rejection, key never logged
 *   - REST: GET /api/v1/chat probe, POST /api/v1/chat (spec + file modes,
 *     traversal rejection, verify-FAIL -> 422)
 *   - MCP: tools/list contains dock_chat, one dock_chat call works
 *   - CLI: runChat() one-shot via server/chat-cli.js
 *   - editor: node --check on editor/dock-anything.js (no browser UI test
 *     in this environment — see the report)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const BLOCKS = require(path.join(ROOT, 'server', 'blocks.js'));
const { handleChat, getCapabilities } = require(path.join(ROOT, 'server', 'chat.js'));
const { runChat } = require(path.join(ROOT, 'server', 'chat-cli.js'));

const SPEC = {
  title: 'Dokumen Uji Chat',
  blocks: [
    { type: 'heading', level: 1, text: 'Ringkasan' },
    { type: 'paragraph', text: 'Apel apel APEL tiga apel.' },
    { type: 'paragraph', text: 'Apel lagi di paragraf kedua.' },
    { type: 'paragraph', text: 'Penutup dokumen uji.' },
  ],
};

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function docTextOf(base64) {
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(Buffer.from(base64, 'base64')));
  return BLOCKS.DK.ops.docText(doc);
}

async function docXmlOf(base64) {
  const entries = await BLOCKS.DK.zip.readZip(Buffer.from(base64, 'base64'));
  return new TextDecoder().decode(entries.get('word/document.xml').data);
}

// --- temp workspaces -------------------------------------------------------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-chat-'));
const apiDir = path.join(tmp, 'api');
const mcpDir = path.join(tmp, 'mcp');
fs.mkdirSync(apiDir, { recursive: true });
fs.mkdirSync(mcpDir, { recursive: true });

async function writeDocx(dir, name, spec) {
  const bytes = await BLOCKS.toDocx(spec);
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

// --- fake OpenAI-compatible provider ---------------------------------------

let providerScenario = 'replace';
let lastProviderRequest = null;
const provider = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    lastProviderRequest = { url: req.url, headers: req.headers, body };
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (providerScenario === 'replace') {
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: JSON.stringify({
          reply: 'Mengganti apel dengan mangga.',
          actions: [{ op: 'replace', args: { find: 'apel', replace: 'mangga', all: true } }],
        }) } }],
      }));
    } else if (providerScenario === 'unknown-op') {
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: JSON.stringify({
          reply: 'Melakukan sesuatu yang aneh.',
          actions: [{ op: 'explode', args: {} }],
        }) } }],
      }));
    } else if (providerScenario === 'bad-envelope') {
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'bukan json' } }] }));
    }
  });
});
let providerPort = 0;

// --- fake Anthropic provider (Messages API) ---------------------------------
// Records the request (headers + body) and answers with content blocks,
// like the real POST /v1/messages.
let anthropicScenario = 'replace';
let lastAnthropicRequest = null;
const anthropic = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    lastAnthropicRequest = { url: req.url, headers: req.headers, body };
    if (req.url !== '/v1/messages' || req.method !== 'POST') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'not found' } }));
      return;
    }
    if (anthropicScenario === 'error') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (anthropicScenario === 'prose-plus-envelope') {
      res.end(JSON.stringify({
        content: [
          { type: 'text', text: 'Baik, saya ganti katanya: ' },
          { type: 'text', text: JSON.stringify({
            reply: 'Mengganti apel dengan mangga.',
            actions: [{ op: 'replace', args: { find: 'apel', replace: 'mangga', all: true } }],
          }) },
        ],
      }));
      return;
    }
    res.end(JSON.stringify({
      content: [{ type: 'text', text: JSON.stringify({
        reply: 'Mengganti apel dengan mangga.',
        actions: [{ op: 'replace', args: { find: 'apel', replace: 'mangga', all: true } }],
      }) }],
    }));
  });
});
let anthropicPort = 0;

// --- real HTTP server (REST) ------------------------------------------------

const API_PORT = 4258;
const API_BASE = `http://127.0.0.1:${API_PORT}`;
let apiSrv;

before(async () => {
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', () => {
    providerPort = provider.address().port;
    resolve();
  }));
  await new Promise((resolve) => anthropic.listen(0, '127.0.0.1', () => {
    anthropicPort = anthropic.address().port;
    resolve();
  }));
  await writeDocx(apiDir, 'doc.docx', SPEC);
  await writeDocx(apiDir, 'blank.docx', {
    title: 'Dengan Blanko',
    blocks: [
      { type: 'paragraph', text: 'Isi dengan kata apel.' },
      { type: 'paragraph', text: '_________________________' },
    ],
  });
  await writeDocx(mcpDir, 'doc.docx', SPEC);
  const env = { ...process.env };
  delete env.DOCK_AI_API_KEY;
  delete env.DOCK_AI_BASE_URL;
  delete env.DOCK_AI_MODEL;
  apiSrv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(API_PORT)], {
    cwd: apiDir, env, stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(API_BASE + '/api/v1/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('API server did not start');
});

after(() => {
  if (apiSrv) apiSrv.kill();
  provider.close();
  anthropic.close();
});

// --- local intents ----------------------------------------------------------

test('local: summary (ID) reports words, paragraphs, headings', async () => {
  const r = await handleChat({ spec: SPEC, message: 'ringkas dokumen ini' });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'local');
  assert.match(r.reply, /kata/);
  assert.match(r.reply, /Ringkasan/);
  assert.equal(r.actions_applied.length, 0);
  assert.equal(r.verify.ok, true);
  assert.ok(r.docx_base64);
});

test('local: wordcount (EN + ID)', async () => {
  const en = await handleChat({ spec: SPEC, message: 'how many words are in this document?' });
  assert.match(en.reply, /words/);
  const id = await handleChat({ spec: SPEC, message: 'jumlah kata' });
  assert.match(id.reply, /kata/);
});

test('local: structure lists every block', async () => {
  const r = await handleChat({ spec: SPEC, message: 'struktur dokumen' });
  assert.match(r.reply, /\[Heading1\] Ringkasan/);
  assert.match(r.reply, /Penutup dokumen uji/);
});

test('local: find reports matching paragraphs', async () => {
  const r = await handleChat({ spec: SPEC, message: 'cari apel' });
  assert.match(r.reply, /2 paragraf/);
  assert.equal(r.actions_applied.length, 0);
  const miss = await handleChat({ spec: SPEC, message: 'cari zzz-tidak-ada' });
  assert.match(miss.reply, /Tidak menemukan/);
});

test('local: replace is tracked (author dock-chat) and complete', async () => {
  const r = await handleChat({ spec: SPEC, message: 'ganti "apel" dengan "mangga"' });
  assert.equal(r.ok, true);
  assert.equal(r.actions_applied.length, 1);
  assert.equal(r.actions_applied[0].op, 'replace');
  assert.equal(r.actions_applied[0].replacements, 5);
  assert.equal(r.verify.ok, true);
  const xml = await docXmlOf(r.docx_base64);
  assert.ok(xml.includes('w:author="dock-chat"'), 'tracked author missing');
  assert.equal((xml.match(/<w:ins /g) || []).length, 5);
  assert.equal((xml.match(/<w:del /g) || []).length, 5);
  // Accepting the tracked changes yields the replaced text, nothing lost.
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(Buffer.from(r.docx_base64, 'base64')));
  BLOCKS.DK.ops.acceptChanges(doc);
  assert.equal(BLOCKS.DK.ops.docText(doc),
    'Dokumen Uji Chat\nRingkasan\nmangga mangga mangga tiga mangga.\nmangga lagi di paragraf kedua.\nPenutup dokumen uji.');
});

test('local: insert paragraph is a tracked insert', async () => {
  const r = await handleChat({ spec: SPEC, message: 'tambah paragraf: Paragraf baru dari chat.' });
  assert.equal(r.ok, true);
  assert.equal(r.actions_applied[0].op, 'insert_paragraph');
  assert.equal(r.verify.ok, true);
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(Buffer.from(r.docx_base64, 'base64')));
  const last = BLOCKS.DK.ops.allParagraphs(doc).pop();
  assert.equal(BLOCKS.DK.ops.paragraphText(last.block), 'Paragraf baru dari chat.');
  assert.ok(last.block.runs.every((run) => run.insAuthor === 'dock-chat'));
  assert.match(await docTextOf(r.docx_base64), /Paragraf baru dari chat/);
});

test('local: unknown request falls back to a capability reply, no actions', async () => {
  const r = await handleChat({ spec: SPEC, message: 'buatkan dokumen tentang kopi untuk saya' });
  assert.equal(r.actions_applied.length, 0);
  assert.match(r.reply, /Mode lokal/);
});

// --- verify-before-save ------------------------------------------------------

test('verify-before-save: ___ placeholder refuses to save, file untouched', async () => {
  const file = path.join(apiDir, 'blank.docx');
  const before = sha(fs.readFileSync(file));
  const r = await handleChat({ file, message: 'ganti "apel" dengan "mangga"' });
  assert.equal(r.ok, false);
  assert.equal(r.verify.ok, false);
  assert.match(r.verify.checks.find((c) => c.name === 'no unresolved blanks').detail, /1 placeholder/);
  assert.equal(r.saved, false);
  assert.deepEqual(r.actions_applied, []);
  assert.equal(sha(fs.readFileSync(file)), before, 'file must be byte-identical');
});

test('verify-before-save: replacing the ___ itself lets verify PASS and saves', async () => {
  const file = path.join(apiDir, 'blank.docx');
  const r = await handleChat({ file, message: 'ganti "_________________________" dengan "Tanda tangan"' });
  assert.equal(r.ok, true);
  assert.equal(r.verify.ok, true);
  assert.equal(r.saved, true);
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file)));
  assert.match(BLOCKS.DK.ops.docText(doc), /Tanda tangan/);
  // Raw text still carries the w:del run; the effective text (after accept)
  // must no longer contain the placeholder.
  BLOCKS.DK.ops.acceptChanges(doc);
  assert.doesNotMatch(BLOCKS.DK.ops.docText(doc), /___/);
});

// --- provider mode (fake OpenAI server) --------------------------------------

function withProviderEnv() {
  const saved = {};
  for (const k of ['DOCK_AI_API_KEY', 'DOCK_AI_BASE_URL', 'DOCK_AI_MODEL']) saved[k] = process.env[k];
  process.env.DOCK_AI_API_KEY = 'fake-key-xyz';
  process.env.DOCK_AI_BASE_URL = `http://127.0.0.1:${providerPort}/v1`;
  process.env.DOCK_AI_MODEL = 'gpt-4o-mini-test';
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

test('provider: request shape, envelope parsing, tracked replace', async () => {
  const restore = withProviderEnv();
  providerScenario = 'replace';
  try {
    const r = await handleChat({ spec: SPEC, message: 'ganti apel dengan mangga' });
    assert.equal(r.mode, 'provider');
    assert.equal(r.reply, 'Mengganti apel dengan mangga.');
    assert.equal(r.actions_applied[0].replacements, 5);
    assert.equal(r.verify.ok, true);
    // Request shape observed by the fake server.
    assert.equal(lastProviderRequest.headers.authorization, 'Bearer fake-key-xyz');
    assert.equal(lastProviderRequest.body.model, 'gpt-4o-mini-test');
    assert.equal(lastProviderRequest.body.messages[0].role, 'system');
    assert.match(lastProviderRequest.body.messages.at(-1).content, /ganti apel dengan mangga/);
    assert.match(lastProviderRequest.body.messages.at(-1).content, /Apel apel/);
  } finally { restore(); }
});

test('provider: the API key is never logged', async () => {
  const restore = withProviderEnv();
  providerScenario = 'replace';
  const seen = [];
  const orig = {};
  for (const m of ['log', 'info', 'warn', 'error', 'debug']) {
    orig[m] = console[m];
    console[m] = (...a) => { seen.push(a.map(String).join(' ')); };
  }
  try {
    await handleChat({ spec: SPEC, message: 'ganti apel dengan mangga' });
  } finally {
    for (const m of Object.keys(orig)) console[m] = orig[m];
    restore();
  }
  assert.ok(!seen.some((s) => s.includes('fake-key-xyz')), 'key leaked to console: ' + seen.join(' | ').slice(0, 200));
});

test('provider: unknown action op is rejected, nothing applied', async () => {
  const restore = withProviderEnv();
  providerScenario = 'unknown-op';
  try {
    await assert.rejects(
      handleChat({ spec: SPEC, message: 'lakukan hal aneh' }),
      /unknown action op: explode/,
    );
  } finally { restore(); }
});

test('provider: invalid JSON envelope is rejected', async () => {
  const restore = withProviderEnv();
  providerScenario = 'bad-envelope';
  try {
    await assert.rejects(handleChat({ spec: SPEC, message: 'halo' }), /invalid JSON envelope/);
  } finally { restore(); }
});

// --- provider mode, Claude (Anthropic Messages API) -------------------------

function withClaudeEnv() {
  const saved = {};
  for (const k of ['DOCK_AI_PROVIDER', 'DOCK_AI_API_KEY', 'DOCK_AI_BASE_URL', 'DOCK_AI_MODEL']) saved[k] = process.env[k];
  process.env.DOCK_AI_PROVIDER = 'claude';
  process.env.DOCK_AI_API_KEY = 'sk-ant-test-key';
  process.env.DOCK_AI_BASE_URL = `http://127.0.0.1:${anthropicPort}/v1`;
  process.env.DOCK_AI_MODEL = 'claude-sonnet-5-5';
  return () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };
}

test('provider (claude): Messages API request shape, envelope parsing, tracked replace', async () => {
  const restore = withClaudeEnv();
  anthropicScenario = 'replace';
  try {
    const r = await handleChat({ spec: SPEC, message: 'ganti apel dengan mangga' });
    assert.equal(r.mode, 'provider');
    assert.equal(r.reply, 'Mengganti apel dengan mangga.');
    assert.equal(r.actions_applied[0].replacements, 5);
    assert.equal(r.verify.ok, true);
    // Request shape observed by the fake Anthropic server.
    assert.equal(lastAnthropicRequest.url, '/v1/messages');
    assert.equal(lastAnthropicRequest.headers['x-api-key'], 'sk-ant-test-key');
    assert.equal(lastAnthropicRequest.headers['anthropic-version'], '2023-06-01');
    assert.equal(lastAnthropicRequest.headers.authorization, undefined);
    assert.equal(lastAnthropicRequest.body.model, 'claude-sonnet-5-5');
    assert.equal(typeof lastAnthropicRequest.body.max_tokens, 'number');
    assert.equal(typeof lastAnthropicRequest.body.system, 'string');
    assert.match(lastAnthropicRequest.body.system, /STRICT JSON/);
    assert.ok(!lastAnthropicRequest.body.messages.some((m) => m.role === 'system'), 'no system role in messages');
    assert.match(lastAnthropicRequest.body.messages.at(-1).content, /ganti apel dengan mangga/);
    assert.equal(lastAnthropicRequest.body.response_format, undefined);
    assert.equal(lastAnthropicRequest.body.temperature, undefined);
  } finally { restore(); }
});

test('provider (claude): text content blocks are concatenated and parsed leniently', async () => {
  const restore = withClaudeEnv();
  anthropicScenario = 'prose-plus-envelope';
  try {
    const r = await handleChat({ spec: SPEC, message: 'ganti apel dengan mangga' });
    assert.equal(r.mode, 'provider');
    assert.equal(r.reply, 'Mengganti apel dengan mangga.');
    assert.equal(r.actions_applied[0].replacements, 5);
  } finally { restore(); }
});

test('provider (claude): API error is reported with the status', async () => {
  const restore = withClaudeEnv();
  anthropicScenario = 'error';
  try {
    await assert.rejects(handleChat({ spec: SPEC, message: 'halo' }), /provider error: HTTP 401/);
  } finally { restore(); }
});

test('capabilities: local mode without a key, provider mode with one', async () => {
  delete process.env.DOCK_AI_API_KEY;
  assert.equal(getCapabilities().mode, 'local');
  const restore = withProviderEnv();
  try {
    assert.equal(getCapabilities().mode, 'provider');
    assert.equal(getCapabilities().model, 'gpt-4o-mini-test');
    assert.ok(!('apiKey' in getCapabilities()) && !JSON.stringify(getCapabilities()).includes('fake-key-xyz'));
  } finally { restore(); }
});

// --- REST --------------------------------------------------------------------

test('REST: GET /api/v1/chat probes capabilities without key detail', async () => {
  const r = await fetch(API_BASE + '/api/v1/chat');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.mode, 'local');
  assert.equal(typeof j.model, 'string');
  assert.ok(!JSON.stringify(j).toLowerCase().includes('key'));
});

test('REST: POST /api/v1/chat with spec — summary + replace', async () => {
  const sum = await fetch(API_BASE + '/api/v1/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ spec: SPEC, message: 'ringkas dokumen ini' }),
  });
  assert.equal(sum.status, 200);
  const sj = await sum.json();
  assert.equal(sj.ok, true);
  assert.match(sj.reply, /kata/);
  assert.equal(sj.verify.ok, true);
  assert.ok(sj.spec_terbaru && Array.isArray(sj.spec_terbaru.blocks));
  assert.ok(sj.docx_base64);

  const rep = await fetch(API_BASE + '/api/v1/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ spec: SPEC, message: 'ganti "apel" dengan "mangga"' }),
  });
  assert.equal(rep.status, 200);
  const rj = await rep.json();
  assert.equal(rj.actions_applied[0].replacements, 5);
  assert.match(await docTextOf(rj.docx_base64), /mangga lagi/);
});

test('REST: POST /api/v1/chat with file — saves after verify PASS', async () => {
  const file = path.join(apiDir, 'doc.docx');
  const before = sha(fs.readFileSync(file));
  const r = await fetch(API_BASE + '/api/v1/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file: 'doc.docx', message: 'ganti "apel" dengan "mangga"' }),
  });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.saved, true);
  assert.equal(j.verify.ok, true);
  assert.notEqual(sha(fs.readFileSync(file)), before);
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file)));
  BLOCKS.DK.ops.acceptChanges(doc);
  assert.match(BLOCKS.DK.ops.docText(doc), /mangga lagi/);
});

test('REST: POST /api/v1/chat rejects traversal and missing message', async () => {
  const trav = await fetch(API_BASE + '/api/v1/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file: '../secret.docx', message: 'halo' }),
  });
  assert.equal(trav.status, 400);
  const noMsg = await fetch(API_BASE + '/api/v1/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ spec: SPEC }),
  });
  assert.equal(noMsg.status, 400);
});

test('REST: POST /api/v1/chat verify FAIL returns 422 and does not save', async () => {
  // Regenerate a fresh ___ document: an earlier test already fixed blank.docx.
  const file = path.join(apiDir, 'blank2.docx');
  await writeDocx(apiDir, 'blank2.docx', {
    title: 'Dengan Blanko',
    blocks: [
      { type: 'paragraph', text: 'Isi dengan kata apel.' },
      { type: 'paragraph', text: '_________________________' },
    ],
  });
  const before = sha(fs.readFileSync(file));
  const r = await fetch(API_BASE + '/api/v1/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ file: 'blank2.docx', message: 'ganti "apel" dengan "mangga"' }),
  });
  assert.equal(r.status, 422);
  const j = await r.json();
  assert.equal(j.ok, false);
  assert.equal(j.verify.ok, false);
  assert.equal(sha(fs.readFileSync(file)), before);
});

// --- MCP ---------------------------------------------------------------------

test('MCP: tools/list contains dock_chat and dock_chat works', async () => {
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'mcp.js')], {
    cwd: ROOT,
    env: { ...process.env, DOCK_WORKSPACE: mcpDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    let nextId = 1;
    const pending = new Map();
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== undefined && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      }
    });
    const request = (method, params, timeoutMs = 15000) => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout ' + method)), timeoutMs);
        pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    };
    const tool = async (name, args) => {
      const res = await request('tools/call', { name, arguments: args });
      const text = res.result.content[0].text;
      if (res.result.isError) throw new Error(text);
      return JSON.parse(text);
    };
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dock-chat-test', version: '1.0.0' } });
    const list = await request('tools/list');
    const names = list.result.tools.map((t) => t.name);
    assert.ok(names.includes('dock_chat'), 'dock_chat missing: ' + names.join(','));
    for (const t of ['dock_generate', 'dock_open', 'dock_read', 'dock_structure', 'dock_replace',
      'dock_insert_paragraph', 'dock_delete_block', 'dock_format', 'dock_review', 'dock_save',
      'dock_list', 'dock_set_paragraph', 'dock_set_list', 'dock_insert_table', 'dock_set_page']) {
      assert.ok(names.includes(t), 'pre-existing tool missing: ' + t);
    }
    const sum = await tool('dock_chat', { file: 'doc.docx', message: 'jumlah kata' });
    assert.match(sum.reply, /kata/);
    assert.equal(sum.verify.ok, true);
    assert.equal(sum.saved, false);
    const rep = await tool('dock_chat', { file: 'doc.docx', message: 'ganti "apel" dengan "mangga"' });
    assert.equal(rep.saved, true);
    assert.equal(rep.actions_applied[0].replacements, 5);
    assert.equal(rep.verify.ok, true);
    // Escape is still blocked for dock_chat.
    await assert.rejects(tool('dock_chat', { file: '../../etc/passwd', message: 'halo' }), /escapes workspace/);
  } finally {
    child.kill('SIGTERM');
  }
});

// --- CLI ---------------------------------------------------------------------

test('CLI: runChat one-shot returns the result and prints JSON', async () => {
  const file = await writeDocx(tmp, 'cli.docx', SPEC);
  const lines = [];
  const origLog = console.log;
  console.log = (...a) => { lines.push(a.map(String).join(' ')); };
  try {
    const r = await runChat([file, '-m', 'jumlah kata', '--json']);
    assert.equal(r.ok, true);
    assert.match(r.reply, /kata/);
    assert.equal(r.mode, 'local');
    assert.ok(lines.join('\n').includes('"reply"'), 'JSON was not printed');
  } finally {
    console.log = origLog;
  }
});

// --- editor ------------------------------------------------------------------

test('editor: node --check passes on editor/dock-anything.js', () => {
  const out = execFileSync(process.execPath, ['--check', path.join(ROOT, 'editor', 'dock-anything.js')], { encoding: 'utf8' });
  assert.equal(typeof out, 'string');
});
