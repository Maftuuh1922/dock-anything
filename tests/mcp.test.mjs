/*
 * MCP protocol test: speaks real JSON-RPC to server/mcp.js over stdio,
 * exactly like Hermes, opencode or Claude Code would.
 * Run: node tests/mcp.test.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import blocks from '../server/blocks.js';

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

const child = spawn('node', [path.join(ROOT, 'server/mcp.js')], {
  cwd: ROOT,
  env: { ...process.env, DOCK_WORKSPACE: ws },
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
  const expected = ['dock_open', 'dock_read', 'dock_structure', 'dock_replace',
    'dock_insert_paragraph', 'dock_delete_block', 'dock_format', 'dock_review',
    'dock_save', 'dock_list', 'dock_set_paragraph', 'dock_set_list',
    'dock_insert_table', 'dock_set_page', 'dock_image_insert'];
  check('tools/list has all 15 tools',
    expected.every((t) => toolNames.includes(t)), `${toolNames.length} tools`);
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
