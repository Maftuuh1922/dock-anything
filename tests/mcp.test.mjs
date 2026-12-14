/*
 * MCP protocol test: speaks real JSON-RPC to server/mcp.js over stdio,
 * exactly like Hermes, opencode or Claude Code would.
 * Run: node tests/mcp.test.mjs
 */
import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import blocks from '../server/blocks.js';
import pdfLib from '../lib/pdf.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

// fresh workspace with a sample document (generated locally; no fixture file)
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-mcp-'));
const sampleParas = Array.from({ length: 12 }, (_, i) =>
  `Paragraf contoh nomor ${i + 1} untuk pengujian MCP, dengan kalimat yang cukup panjang agar teks dokumen melebihi lima ratus karakter secara keseluruhan.`);
fs.writeFileSync(path.join(ws, 'sample.docx'), Buffer.from(await blocks.toDocx({
  title: 'Dokumen Contoh MCP',
  blocks: [
    ...sampleParas.map((text) => ({ type: 'paragraph', text })),
    { type: 'table', header: ['Kolom A', 'Kolom B'], rows: [['satu', 'dua'], ['tiga', 'empat']] },
  ],
})));

// Import fixtures: a markdown file, a deliberately broken one (empty table
// cell → verify FAIL), an unknown extension, and — when a converter is
// installed — the same clean document as a real PDF.
const IMPORT_MD = [
  '# Laporan Uji', '', '## Ringkasan', '', 'Paragraf isi untuk import MCP.', '',
  '- Satu', '- Dua', '',
  '| Barang | Banyak |', '| --- | --- |', '| Kopi | 3 |', '| Roti | 2 |', '',
].join('\n');
const IMPORT_BAD_MD = [
  '# Laporan Rusak', '', '| Barang | Banyak |', '| --- | --- |', '| Kopi | |', '',
].join('\n');
fs.writeFileSync(path.join(ws, 'doc.md'), IMPORT_MD);
fs.writeFileSync(path.join(ws, 'bad.md'), IMPORT_BAD_MD);
fs.writeFileSync(path.join(ws, 'foto.xyz'), 'not a document');
let importPdfReady = false;
{
  const renderer = pdfLib.findRenderer();
  if (renderer) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-mcp-import-'));
    const src = path.join(dir, 'clean.docx');
    fs.writeFileSync(src, Buffer.from(await blocks.toDocx({
      title: 'Laporan Uji Import',
      blocks: [
        { type: 'heading', level: 1, text: 'Ringkasan' },
        { type: 'paragraph', text: 'Dokumen ini dibuat untuk menguji import MCP.' },
        { type: 'heading', level: 2, text: 'Daftar' },
        { type: 'list', items: ['Satu', 'Dua', 'Tiga'] },
        { type: 'heading', level: 2, text: 'Tabel' },
        { type: 'table', header: ['Barang', 'Banyak'], rows: [['Kopi', '3'], ['Roti', '2']] },
        { type: 'paragraph', text: 'Penutup yang rapi.' },
      ],
    })));
    const res = spawnSync(renderer.command, [
      '-env:UserInstallation=file://' + path.join(dir, 'profile'),
      '--headless', '--convert-to', 'pdf', '--outdir', dir, src,
    ], { encoding: 'utf8', timeout: 120000 });
    if (res.status === 0 && fs.existsSync(path.join(dir, 'clean.pdf'))) {
      fs.copyFileSync(path.join(dir, 'clean.pdf'), path.join(ws, 'clean.pdf'));
      importPdfReady = true;
    }
  }
}

// Strip provider keys: goal tests must run the deterministic local brain.
const mcpEnv = { ...process.env, DOCK_WORKSPACE: ws };
delete mcpEnv.DOCK_AI_API_KEY;
delete mcpEnv.DOCK_AI_BASE_URL;
delete mcpEnv.DOCK_AI_MODEL;
const child = spawn('node', [path.join(ROOT, 'server/mcp.js')], {
  cwd: ROOT,
  env: mcpEnv,
  stdio: ['pipe', 'pipe', 'pipe'],
});
let stderr = '';
child.stderr.on('data', (d) => { stderr += d; });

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

function request(method, params, timeoutMs = 15000) {
  const id = nextId++;
  const p = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`timeout waiting for ${method}`));
    }, timeoutMs);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return p;
}

function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

async function tool(name, args) {
  const res = await request('tools/call', { name, arguments: args });
  if (res.error) throw new Error(res.error.message);
  const text = res.result.content[0].text;
  if (res.result.isError) throw new Error(text);
  return JSON.parse(text);
}

