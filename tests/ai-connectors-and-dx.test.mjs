/*
 * Verification suite for Track A (Bulletproof AI Connectors & Enterprise Chat Ops),
 * Track B (Zero-Pajangan Standalone Editor & BYOK/Offline AI), and
 * Track C (CLI DX: dock pdf --native, dock merge JSON, dock seal/verify-seal, dock doctor,
 *          upgraded Playground & Landing Page).
 *
 * Hermetic: runs completely offline with local HTTP mock LLM servers & temp dirs.
 * Run: node tests/ai-connectors-and-dx.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DOCK_BIN = path.join(ROOT, 'bin', 'dock.js');

const AI = require(path.join(ROOT, 'lib', 'ai-providers.js'));
const CHAT = require(path.join(ROOT, 'server', 'chat.js'));
const { DockClient, DK } = require(path.join(ROOT, 'index.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-dx-'));
const runCli = (...args) => spawnSync(process.execPath, [DOCK_BIN, ...args], { cwd: tmp, encoding: 'utf8' });

// =========================================================================
// 1. AI Provider Connectors (lib/ai-providers.js)
// =========================================================================
test('AI connectors: 6 quick-connect templates & local zero-key Ollama/LM Studio resolution', () => {
  const tpls = AI.listCustomTemplates();
  const ids = tpls.map((t) => t.id);
  for (const need of ['gemini', 'openrouter', 'groq', 'deepseek', 'ollama', 'lmstudio']) {
    assert.ok(ids.includes(need), 'template present: ' + need);
  }
  assert.equal(AI.listProviders().length, 5, 'backward-compat 5 core presets preserved');

  assert.equal(AI.isLocalEndpoint('http://localhost:11434/v1'), true);
  assert.equal(AI.isLocalEndpoint('http://127.0.0.1:1234/v1'), true);
  assert.equal(AI.isLocalEndpoint('http://[::1]:11434/v1'), true);
  assert.equal(AI.isLocalEndpoint('https://openrouter.ai/api/v1'), false);

  // Local custom endpoint (Ollama) works with ZERO API key!
  const resolved = AI.resolveProviderConfig({
    env: {},
    fileCfg: {
      provider: 'custom',
      providers: {
        custom: {
          baseUrl: 'http://localhost:11434/v1',
          model: 'llama3.2',
          apiKey: '',
        },
      },
    },
  });
  assert.equal(resolved.mode, 'provider', 'localhost Ollama resolves to provider mode without key');
  assert.equal(resolved.needsKey, false);
  assert.equal(resolved.baseUrl, 'http://localhost:11434/v1');

  // Remote custom endpoint still requires key
  const remoteNoKey = AI.resolveProviderConfig({
    env: {},
    fileCfg: {
      provider: 'custom',
      providers: {
        custom: {
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKey: '',
        },
      },
    },
  });
  assert.equal(remoteNoKey.mode, 'local', 'remote endpoint without key falls back to local mode');
  assert.equal(remoteNoKey.needsKey, true);

  const pub = AI.publicSettings({ env: {} });
  assert.ok(Array.isArray(pub.customTemplates) && pub.customTemplates.length >= 6);
});

// =========================================================================
// 2. AI Chat Resilience: <think> stripping + auto-retry without response_format
// =========================================================================
test('AI chat: strips <think> reasoning blocks before parsing JSON envelope', () => {
  const raw = '<think>Let me analyze the contract carefully...\nStep 1: add watermark.</think>\n' + '```json\n' + '{"reply":"Done!","actions":[{"op":"set_watermark","text":"CONFIDENTIAL"}]}\n' + '```';
  const env = CHAT.parseEnvelope(raw);
  assert.equal(env.reply, 'Done!');
  assert.equal(env.actions.length, 1);
  assert.equal(env.actions[0].op, 'set_watermark');
  assert.equal(env.actions[0].text, 'CONFIDENTIAL');
});

test('AI chat: auto-retries without response_format on HTTP 400 & executes enterprise ops', async () => {
  let calls = 0;
  let sawResponseFormat = false;
  let retryOmittedResponseFormat = false;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls++;
      const parsed = JSON.parse(body || '{}');
      if (calls === 1) {
        sawResponseFormat = Boolean(parsed.response_format);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'response_format json_object not supported by this model' } }));
        return;
      }
      retryOmittedResponseFormat = !('response_format' in parsed);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: '<think>Applying enterprise ops...</think>' + JSON.stringify({
              reply: 'Applied watermark, comment, signature field, and cryptographic seal.',
              actions: [
                { op: 'set_watermark', text: 'CONFIDENTIAL' },
                { op: 'add_comment', target: 'p1', text: 'Reviewed by AI', author: 'AI Counsel' },
                { op: 'create_field', fieldType: 'signature', tag: 'sig_ceo', alias: 'CEO Signature', signer: 'Budi Santoso' },
                { op: 'set_header', text: 'CONFIDENTIAL MSA' },
                { op: 'set_footer', text: 'Page Footer' },
                { op: 'seal_document', signer: 'AI Counsel', note: 'Verified via mock LLM' },
              ],
            }),
          },
        }],
      }));
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const client = new DockClient();
    const doc = await client.create({
      title: 'Master Services Agreement',
      paragraphs: ['Payment terms are Net 30 days.'],
    });
    const docxBytes = await doc.toBuffer();

    const envBackup = {
      DOCK_AI_PROVIDER: process.env.DOCK_AI_PROVIDER,
      DOCK_AI_BASE_URL: process.env.DOCK_AI_BASE_URL,
      DOCK_AI_MODEL: process.env.DOCK_AI_MODEL,
      DOCK_AI_API_KEY: process.env.DOCK_AI_API_KEY,
    };
    process.env.DOCK_AI_PROVIDER = 'custom';
    process.env.DOCK_AI_BASE_URL = `http://127.0.0.1:${port}/v1`;
    process.env.DOCK_AI_MODEL = 'local-reasoning-model';
    delete process.env.DOCK_AI_API_KEY; // Local endpoint — zero key needed!

    try {
      const result = await CHAT.handleChat({
        docx_base64: docxBytes.toString('base64'),
        message: 'Prepare contract for final execution',
      });
      assert.equal(calls, 2, 'retried once after HTTP 400');
      assert.equal(sawResponseFormat, true, 'first call attempted json_object');
      assert.equal(retryOmittedResponseFormat, true, 'retry omitted response_format');
      assert.equal(result.mode, 'provider');
      assert.equal(result.actions_applied.length, 6, 'all 6 enterprise actions applied: ' + JSON.stringify(result));

      // Re-open returned DOCX and confirm every single op persisted in OOXML!
      const outDoc = await client.open(Buffer.from(result.docx_base64, 'base64'));
      assert.equal(outDoc.watermark.get().text, 'CONFIDENTIAL');
      assert.ok(outDoc.comments.list().length >= 1, 'comment persisted');
      assert.ok(outDoc.fields.list().some((f) => f.tag === 'sig_ceo' && f.fieldType === 'signature'), 'signature field persisted');
      const sealVer = outDoc.seal.verify();
      assert.equal(sealVer.valid, true, 'cryptographic audit seal valid: ' + sealVer.summary);
    } finally {
      for (const [k, v] of Object.entries(envBackup)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  } finally {
    server.close();
  }
});

test('AI chat offline localIntent (EN + ID): watermark, seal, signature field, accept changes, comment', async () => {
  const client = new DockClient();
  const doc = await client.create({
    title: 'Kontrak Kerja',
    paragraphs: ['Masa percobaan 90 hari.'],
  });
  const hit = doc.query.match({ select: { type: 'text', pattern: '90 hari' }, require: 'first' });
  doc.replace({ target: hit.items[0].target, text: '60 hari', changeMode: 'tracked', author: 'HR' });
  let bytes = await doc.toBuffer();

  const runLocal = async (msg) => {
    const res = await CHAT.handleChat({ docx_base64: bytes.toString('base64'), message: msg, mode: 'local' });
    assert.equal(res.mode, 'local');
    assert.ok(res.actions_applied.length >= 1, `offline intent "${msg}" applied (${JSON.stringify(res)})`);
    bytes = Buffer.from(res.docx_base64, 'base64');
    return res;
  };

  await runLocal('tambah watermark RAHASIA');
  await runLocal('terima semua perubahan');
  await runLocal('tambah tanda tangan untuk Direktur Utama');
  await runLocal('tambah komentar: sudah disetujui legal');
  await runLocal('segel dokumen ini');

  const finalDoc = await client.open(bytes);
  assert.equal(finalDoc.watermark.get().text, 'RAHASIA');
  assert.equal(finalDoc.trackChanges.list().length, 0, 'all tracked changes accepted');
  assert.ok(finalDoc.fields.list().some((f) => f.fieldType === 'signature'), 'signature field added offline');
  assert.ok(finalDoc.comments.list().length >= 1, 'comment added offline');
  assert.equal(finalDoc.seal.verify().valid, true, 'seal signed & valid offline');
});

// =========================================================================
// 3. CLI DX: dock doctor, dock merge (JSON), dock seal, dock verify-seal, dock pdf --native
// =========================================================================
test('CLI DX: dock doctor --json reports healthy zero-dep engine + AI quick templates', () => {
  const res = runCli('doctor', '--json');
  assert.equal(res.status, 0, res.stderr);
  const j = JSON.parse(res.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.zeroDependencies, true);
  assert.equal(j.engine.pdfWriter, true);
  assert.equal(j.engine.docApi, true);
  assert.equal(j.engine.ed25519Seal, true);
  assert.ok(j.ai.quickTemplates.includes('gemini'));
  assert.ok(j.ai.quickTemplates.includes('ollama'));
});

test('CLI DX: dock merge (JSON) -> dock seal -> dock verify-seal (valid + tamper) -> dock pdf --native', async () => {
  // 1. Create a template docx with {{client.name}} and {{#each items}} table loop
  const client = new DockClient();
  const tpl = await client.create({
    title: 'Invoice for {{client.name}}',
    paragraphs: ['Customer: {{client.name}} ({{client.city}})'],
  });
  tpl.insert({
    position: 'end',
    markdown: '| Item | Price |\n| --- | --- |\n| {{#each items}}{{name}} | {{price}}{{/each}} |',
  });
  const tplPath = path.join(tmp, 'tpl.docx');
  await tpl.save({ out: tplPath });

  const dataPath = path.join(tmp, 'data.json');
  fs.writeFileSync(dataPath, JSON.stringify({
    client: { name: 'PT Nusantara Digital', city: 'Jakarta' },
    items: [
      { name: 'Engine License', price: '$0 (MIT)' },
      { name: 'Priority Support', price: '$1,200' },
    ],
  }, null, 2));

  // 2. dock merge with JSON
  const mergedPath = path.join(tmp, 'merged.docx');
  const mRes = runCli('merge', tplPath, dataPath, '--out', mergedPath, '--json');
  assert.equal(mRes.status, 0, 'dock merge json failed: ' + mRes.stderr);
  const mJson = JSON.parse(mRes.stdout);
  assert.equal(mJson.mode, 'json');
  assert.ok(mJson.replacements >= 3, 'replaced >= 3 template tags: ' + JSON.stringify(mJson));
  assert.ok(mJson.expandedLoops >= 1, 'expanded >= 1 table loop: ' + JSON.stringify(mJson));

  const mergedDoc = await client.open(mergedPath);
  const text = mergedDoc.export.toText();
  assert.ok(text.includes('PT Nusantara Digital'));
  assert.ok(text.includes('Engine License'));
  assert.ok(text.includes('$1,200'));

  // 3. dock seal + dock verify-seal
  const sRes = runCli('seal', mergedPath, '--signer', 'General Counsel', '--note', 'Executed', '--json');
  assert.equal(sRes.status, 0, 'dock seal failed: ' + sRes.stderr);
  const sJson = JSON.parse(sRes.stdout);
  assert.equal(sJson.ok, true);
  assert.equal(sJson.seal.signer, 'General Counsel');

  const vOk = runCli('verify-seal', mergedPath, '--json');
  assert.equal(vOk.status, 0, 'dock verify-seal should exit 0 on intact doc: ' + vOk.stdout + vOk.stderr);
  assert.equal(JSON.parse(vOk.stdout).valid, true);

  // 4. Tamper the document -> dock verify-seal MUST exit 1!
  const tamperedDoc = await client.open(mergedPath);
  tamperedDoc.insert({ position: 'end', text: 'Unauthorized post-signing change.' });
  const tamperedPath = path.join(tmp, 'tampered.docx');
  await tamperedDoc.save({ out: tamperedPath });

  const vBad = runCli('verify-seal', tamperedPath, '--json');
  assert.equal(vBad.status, 1, 'dock verify-seal must exit 1 on tampered doc');
  assert.equal(JSON.parse(vBad.stdout).valid, false);

  // 5. dock pdf --native (zero Chrome, zero LibreOffice)
  const pdfPath = path.join(tmp, 'merged.pdf');
  const pRes = runCli('pdf', mergedPath, pdfPath, '--native', '--json');
  assert.equal(pRes.status, 0, 'dock pdf --native failed: ' + pRes.stderr);
  const pJson = JSON.parse(pRes.stdout);
  assert.equal(pJson.engine, 'native-pdf');
  const pdfBuf = fs.readFileSync(pdfPath);
  assert.equal(pdfBuf.slice(0, 8).toString('ascii'), '%PDF-1.4');
  assert.ok(pdfBuf.length > 1500, 'native PDF has real content');
});

// =========================================================================
// 4. Built Playground & Landing Page DX Artifacts
// =========================================================================
test('Built docs/playground.html & docs/index.html include standalone AI, Mail-Merge, Seal, and 5-line SDKs', () => {
  const pg = fs.readFileSync(path.join(ROOT, 'docs', 'playground.html'), 'utf8');
  assert.ok(pg.includes('standalone: true'), 'playground mounts in standalone mode');
  assert.ok(pg.includes('openMailMerge'), 'playground wires Mail-Merge button');
  assert.ok(pg.includes('openSignSeal'), 'playground wires Sign & Seal button');
  assert.ok(pg.includes('SDK_SNIPPETS'), 'playground includes 5-line SDK modal');
  assert.ok(pg.includes('./dock-anything.standalone.js'), 'playground references relative standalone bundle');

  const idx = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
  assert.ok(idx.includes('href="playground.html"'), 'landing page links to Live Playground');
  assert.ok(idx.includes('id="polyglot-sdk"'), 'landing page includes 5-line polyglot quickstart');
  assert.ok(idx.includes('data-standalone="true"'), 'landing page embedded editor enables standalone offline AI');
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'engine', 'pdf-writer.js')), 'docs ships pdf-writer.js');
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'engine', 'doc-api.js')), 'docs ships doc-api.js');
});

test('Hermes-grade multi-turn native tool_calls agent loop (inspect -> watermark -> seal -> prose reply)', async () => {
  let turn = 0;
  const seenToolResults = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      turn++;
      const body = JSON.parse(raw || '{}');
      assert.ok(Array.isArray(body.tools) && body.tools.length >= 15, 'should send native agent tools');
      const toolMsgs = (body.messages || []).filter((m) => m.role === 'tool');
      seenToolResults.push(toolMsgs.length);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (turn === 1) {
        return res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'inspect_document', arguments: '{}' } }],
            },
          }],
        }));
      }
      if (turn === 2) {
        return res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'tc_2', type: 'function', function: { name: 'set_watermark', arguments: JSON.stringify({ text: 'HERMES CONFIDENTIAL' }) } },
                { id: 'tc_3', type: 'function', function: { name: 'seal_document', arguments: JSON.stringify({ signer: 'Hermes Legal Agent' }) } },
              ],
            },
          }],
        }));
      }
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Dokumen telah diaudit, diberi watermark HERMES CONFIDENTIAL, dan disegel oleh Hermes Legal Agent.' } }],
      }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const origEnv = { ...process.env };
  try {
    process.env.DOCK_AI_PROVIDER = 'custom';
    process.env.DOCK_AI_BASE_URL = `http://127.0.0.1:${port}/v1`;
    process.env.DOCK_AI_MODEL = 'hermes-agent';
    process.env.DOCK_AI_API_KEY = 'sk-hermes-agent-test';

    const res = await CHAT.handleChat({
      spec: { title: 'MSA Contract', blocks: [{ type: 'paragraph', text: 'Clause 1: Payment within 14 days.' }] },
      message: 'Audit dokumen, pasang watermark HERMES CONFIDENTIAL, lalu segel atas nama Hermes Legal Agent',
    });
    assert.equal(res.ok, true);
    assert.equal(res.turns, 3);
    assert.equal(res.trace.length, 3);
    assert.deepEqual(res.trace.map((t) => t.tool), ['inspect_document', 'set_watermark', 'seal_document']);
    assert.equal(res.actions_applied.length, 2);
    assert.match(res.reply, /HERMES CONFIDENTIAL/);

    const doc = await DK.docx.parseDocx(new Uint8Array(Buffer.from(res.docx_base64, 'base64')));
    const sess = DK.api.wrap(doc);
    assert.equal(sess.watermark.get().text, 'HERMES CONFIDENTIAL');
    const sv = sess.seal.verify();
    assert.equal(sv.valid, true);
    assert.equal(sv.signer, 'Hermes Legal Agent');
  } finally {
    process.env = origEnv;
    await new Promise((r) => srv.close(r));
  }
});

test('Hermes-grade autonomous self-repair loop catches ___ placeholder and fixes it automatically', async () => {
  let turn = 0;
  let sawAutoVerifyFeedback = false;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      turn++;
      const body = JSON.parse(raw || '{}');
      if ((body.messages || []).some((m) => typeof m.content === 'string' && m.content.includes('[AUTO-VERIFY FAILED]'))) {
        sawAutoVerifyFeedback = true;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (turn === 1) {
        return res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'tc_bad', type: 'function', function: { name: 'insert_paragraph', arguments: JSON.stringify({ text: 'Disetujui oleh: ___' }) } }],
            },
          }],
        }));
      }
      if (turn === 2) {
        // Model prematurely declares done while ___ is still present -> auto-verify should trigger!
        return res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'Baris persetujuan ditambahkan.' } }],
        }));
      }
      if (turn === 3) {
        // Model repairs the ___ placeholder autonomously
        return res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'tc_fix', type: 'function', function: { name: 'replace', arguments: JSON.stringify({ find: '___', replace: 'Budi Santoso', all: true }) } }],
            },
          }],
        }));
      }
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Placeholder telah diperbaiki menjadi Budi Santoso dan lolos verifikasi.' } }],
      }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const origEnv = { ...process.env };
  try {
    process.env.DOCK_AI_PROVIDER = 'custom';
    process.env.DOCK_AI_BASE_URL = `http://127.0.0.1:${port}/v1`;
    process.env.DOCK_AI_MODEL = 'hermes-self-repair';
    process.env.DOCK_AI_API_KEY = 'sk-repair-test';

    const res = await CHAT.handleChat({
      spec: { title: 'Approval Memo', blocks: [{ type: 'paragraph', text: 'Memo internal.' }] },
      message: 'Tambahkan baris persetujuan untuk Budi Santoso',
    });
    assert.equal(res.ok, true);
    assert.equal(res.verify.ok, true);
    assert.equal(sawAutoVerifyFeedback, true);
    assert.ok(res.trace.some((t) => t.tool === 'auto_verify' && t.ok === false));
    assert.ok(res.trace.some((t) => t.tool === 'replace' && t.ok === true));

    const doc = await DK.docx.parseDocx(new Uint8Array(Buffer.from(res.docx_base64, 'base64')));
    const effective = DK.ops.allParagraphs(doc)
      .map((e) => (e.block.runs || []).filter((r) => !r.delAuthor).map((r) => r.text || '').join(''))
      .join('\n');
    assert.ok(effective.includes('Budi Santoso'));
    assert.ok(!effective.includes('___'));
  } finally {
    process.env = origEnv;
    await new Promise((r) => srv.close(r));
  }
});

test('Hermes-grade multi-turn Anthropic Claude native tool_use + tool_result loop', async () => {
  let turn = 0;
  let sawToolResult = false;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      turn++;
      const body = JSON.parse(raw || '{}');
      assert.ok(Array.isArray(body.tools) && body.tools.length >= 15);
      if ((body.messages || []).some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'tool_result' && c.tool_use_id === 'tu_wm_1'))) {
        sawToolResult = true;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (turn === 1) {
        return res.end(JSON.stringify({
          content: [{ type: 'tool_use', id: 'tu_wm_1', name: 'set_watermark', input: { text: 'CLAUDE APPROVED' } }],
        }));
      }
      res.end(JSON.stringify({
        content: [{ type: 'text', text: 'Watermark CLAUDE APPROVED telah diterapkan.' }],
      }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const origEnv = { ...process.env };
  try {
    process.env.DOCK_AI_PROVIDER = 'claude';
    process.env.DOCK_AI_BASE_URL = `http://127.0.0.1:${port}/v1`;
    process.env.DOCK_AI_MODEL = 'claude-sonnet-5-5';
    process.env.DOCK_AI_API_KEY = 'sk-ant-test-key';

    const res = await CHAT.handleChat({
      spec: { title: 'Board Resolution', blocks: [{ type: 'paragraph', text: 'Approved unanimously.' }] },
      message: 'Pasang watermark CLAUDE APPROVED',
    });
    assert.equal(res.ok, true);
    assert.equal(res.turns, 2);
    assert.equal(sawToolResult, true);
    assert.equal(res.trace.length, 1);
    assert.equal(res.trace[0].tool, 'set_watermark');

    const doc = await DK.docx.parseDocx(new Uint8Array(Buffer.from(res.docx_base64, 'base64')));
    assert.equal(DK.api.wrap(doc).watermark.get().text, 'CLAUDE APPROVED');
  } finally {
    process.env = origEnv;
    await new Promise((r) => srv.close(r));
  }
});

test('Offline compound multi-step brain & deep audit + dock mcp --hermes CLI', async () => {
  const spec = { title: 'Perjanjian Kerja', blocks: [{ type: 'paragraph', text: 'Nilai kontrak Rp 10.000.000.' }] };
  const multi = await CHAT.handleChat({
    mode: 'local',
    spec,
    message: 'pasang watermark RAHASIA, terima semua perubahan, dan segel dokumen atas nama Legal Nusantara',
  });
  assert.equal(multi.ok, true);
  assert.equal(multi.actions_applied.length, 3);
  assert.deepEqual(multi.actions_applied.map((a) => a.op), ['set_watermark', 'accept_changes', 'seal_document']);
  assert.equal(multi.trace.length, 3);

  const audit = await CHAT.handleChat({ mode: 'local', docx_base64: multi.docx_base64, message: 'audit dokumen ini' });
  assert.equal(audit.ok, true);
  assert.match(audit.reply, /RAHASIA/);
  assert.match(audit.reply, /VALID/);

  const mcpCli = spawnSync(process.execPath, [DOCK_BIN, 'mcp', '--hermes'], { encoding: 'utf8' });
  assert.equal(mcpCli.status, 0, mcpCli.stderr);
  assert.match(mcpCli.stdout, /mcp_servers:/);
  assert.match(mcpCli.stdout, /dock-anything:/);
  assert.match(mcpCli.stdout, /server\/mcp\.js/);
});

test('Hermes-grade 44-tool suite + 5 built-in skills + slash commands & extended ops', async () => {
  assert.equal(CHAT.AGENT_TOOLS.length, 44);
  assert.equal(Object.keys(CHAT.BUILTIN_SKILLS).length, 5);

  const spec = {
    title: 'Master Services Agreement',
    blocks: [
      { type: 'heading', level: 1, text: 'Scope of Work' },
      { type: 'paragraph', text: 'Payment terms Net 30 for PT Nusantara.' },
      { type: 'table', header: ['Item', 'Price'], rows: [['Platform Setup', 'Rp 15.000.000']] },
    ],
  };

  // /tools & /review slash commands
  const toolsRes = await CHAT.handleChat({ mode: 'local', spec, message: '/tools' });
  assert.equal(toolsRes.ok, true);
  assert.match(toolsRes.reply, /44 tools/);

  const reviewRes = await CHAT.handleChat({ mode: 'local', spec, message: '/review' });
  assert.equal(reviewRes.ok, true);
  assert.equal(reviewRes.trace[0].tool, 'load_skill');
  assert.equal(reviewRes.trace[0].kind, 'skill');
  assert.equal(reviewRes.trace[1].tool, 'editorial_review');
  assert.match(reviewRes.reply, /Editorial & Legal Review/);

  // Extended mutating actions: table ops, footnote, bookmark, comment reply/resolve, TOC, page setup
  const BLOCKS = require(path.join(ROOT, 'server', 'blocks.js'));
  const doc = BLOCKS.build(spec);
  const applied = CHAT.applyActions(doc, [
    { op: 'add_table_row', args: { cells: ['Support', 'Rp 5.000.000'] } },
    { op: 'update_table_cell', args: { row: 1, col: 1, text: 'Rp 18.000.000' } },
    { op: 'add_comment', args: { text: 'Confirm pricing', author: 'Legal' } },
    { op: 'reply_comment', args: { text: 'Confirmed by CFO', author: 'Finance' } },
    { op: 'resolve_comment', args: { resolved: true } },
    { op: 'add_footnote', args: { text: 'Prices exclude 11% VAT.' } },
    { op: 'add_bookmark', args: { name: 'pricing_clause' } },
    { op: 'update_toc', args: {} },
    { op: 'set_page_setup', args: { orientation: 'landscape', size: 'A4' } },
  ]);
  assert.equal(applied.length, 9);
  const sess = DK.api.wrap(doc);
  assert.equal(sess.tables.list()[0].rows, 3);
  const threads = sess.comments.list();
  assert.equal(threads.length, 1);
  assert.equal(threads[0].replies.length, 1);
  assert.equal(threads[0].resolved, true);
  assert.equal(sess.bookmarks.list().some((b) => b.name === 'pricing_clause'), true);
});