try {
  // 1. handshake
  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'dock-test', version: '1.0.0' },
  });
  check('initialize handshake',
    init.result && init.result.serverInfo && init.result.serverInfo.name === 'dock-anything',
    JSON.stringify(init.result && init.result.serverInfo));
  notify('notifications/initialized');

  // 2. tools/list
  const list = await request('tools/list');
  const toolNames = (list.result.tools || []).map((t) => t.name);
  const expected = ['dock_generate', 'dock_open', 'dock_read', 'dock_structure', 'dock_replace',
    'dock_insert_paragraph', 'dock_delete_block', 'dock_format', 'dock_review',
    'dock_save', 'dock_list', 'dock_set_paragraph', 'dock_set_list',
    'dock_insert_table', 'dock_set_page', 'dock_image_insert',
    'dock_header_set', 'dock_footer_set', 'dock_footnote_add', 'dock_comment_add',
    'dock_toc_update',
    'dock_negotiate', 'dock_chat', 'dock_board', 'dock_bind', 'dock_refresh', 'dock_import', 'dock_doc_api',
    'dock_mail_merge', 'dock_seal_sign', 'dock_seal_verify', 'dock_export_pdf', 'dock_watermark', 'dock_field', 'dock_compare'];
  check('tools/list has all 35 tools',
    toolNames.length === expected.length && expected.every((t) => toolNames.includes(t)),
    `${toolNames.length} tools`);
  const openSchema = list.result.tools.find((t) => t.name === 'dock_open').inputSchema;
  check('tool schemas present', openSchema && openSchema.required.includes('file'));

  // 3. dock_list
  const files = await tool('dock_list', {});
  check('dock_list finds sample.docx', files.files.includes('sample.docx'),
    JSON.stringify(files.files));

  // 4. dock_open -> structure
  const opened = await tool('dock_open', { file: 'sample.docx' });
  check('dock_open returns summary',
    opened.paragraphs > 10 && opened.id, `${opened.paragraphs} paragraphs, id=${opened.id}`);
  const structure = await tool('dock_structure', { id: opened.id });
  check('dock_structure lists blocks',
    structure.blocks.length === opened.blocks && structure.blocks[0].id,
    `${structure.blocks.length} blocks`);
  const target = structure.blocks.find((b) => b.type === 'paragraph' && b.text.length > 20);

  // 5. dock_read
  const read = await tool('dock_read', { id: opened.id });
  check('dock_read full text', read.text.length > 500, `${read.text.length} chars`);
  const readOne = await tool('dock_read', { id: opened.id, paragraph_id: target.id });
  check('dock_read single paragraph', readOne.text.length > 0, readOne.text.slice(0, 50));

  // 6. tracked replace
  const firstWord = target.text.split(/\s+/)[0].replace(/[.,]/g, '');
  const rep = await tool('dock_replace', {
    id: opened.id, find: firstWord, replace: 'MCPWORD', tracked: true, author: 'MCP-Test',
  });
  check('tracked replace applied', rep.replacements >= 1 && rep.tracked,
    `${rep.replacements} replacement(s)`);

  // 7. structure reflects edit
  const after = await tool('dock_structure', { id: opened.id });
  check('edit visible in structure',
    after.blocks.some((b) => b.text && b.text.includes('MCPWORD')));

  // 8. save -> file on disk is a real DOCX with the edit
  const saved = await tool('dock_save', { id: opened.id });
  check('dock_save writes file', saved.bytes > 1000, `${saved.bytes} bytes`);
  const savedBytes = fs.readFileSync(path.join(ws, 'sample.docx'));
  check('saved file starts with PK (zip)', savedBytes[0] === 0x50 && savedBytes[1] === 0x4b);

  // verify with python: valid zip + contains MCPWORD
  const { execFileSync } = await import('node:child_process');
  const py = execFileSync('python3', ['-c', `
import zipfile, sys
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
x = z.read('word/document.xml').decode('utf-8')
assert 'MCPWORD' in x, 'edit not in saved xml'
assert 'w:author="MCP-Test"' in x, 'tracked author missing'
print('saved docx valid + edit + tracked author present')
`, path.join(ws, 'sample.docx')], { encoding: 'utf8' }).trim();
  check('saved DOCX validates (python) with edit + author', true, py);

  // 9. review accept clears tracked markup
  await tool('dock_review', { id: opened.id, action: 'accept' });
  await tool('dock_save', { id: opened.id });
  const py2 = execFileSync('python3', ['-c', `
import zipfile, sys
z = zipfile.ZipFile(sys.argv[1])
x = z.read('word/document.xml').decode('utf-8')
assert '<w:del ' not in x, 'w:del survived accept'
assert 'MCPWORD' in x
print('accept applied, w:del gone, text kept')
`, path.join(ws, 'sample.docx')], { encoding: 'utf8' }).trim();
  check('review accept persists', true, py2);

  // 10. insert + delete block
  const ins = await tool('dock_insert_paragraph', {
    id: opened.id, after_block_id: structure.blocks[0].id, text: 'BARIS-BARU-MCP',
  });
  check('insert returns block id', !!ins.inserted_block_id, ins.inserted_block_id);
  await tool('dock_delete_block', { id: opened.id, block_id: ins.inserted_block_id });
  const st2 = await tool('dock_structure', { id: opened.id });
  check('insert then delete leaves no trace',
    !st2.blocks.some((b) => b.text === 'BARIS-BARU-MCP'));

  // 10b. Word-level formatting through MCP
  const parBlock = structure.blocks.find((b) => b.type === 'paragraph');
  const fmt = await tool('dock_set_paragraph', {
    id: opened.id, block_id: parBlock.id, align: 'center', line_spacing: 1.5,
  });
  check('dock_set_paragraph applies', fmt.dirty === true && fmt.applied.jc === 'center');
  const lst = await tool('dock_set_list', { id: opened.id, block_id: parBlock.id, kind: 'bullet' });
  check('dock_set_list returns numId', !!lst.num_id, `numId=${lst.num_id}`);
  const tbl = await tool('dock_insert_table', {
    id: opened.id, after_block_id: parBlock.id, rows: 2, cols: 2,
  });
  check('dock_insert_table creates table', tbl.rows === 2, `table=${tbl.table_id}`);
  const pg = await tool('dock_set_page', { id: opened.id, size: 'a4', orientation: 'landscape' });
  check('dock_set_page updates geometry', pg.page.w > pg.page.h,
    `${pg.page.w}x${pg.page.h} ${pg.page.orient}`);
  await tool('dock_save', { id: opened.id });
  const py3 = execFileSync('python3', ['-c', `
import zipfile, sys
z = zipfile.ZipFile(sys.argv[1])
d = z.read('word/document.xml').decode()
assert 'w:jc w:val="center"' in d, 'alignment missing'
assert 'w:line="360"' in d, 'line spacing missing'
assert '<w:numPr>' in d, 'list missing'
assert len(d.split('<w:tbl>')) >= 3, 'table missing'
assert 'word/numbering.xml' in z.namelist(), 'numbering part missing'
print('center + 1.5 spacing + list + table + numbering all persisted')
`, path.join(ws, 'sample.docx')], { encoding: 'utf8' }).trim();
  check('Word-level edits persist in saved DOCX', true, py3);

  // 10c. image insert through MCP (same op as the CLI and the editor)
  const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const img = await tool('dock_image_insert', {
    id: opened.id, after_block_id: parBlock.id,
    image_base64: PNG_1X1_B64, name: 'logo.png', alt: 'Logo MCP',
  });
  check('dock_image_insert returns block id + image rel',
    !!img.inserted_block_id && img.image.rel_id && img.image.target === 'media/image1.png',
    JSON.stringify(img.image));
  check('dock_image_insert keeps alt + native size',
    img.image.alt === 'Logo MCP' && img.image.width === 9525 && img.image.height === 9525,
    `${img.image.width}x${img.image.height}`);
  const st3 = await tool('dock_structure', { id: opened.id });
  const imgPara = st3.blocks.find((b) => b.id === img.inserted_block_id);
  check('dock_structure shows the image on its paragraph',
    !!imgPara && Array.isArray(imgPara.images) && imgPara.images.length === 1 &&
    imgPara.images[0].name === 'logo.png',
    JSON.stringify(imgPara && imgPara.images));
  await tool('dock_save', { id: opened.id });
  const pyImg = execFileSync('python3', ['-c', `
import zipfile, sys, base64
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
d = z.read('word/document.xml').decode()
assert d.count('<w:drawing') == 1, 'drawing missing'
assert 'r:embed="rId1"' in d, 'image rel missing'
assert 'descr="Logo MCP"' in d, 'alt missing'
media = z.read('word/media/image1.png')
assert media == base64.b64decode(sys.argv[2]), 'media bytes differ from source'
print('image inserted via MCP: drawing + rel + alt + identical media bytes')
`, path.join(ws, 'sample.docx'), PNG_1X1_B64], { encoding: 'utf8' }).trim();
  check('image inserted via MCP persists in saved DOCX', true, pyImg);
  const badImg = await request('tools/call', {
    name: 'dock_image_insert',
    arguments: { id: opened.id, image_base64: '!!!not-base64!!!', name: 'x.png' },
  });
  check('dock_image_insert rejects bad base64', badImg.result && badImg.result.isError === true);

  // 11. workspace escape is blocked
  let escaped = false;
  try { await tool('dock_open', { file: '../../etc/passwd' }); }
  catch (e) { escaped = /escapes workspace/.test(e.message); }
  check('workspace path escape blocked', escaped);

  // 12. unknown tool -> error reply (not crash)
  const bad = await request('tools/call', { name: 'nope', arguments: {} });
  check('unknown tool returns isError', bad.result && bad.result.isError === true);

  // 12b. dock_generate gains a goal parameter (Fase 1, ticket #4):
  // the same loop as `dock goal` — generate → verify → fix → verify —
  // over real JSON-RPC, returning the loop result + final report.
  const genTool = list.result.tools.find((t) => t.name === 'dock_generate');
  check('dock_generate schema gains goal + max_iterations',
    genTool.inputSchema.properties.goal
      && genTool.inputSchema.properties.max_iterations
      && genTool.inputSchema.required.includes('file'),
    JSON.stringify(Object.keys(genTool.inputSchema.properties)));

  // Plain path unchanged: spec in, document id out.
  const plain = await tool('dock_generate', {
    file: 'plain.docx', title: 'Dokumen Biasa',
    blocks: [{ type: 'paragraph', text: 'Isi biasa dari dock_generate.' }],
  });
  check('dock_generate without goal still builds from a spec',
    plain.id && plain.blocks >= 1 && fs.existsSync(path.join(ws, 'plain.docx')),
    `id=${plain.id} blocks=${plain.blocks}`);
  const plainRead = await tool('dock_read', { id: plain.id });
  check('plain dock_generate doc is open for other tools',
    plainRead.text.includes('Isi biasa dari dock_generate.'));

  // Goal happy path: invoice passes verify in one attempt.
  const goalOk = await tool('dock_generate', {
    file: 'goal-faktur.docx',
    goal: 'buatkan faktur untuk PT Senja, jatuh tempo 14 hari',
  });
  check('dock_generate goal returns the loop result, not just a file',
    goalOk.ok === true && goalOk.stopped === 'pass' && goalOk.id
      && goalOk.goal === 'buatkan faktur untuk PT Senja, jatuh tempo 14 hari'
      && goalOk.kind === 'invoice',
    `stopped=${goalOk.stopped} attempts=${goalOk.attempts}`);
  check('goal report: no placeholders, decisions + assumptions named',
    Array.isArray(goalOk.placeholders) && goalOk.placeholders.length === 0
      && (goalOk.decisions || []).length >= 1 && (goalOk.assumptions || []).length >= 1
      && (goalOk.iterations || []).length === 1 && goalOk.iterations[0].verify.ok === true,
    `placeholders=${(goalOk.placeholders || []).length} decisions=${(goalOk.decisions || []).length}`);
  check('goal docx written and open for other tools',
    fs.existsSync(path.join(ws, 'goal-faktur.docx')) && goalOk.bytes > 1000);
  const goalRead = await tool('dock_read', { id: goalOk.id });
  check('goal doc text carries the goal values',
    goalRead.text.includes('PT Senja') && goalRead.text.includes('Jatuh tempo:')
      && !goalRead.text.includes('___'),
    goalRead.text.slice(0, 80));

  // Iteration-limit stop: kontrak with max_iterations 1 stops at the limit
  // and the report names the remaining placeholder.
  const goalLimit = await tool('dock_generate', {
    file: 'goal-kontrak.docx',
    goal: 'buatkan kontrak kerja sama dengan PT Senja',
    max_iterations: 1,
  });
  check('dock_generate goal stops at the iteration limit',
    goalLimit.ok === false && goalLimit.stopped === 'limit'
      && goalLimit.attempts === 1 && goalLimit.maxIterations === 1,
    `stopped=${goalLimit.stopped} attempts=${goalLimit.attempts}`);
  check('limit report names the remaining placeholder + decision',
    (goalLimit.placeholders || []).length === 1
      && /berkedudukan di/.test(goalLimit.placeholders[0].context)
      && /alamat/i.test(goalLimit.placeholders[0].decision)
      && (goalLimit.decisions || []).some((d) => /alamat/i.test(d)),
    JSON.stringify(goalLimit.placeholders));

  // No model: an unknown goal fails with a clear message, writes no file.
  let noBrain = null;
  try {
    await tool('dock_generate', {
      file: 'goal-analisis.docx',
      goal: 'buatkan analisis pasar kopi arabika 2027',
    });
  } catch (e) { noBrain = e; }
  check('dock_generate goal with no model errors clearly and writes no file',
    noBrain && /tidak ada model|tidak ada provider/i.test(noBrain.message)
      && !fs.existsSync(path.join(ws, 'goal-analisis.docx')),
    noBrain ? noBrain.message.slice(0, 90) : 'no error thrown');

  // Without a goal, blocks are still required (old callers unchanged).
  let noBlocks = null;
  try { await tool('dock_generate', { file: 'tanpa-blocks.docx', title: 'X' }); }
  catch (e) { noBlocks = e; }
  check('dock_generate without goal still requires blocks',
    noBlocks && /blocks/.test(noBlocks.message), noBlocks && noBlocks.message.slice(0, 80));

  // 12c. dock_negotiate (Fase 4, ticket #9): two agents redline two
  // conflicting drafts toward the middle inside human-set bounds.
  const negTool = list.result.tools.find((t) => t.name === 'dock_negotiate');
  check('dock_negotiate tool is listed with bounds required',
    negTool && negTool.inputSchema.required.includes('bounds')
      && negTool.inputSchema.required.includes('draft_a')
      && negTool.inputSchema.required.includes('draft_b'),
    JSON.stringify(negTool && negTool.inputSchema.required));
  const kontrak = (price, deadline, duration, penalty) => ({
    title: 'KONTRAK KERJA SAMA',
    blocks: [
      { type: 'paragraph', text: 'Nomor: KTR/2026/001' },
      { type: 'paragraph', text: 'PIHAK PERTAMA: PT Senja' },
      { type: 'paragraph', text: 'PIHAK KEDUA: PT Maju' },
      { type: 'heading', level: 1, text: 'Pasal 1' },
      { type: 'paragraph', text: `Harga: Rp ${price}` },
      { type: 'paragraph', text: `Jatuh tempo: ${deadline} hari` },
      { type: 'paragraph', text: `Jangka waktu: ${duration} bulan` },
      { type: 'paragraph', text: `Denda: ${penalty}% per hari keterlambatan` },
      { type: 'heading', level: 1, text: 'Pasal 5' },
      { type: 'paragraph', text: 'Klausul kerahasiaan: kedua pihak menjaga kerahasiaan kontrak ini.' },
    ],
  });
  fs.writeFileSync(path.join(ws, 'kontrak-a.docx'),
    Buffer.from(await blocks.toDocx(kontrak('10.000.000', 14, 12, 2))));
  fs.writeFileSync(path.join(ws, 'kontrak-b.docx'),
    Buffer.from(await blocks.toDocx(kontrak('14.000.000', 30, 24, 4))));
  const negBounds = {
    ranges: {
      price: { min: 8000000, max: 16000000 },
      deadlineDays: { min: 7, max: 30 },
      durationMonths: { min: 6, max: 36 },
      penaltyPercent: { min: 1, max: 5 },
    },
    immutable: ['Klausul kerahasiaan: kedua pihak menjaga kerahasiaan kontrak ini.'],
    maxRounds: 6,
  };
  const neg = await tool('dock_negotiate', {
    draft_a: 'kontrak-a.docx', draft_b: 'kontrak-b.docx',
    bounds: negBounds, out: 'kontrak-sepakat.docx',
  });
  check('dock_negotiate converges to the middle (local brain)',
    neg.ok === true && neg.status === 'agreed'
      && Math.abs(neg.agreed.price - 12000000) <= 60000
      && neg.agreed.deadlineDays === 22 && neg.agreed.durationMonths === 18
      && neg.roundsUsed >= 1 && neg.roundsUsed <= 6
      && neg.rounds.some((t) => t.agent === 'a') && neg.rounds.some((t) => t.agent === 'b')
      && neg.verify.ok === true,
    `status=${neg.status} agreed=${JSON.stringify(neg.agreed)} rounds=${neg.roundsUsed}`);
  check('negotiated docx written with the turn log sidecar',
    fs.existsSync(path.join(ws, 'kontrak-sepakat.docx'))
      && fs.existsSync(path.join(ws, 'kontrak-sepakat.negotiation.json'))
      && neg.bytes > 1000,
    `bytes=${neg.bytes}`);
  let negNoBounds = null;
  try {
    await tool('dock_negotiate', { draft_a: 'kontrak-a.docx', draft_b: 'kontrak-b.docx' });
  } catch (e) { negNoBounds = e; }
  check('dock_negotiate without bounds refuses and writes no file',
    negNoBounds && /bounds/i.test(negNoBounds.message)
      && !fs.existsSync(path.join(ws, 'kontrak-a.negotiated.docx')),
    negNoBounds ? negNoBounds.message.slice(0, 90) : 'no error thrown');
  // Human approval over MCP: review accept applies the agreed diff.
  const negOpen = await tool('dock_open', { file: 'kontrak-sepakat.docx' });
  await tool('dock_review', { id: negOpen.id, action: 'accept' });
  await tool('dock_save', { id: negOpen.id });
  const negRead = await tool('dock_read', { id: negOpen.id });
  check('dock_review accept applies the negotiated diff',
    negRead.text.includes('Jatuh tempo: 22 hari')
      && negRead.text.includes('Jangka waktu: 18 bulan')
      && !negRead.text.includes('Rp 10.000.000'),
    negRead.text.slice(0, 120));

  // 12d. dock_board (Fase 4, ticket #10): the editorial board reviews
  // one document — drafter, fact, legal, style — findings are block +
  // reason + evidence, fixes are tracked changes for dock_review.
  const boardTool = list.result.tools.find((t) => t.name === 'dock_board');
  check('dock_board tool is listed with file required',
    boardTool && boardTool.inputSchema.required.includes('file'),
    JSON.stringify(boardTool && boardTool.inputSchema.required));
  fs.writeFileSync(path.join(ws, 'kontrak-dewan.docx'),
    Buffer.from(await blocks.toDocx({
      title: 'KONTRAK KERJA SAMA',
      blocks: [
        { type: 'paragraph', text: 'Nomor: KTR/2026/001' },
        { type: 'heading', level: 1, text: 'Pasal 1' },
        { type: 'paragraph', text: 'Pihak  pertama wajib membayar tepat waktu.' },
        {
          type: 'table',
          header: ['Uraian', 'Jumlah'],
          rows: [
            ['Jasa A', 'Rp 4.000.000'],
            ['Jasa B', 'Rp 2.500.000'],
            ['Total', 'Rp 6.000.000'],
          ],
        },
        { type: 'heading', level: 1, text: 'Pasal 3' },
        { type: 'heading', level: 3, text: 'Ketentuan Tambahan' },
      ],
    })));
  const board = await tool('dock_board', { file: 'kontrak-dewan.docx', out: 'kontrak-dewan.board.docx' });
  const boardRoles = (board.findings || []).map((f) => f.role);
  check('dock_board reviews with all four roles, findings are block + reason + evidence',
    board.ok === true && board.status === 'complete'
      && ['drafter', 'fact', 'legal', 'style'].every((r) => boardRoles.includes(r))
      && board.findings.every((f) => typeof f.block === 'string' && f.block.length > 0
        && typeof f.reason === 'string' && f.reason.length > 0
        && Array.isArray(f.evidence.blocks) && f.evidence.blocks.length > 0)
      && board.findings.some((f) => f.role === 'fact' && f.check === 'table totals match row sums')
      && board.findings.some((f) => f.role === 'legal' && f.check === 'clause number gap')
      && board.findings.some((f) => f.role === 'style' && f.check === 'double space'),
    `roles=${[...new Set(boardRoles)].join(',')} findings=${board.findings.length}`);
  check('dock_board writes the reviewed docx with the report sidecar',
    fs.existsSync(path.join(ws, 'kontrak-dewan.board.docx'))
      && fs.existsSync(path.join(ws, 'kontrak-dewan.board.json'))
      && board.bytes > 1000
      && board.fixes.some((x) => x.author === 'dock-board-fact')
      && board.fixes.some((x) => x.author === 'dock-board-style'),
    `bytes=${board.bytes} fixes=${JSON.stringify(board.fixes.map((x) => x.author))}`);
  let boardNoFile = null;
  try { await tool('dock_board', {}); }
  catch (e) { boardNoFile = e; }
  check('dock_board without file errors clearly',
    boardNoFile && /dock_board needs \{file\}/.test(boardNoFile.message),
    boardNoFile ? boardNoFile.message.slice(0, 80) : 'no error thrown');
  // Human approval over MCP: review accept applies the board diff.
  const boardOpen = await tool('dock_open', { file: 'kontrak-dewan.board.docx' });
  await tool('dock_review', { id: boardOpen.id, action: 'accept' });
  await tool('dock_save', { id: boardOpen.id });
  const boardRead = await tool('dock_read', { id: boardOpen.id });
  check('dock_review accept applies the board diff',
    boardRead.text.includes('Rp 6.500.000')
      && boardRead.text.includes('Pihak pertama wajib membayar tepat waktu.')
      && !boardRead.text.includes('Rp 6.000.000'),
    boardRead.text.slice(0, 120));

  // 12e. dock_bind / dock_refresh (Fase 3, ticket #8): the same bind +
  // refresh the CLI runs (`dock bind` / `dock refresh`), over JSON-RPC —
  // same binding store (dock/bindings.json), same refresh, same automatic
  // re-verification, and a refresh that fails verification is reported,
  // never written.
  const bindTool = list.result.tools.find((t) => t.name === 'dock_bind');
  const refreshTool = list.result.tools.find((t) => t.name === 'dock_refresh');
  check('dock_bind + dock_refresh tools are listed with id/target and file required',
    bindTool && refreshTool
      && bindTool.inputSchema.required.includes('id')
      && bindTool.inputSchema.required.includes('target')
      && refreshTool.inputSchema.required.includes('file'),
    JSON.stringify((bindTool && bindTool.inputSchema.required) || null));
  const DK = globalThis.DockAnything;
  const sha = (f) => crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(ws, f))).digest('hex');
  const bindingsOf = async (f) => {
    const entries = await DK.zip.readZip(new Uint8Array(fs.readFileSync(path.join(ws, f))));
    const part = entries.get('dock/bindings.json');
    assert.ok(part, `${f} must carry a dock/bindings.json part`);
    return JSON.parse(new TextDecoder().decode(part.data));
  };
  const docTextOf = async (f) => {
    const doc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(path.join(ws, f))));
    return DK.ops.docText(doc);
  };
  fs.writeFileSync(path.join(ws, 'data.json'),
    JSON.stringify({ harga: 100000, total: 100000 }, null, 2));
  fs.writeFileSync(path.join(ws, 'data.csv'), 'Item,Harga\n"Jasa, desain",75000\nKonsultasi,50000\n');
  const fakturSpec = {
    title: 'Faktur',
    blocks: [
      { type: 'paragraph', text: 'Belum terisi' },
      { type: 'table', header: ['Item', 'Jumlah'], rows: [['Jasa desain', '100000'], ['Total', '100000']] },
    ],
  };
  const faktur = await tool('dock_generate', { file: 'faktur.docx', ...fakturSpec });
  check('dock_generate builds the bindable invoice', faktur.id && faktur.blocks >= 2);
  const fakturStruct = await tool('dock_structure', { id: faktur.id });
  const fPara = fakturStruct.blocks.find((b) => b.text === 'Belum terisi');
  const fTable = fakturStruct.blocks.find((b) => b.type === 'table');
  check('structure finds the bind targets', !!fPara && !!fTable, `para=${fPara && fPara.id} table=${fTable && fTable.id}`);

  const bound = await tool('dock_bind', {
    id: faktur.id, target: fPara.id, json_file: 'data.json', path: 'harga',
  });
  check('dock_bind paragraph to JSON resolves the value',
    bound.value === '100000' && bound.binding && bound.binding.source.kind === 'json'
      && bound.binding.source.ref === 'data.json' && bound.binding.lastValue === '100000'
      && bound.file === 'faktur.docx',
    JSON.stringify(bound.binding));
  // bind saves the file immediately, so a fresh dock_open must see the
  // bound value, and the store must ride inside the .docx.
  const boundOpen = await tool('dock_open', { file: 'faktur.docx' });
  const boundRead = await tool('dock_read', { id: boundOpen.id });
  check('bound value is visible after a fresh open',
    boundRead.text.includes('100000') && !boundRead.text.includes('Belum terisi'));
  const store = await bindingsOf('faktur.docx');
  check('binding store rides inside the .docx',
    store.version === 1 && store.bindings.length === 1
      && store.bindings[0].target.kind === 'paragraph',
    `${store.bindings.length} binding(s)`);

  const boundCell = await tool('dock_bind', {
    id: faktur.id, target: `${fTable.id}/r1c1`,
    csv_file: 'data.csv', row: 0, column: 'Harga',
  });
  check('dock_bind table cell to CSV (quoted comma parses)',
    boundCell.value === '75000', `value=${boundCell.value}`);
  const boundTotal = await tool('dock_bind', {
    id: faktur.id, target: `${fTable.id}/r2c1`,
    json_file: 'data.json', path: 'total',
  });
  check('dock_bind total cell to JSON', boundTotal.value === '100000');
  // The CSV cell (75000) now disagrees with the total row (100000): rebind
  // the row cell to the JSON source so the table verifies again.
  await tool('dock_bind', {
    id: faktur.id, target: `${fTable.id}/r1c1`,
    json_file: 'data.json', path: 'harga',
  });
  const store2 = await bindingsOf('faktur.docx');
  check('re-binding the same target replaces the old binding',
    store2.bindings.length === 3
      && store2.bindings.filter((b) => b.target.kind === 'cell'
        && b.target.row === 1 && b.target.col === 1).length === 1
      && store2.bindings.find((b) => b.target.kind === 'cell'
        && b.target.row === 1).source.kind === 'json',
    `${store2.bindings.length} binding(s)`);

  // One changed number in the source (harga and total move together):
  // refresh updates every bound block and re-verifies PASS.
  fs.writeFileSync(path.join(ws, 'data.json'),
    JSON.stringify({ harga: 250000, total: 250000 }, null, 2));
  const refreshed = await tool('dock_refresh', { file: 'faktur.docx' });
  check('dock_refresh updates all bindings and re-verifies PASS',
    refreshed.ok === true && refreshed.verify && refreshed.verify.ok === true
      && refreshed.updated.length === 3
      && refreshed.updated.every((u) => u.newValue === '250000')
      && refreshed.updated.filter((u) => u.changed).length === 3,
    `updated=${(refreshed.updated || []).length} verify=${refreshed.verify && refreshed.verify.ok}`);
  const refreshedRead = await tool('dock_read', {
    id: (await tool('dock_open', { file: 'faktur.docx' })).id,
  });
  check('refreshed values are visible after a fresh open',
    refreshedRead.text.includes('250000') && !refreshedRead.text.includes('100000'));
  // One model, many renderings: the refreshed document renders to DOCX,
  // HTML, and Markdown from the same bound model — never three copies.
  const refreshedDoc = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(path.join(ws, 'faktur.docx'))));
  const refreshedHtml = blocks.toHtml(refreshedDoc, { isDoc: true });
  const refreshedMd = blocks.toMarkdown(refreshedDoc);
  check('refreshed document renders to docx, html, and md from the same model',
    (await docTextOf('faktur.docx')).includes('250000')
      && refreshedHtml.includes('250000') && refreshedMd.includes('250000')
      && /\| Jasa desain \| 250000 \|/.test(refreshedMd),
    refreshedMd.split('\n').find((l) => l.includes('Jasa desain')) || '');

  // Only the row amount changes: the total row no longer equals the row
  // sum, so the refresh must FAIL verification, report the failing check,
  // and write nothing.
  fs.writeFileSync(path.join(ws, 'data.json'),
    JSON.stringify({ harga: 300000, total: 250000 }, null, 2));
  const beforeFail = sha('faktur.docx');
  const failedRefresh = await tool('dock_refresh', { file: 'faktur.docx' });
  const failing = (failedRefresh.verify && failedRefresh.verify.checks || [])
    .find((c) => c.name === 'table totals match row sums');
  check('dock_refresh that fails re-verification reports the failing check',
    failedRefresh.ok === false && failedRefresh.verify && failedRefresh.verify.ok === false
      && failing && failing.ok === false && Array.isArray(failing.evidence.blocks)
      && failing.evidence.blocks.length >= 1,
    JSON.stringify(failing && failing.detail));
  check('a failed refresh does not write the document',
    sha('faktur.docx') === beforeFail
      && !(await docTextOf('faktur.docx')).includes('300000'));

  // Orphaned binding: delete the bound paragraph, save, refresh — the
  // binding cannot be placed, so refresh reports it and writes nothing.
  const orphanDoc = await tool('dock_generate', { file: 'orphan.docx', ...fakturSpec });
  const orphanStruct = await tool('dock_structure', { id: orphanDoc.id });
  const orphanPara = orphanStruct.blocks.find((b) => b.text === 'Belum terisi');
  await tool('dock_bind', {
    id: orphanDoc.id, target: orphanPara.id, json_file: 'data.json', path: 'harga',
  });
  // Delete through the generate entry: dock_open after dock_generate
  // creates a second entry with fresh ids, so the structure ids belong
  // to the generate entry (orphanDoc.id), not a re-opened one.
  await tool('dock_delete_block', { id: orphanDoc.id, block_id: orphanPara.id });
  await tool('dock_save', { id: orphanDoc.id });
  const beforeOrphan = sha('orphan.docx');
  const orphanRefresh = await tool('dock_refresh', { file: 'orphan.docx' });
  check('dock_refresh with an orphaned binding reports it and writes nothing',
    orphanRefresh.ok === false && (orphanRefresh.errors || []).length === 1
      && /target tidak ditemukan|binding/i.test(orphanRefresh.errors[0].error)
      && sha('orphan.docx') === beforeOrphan,
    JSON.stringify(orphanRefresh.errors));

  // Bind to a missing source fails and writes nothing.
  const missingDoc = await tool('dock_generate', { file: 'missing.docx', ...fakturSpec });
  const missingStruct = await tool('dock_structure', { id: missingDoc.id });
  const missingPara = missingStruct.blocks.find((b) => b.text === 'Belum terisi');
  const beforeMissing = sha('missing.docx');
  let missingErr = null;
  try {
    await tool('dock_bind', {
      id: missingDoc.id, target: missingPara.id,
      json_file: 'tidak-ada.json', path: 'harga',
    });
  } catch (e) { missingErr = e; }
  check('dock_bind to a missing source errors and writes nothing',
    missingErr && /tidak-ada\.json/.test(missingErr.message)
      && sha('missing.docx') === beforeMissing,
    missingErr ? missingErr.message.slice(0, 90) : 'no error thrown');

  // Refresh with no bindings is a no-op success.
  const plainDoc = await tool('dock_generate', { file: 'plain-bind.docx', ...fakturSpec });
  const noBind = await tool('dock_refresh', { file: 'plain-bind.docx' });
  check('dock_refresh with no bindings exits ok with zero bindings',
    noBind.ok === true && noBind.bindings === 0
      && Array.isArray(noBind.updated) && noBind.updated.length === 0,
    JSON.stringify(noBind));

  // Refresh refuses while the open document has unsaved changes: the
  // refresh reads the file on disk, so writing would discard the edits.
  const dirtyOpen = await tool('dock_open', { file: 'faktur.docx' });
  await tool('dock_replace', { id: dirtyOpen.id, find: '250000', replace: 'BELUM-DISIMPAN' });
  let dirtyErr = null;
  try { await tool('dock_refresh', { file: 'faktur.docx' }); }
  catch (e) { dirtyErr = e; }
  check('dock_refresh refuses with unsaved changes and writes nothing',
    dirtyErr && /unsaved changes/.test(dirtyErr.message)
      && !(await docTextOf('faktur.docx')).includes('BELUM-DISIMPAN'),
    dirtyErr ? dirtyErr.message.slice(0, 90) : 'no error thrown');

  // Workspace escape is blocked for refresh, and bind needs an open doc.
  let escapedRefresh = false;
  try { await tool('dock_refresh', { file: '../../etc/passwd' }); }
  catch (e) { escapedRefresh = /escapes workspace/.test(e.message); }
  check('dock_refresh workspace path escape blocked', escapedRefresh);
  let unknownBind = null;
  try {
    await tool('dock_bind', {
      id: 'doc-tidak-ada', target: 'dk1', json_file: 'data.json', path: 'harga',
    });
  } catch (e) { unknownBind = e; }
  check('dock_bind with an unknown document id errors',
    unknownBind && /unknown document id/.test(unknownBind.message),
    unknownBind ? unknownBind.message.slice(0, 80) : 'no error thrown');

  // 12c. dock_import: universal import over MCP — the same lib/import.js
  // pipeline as the CLI and REST, workspace-confined, and the imported
  // document opens for further tools like a generated one.
  const imported = await tool('dock_import', { file: 'doc.md' });
  check('dock_import md returns id + format + verify PASS',
    imported.id && imported.format === 'md' && imported.via === 'engine' &&
    imported.verify && imported.verify.ok === true && imported.structure.tables === 1,
    JSON.stringify({ file: imported.file, format: imported.format, via: imported.via }));
  check('dock_import md defaults to the same name as .docx',
    imported.file === 'doc.docx', imported.file);
  check('dock_import md writes a real docx on disk',
    fs.existsSync(path.join(ws, imported.file)) &&
    fs.readFileSync(path.join(ws, imported.file)).subarray(0, 2).toString() === 'PK');
  const importedText = await tool('dock_read', { id: imported.id });
  check('dock_import md opens for further tools (text preserved)',
    importedText.text.includes('Ringkasan') && importedText.text.includes('Kopi'),
    importedText.text.slice(0, 80));

  if (importPdfReady) {
    const importedPdf = await tool('dock_import', { file: 'clean.pdf' });
    check('dock_import pdf returns verify PASS via libreoffice',
      importedPdf.format === 'pdf' && importedPdf.via === 'libreoffice' &&
      importedPdf.verify && importedPdf.verify.ok === true,
      JSON.stringify({ format: importedPdf.format, via: importedPdf.via }));
    const pdfText = await tool('dock_read', { id: importedPdf.id });
    check('dock_import pdf keeps the text',
      pdfText.text.includes('Ringkasan') && pdfText.text.includes('Kopi') &&
      pdfText.text.includes('Penutup yang rapi'),
      pdfText.text.slice(0, 80));
  } else {
    console.log('SKIP dock_import pdf tests — no converter installed');
  }

  let badImport = null;
  try { await tool('dock_import', { file: 'bad.md' }); } catch (e) { badImport = e; }
  check('dock_import refuses a verify-FAIL import',
    badImport && /verify/i.test(badImport.message) && /empty/i.test(badImport.message),
    badImport ? badImport.message.slice(0, 120) : 'no error thrown');
  check('dock_import verify-FAIL writes no file', !fs.existsSync(path.join(ws, 'bad.docx')));

  let unknownImport = null;
  try { await tool('dock_import', { file: 'foto.xyz' }); } catch (e) { unknownImport = e; }
  check('dock_import unknown format errors clearly',
    unknownImport && /unsupported import format/i.test(unknownImport.message),
    unknownImport ? unknownImport.message.slice(0, 120) : 'no error thrown');

  let missingImport = null;
  try { await tool('dock_import', { file: 'tidak-ada.pdf' }); } catch (e) { missingImport = e; }
  check('dock_import missing input errors',
    missingImport && /not found/i.test(missingImport.message),
    missingImport ? missingImport.message.slice(0, 120) : 'no error thrown');

  let escapeImport = false;
  try { await tool('dock_import', { file: '../../etc/passwd' }); }
  catch (e) { escapeImport = /escapes workspace/.test(e.message); }
  check('dock_import workspace path escape blocked', escapeImport);

  if (importPdfReady) {
    // A second server whose environment points the renderer at nothing:
    // the same PDF must fail with a clear converter error, not a crash.
    const env2 = { ...mcpEnv, DOCK_PDF_RENDERER: path.join(ws, 'no-such-soffice') };
    const child2 = spawn('node', [path.join(ROOT, 'server/mcp.js')], {
      cwd: ROOT, env: env2, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf2 = '';
    const pending2 = new Map();
    let nextId2 = 1000;
    child2.stdout.on('data', (chunk) => {
      buf2 += chunk.toString();
      let nl;
      while ((nl = buf2.indexOf('\n')) !== -1) {
        const line = buf2.slice(0, nl).trim();
        buf2 = buf2.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== undefined && pending2.has(msg.id)) {
          pending2.get(msg.id)(msg);
          pending2.delete(msg.id);
        }
      }
    });
    const request2 = (method, params) => new Promise((resolve, reject) => {
      const id = nextId2++;
      const timer = setTimeout(() => { pending2.delete(id); reject(new Error('timeout')); }, 15000);
      pending2.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      child2.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    try {
      await request2('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dock-test', version: '1.0.0' } });
      const noConv = await request2('tools/call', { name: 'dock_import', arguments: { file: 'clean.pdf' } });
      check('dock_import pdf without a converter errors naming LibreOffice',
        noConv.result && noConv.result.isError === true &&
        /LibreOffice/.test(noConv.result.content[0].text),
        noConv.result ? noConv.result.content[0].text.slice(0, 120) : 'no result');
    } finally {
      child2.kill('SIGTERM');
    }
  }

  // 12g. dock_doc_api (SuperDoc-class Document API over MCP)
  {
    const openedApi = await tool('dock_open', { file: 'sample.docx' });
    const modeRes = await tool('dock_doc_api', { id: openedApi.id, op: 'setMode', args: { mode: 'suggesting' } });
    check('dock_doc_api setMode suggesting', modeRes.mode === 'suggesting', JSON.stringify(modeRes));
    const statsRes = await tool('dock_doc_api', { id: openedApi.id, op: 'stats' });
    check('dock_doc_api stats reports blocks & mode', statsRes.mode === 'suggesting' && statsRes.blocks > 0, JSON.stringify(statsRes));
    const wmRes = await tool('dock_doc_api', { id: openedApi.id, op: 'watermark.set', args: { text: 'MCP DRAFT' } });
    check('dock_doc_api watermark.set succeeds', wmRes.ok === true && wmRes.watermark.text === 'MCP DRAFT', JSON.stringify(wmRes));
    const wmGet = await tool('dock_doc_api', { id: openedApi.id, op: 'watermark.get' });
    check('dock_doc_api watermark.get returns set watermark', wmGet.watermark && wmGet.watermark.text === 'MCP DRAFT', JSON.stringify(wmGet));
  }

  // --- Hermes Enterprise MCP tools (Mail-Merge, Seal, PDF, Watermark, Fields, Compare, Resources, Prompts) ---
  {
    const tplGen = await tool('dock_generate', {
      file: 'hermes-tpl.docx',
      title: 'Service Agreement for {{client}}',
      blocks: [
        { type: 'paragraph', text: 'Prepared for {{client}} with fee {{fee}}.' },
      ],
    });
    check('hermes tpl generated', tplGen && tplGen.id, JSON.stringify(tplGen));

    const mm = await tool('dock_mail_merge', {
      id: tplGen.id,
      data: { client: 'PT Nusantara', fee: 'Rp 75.000.000' },
      out: 'hermes-merged.docx',
    });
    check('dock_mail_merge expands tags', mm.ok && mm.replacements >= 3 && mm.saved_to === 'hermes-merged.docx', JSON.stringify(mm));

    const wm = await tool('dock_watermark', { id: tplGen.id, text: 'CONFIDENTIAL' });
    check('dock_watermark sets watermark', wm.ok && wm.watermark && wm.watermark.text === 'CONFIDENTIAL', JSON.stringify(wm));

    const fldCreate = await tool('dock_field', { id: tplGen.id, action: 'create', tag: 'ceo_sig', alias: 'CEO Signature', field_type: 'signature', signer: 'Budi Santoso' });
    check('dock_field creates signature field', fldCreate.ok && fldCreate.tag === 'ceo_sig', JSON.stringify(fldCreate));
    const fldList = await tool('dock_field', { id: tplGen.id, action: 'list' });
    check('dock_field lists fields', Array.isArray(fldList.fields) && fldList.fields.some((f) => f.tag === 'ceo_sig'), JSON.stringify(fldList));

    const sealed = await tool('dock_seal_sign', { file: 'hermes-merged.docx', signer: 'Hermes Legal', note: 'Approved' });
    check('dock_seal_sign signs DOCX', sealed.ok && sealed.sealed && sealed.signer === 'Hermes Legal' && sealed.digest.length === 64, JSON.stringify(sealed));

    const ver = await tool('dock_seal_verify', { file: 'hermes-merged.docx' });
    check('dock_seal_verify validates Ed25519 seal', ver.sealed && ver.valid && ver.intact && ver.signature_valid === true, JSON.stringify(ver));

    const pdf = await tool('dock_export_pdf', { file: 'hermes-merged.docx', out: 'hermes-merged.pdf' });
    check('dock_export_pdf creates Pure-JS PDF 1.4', pdf.ok && pdf.offline && pdf.bytes > 500 && fs.existsSync(path.join(ws, 'hermes-merged.pdf')), JSON.stringify(pdf));

    const revGen = await tool('dock_generate', {
      file: 'hermes-revised.docx',
      title: 'Service Agreement for PT Nusantara',
      blocks: [{ type: 'paragraph', text: 'Prepared for PT Nusantara with fee Rp 90.000.000.' }],
    });
    check('hermes revised generated', revGen && revGen.id);
    const cmp = await tool('dock_compare', {
      base_file: 'hermes-merged.docx',
      revised_file: 'hermes-revised.docx',
      out: 'hermes-redline.docx',
      author: 'Hermes Redline',
    });
    check('dock_compare creates redline DOCX', cmp.ok && cmp.tracked_changes > 0 && fs.existsSync(path.join(ws, 'hermes-redline.docx')), JSON.stringify(cmp));

    const resList = await request('resources/list');
    const resUris = (resList.result.resources || []).map((r) => r.uri);
    check('resources/list exposes workspace & files', resUris.includes('dock://workspace') && resUris.some((u) => u.includes('hermes-merged.docx')), JSON.stringify(resUris));

    const resRead = await request('resources/read', { uri: 'dock://file/hermes-merged.docx' });
    const parsedRes = JSON.parse(resRead.result.contents[0].text);
    check('resources/read returns text + seal status', parsedRes.text.includes('PT Nusantara') && parsedRes.seal.valid === true, parsedRes.text.slice(0, 80));

    const prList = await request('prompts/list');
    check('prompts/list exposes workflows', (prList.result.prompts || []).length === 3);
    const prGet = await request('prompts/get', { name: 'contract_review', arguments: { file: 'hermes-merged.docx' } });
    check('prompts/get returns workflow message', prGet.result.messages[0].content.text.includes('hermes-merged.docx'));
  }


  // 13. server still alive after all of the above
  const ping = await request('ping');
  check('server alive after full run', ping.result !== undefined);
} catch (err) {
  check('mcp test run', false, String(err && err.stack || err).slice(0, 600));


} finally {
  child.kill('SIGTERM');
  if (stderr.trim()) console.log('stderr:', stderr.trim().split('\n')[0]);
}

const failed = results.filter((r) => !r.ok);
console.log(`=== MCP: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
