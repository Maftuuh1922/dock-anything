/*
 * CLI test: every `dock` command through `node bin/dock.js` in a temp dir.
 * Hermetic: all files live under os.tmpdir(); no network, no fixtures.
 * Run: node tests/cli.test.mjs
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DOCK = path.join(ROOT, 'bin', 'dock.js');

// Load the engine for zip/XML inspection of generated files.
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-cli-'));
const run = (...args) => spawnSync(process.execPath, [DOCK, ...args], { cwd: tmp, encoding: 'utf8' });
const ok = (res, msg) => {
  assert.equal(res.status, 0, `${msg} — exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  return res.stdout;
};
const docXml = async (file) => {
  const entries = await DK.zip.readZip(new Uint8Array(fs.readFileSync(path.join(tmp, file))));
  return new TextDecoder().decode(entries.get('word/document.xml').data);
};
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(tmp, file))).digest('hex');
const blocksOf = (file) => JSON.parse(ok(run('writer', 'list', file, '--json'), `writer list ${file}`)).blocks;

const SPEC = {
  title: 'Dokumen CLI',
  blocks: [
    { type: 'heading', level: 1, text: 'Ringkasan' },
    { type: 'paragraph', text: 'Paragraf tebal.', bold: true },
    { type: 'paragraph', text: 'Kata lama di sini.' },
    { type: 'table', header: ['Item', 'Qty'], rows: [['Kopi', '3']] },
  ],
};

before(() => {
  fs.writeFileSync(path.join(tmp, 'spec.json'), JSON.stringify(SPEC, null, 2));
});

test('generate builds a docx, prints DONE + verify PASS, bold renders', async () => {
  const out = ok(run('generate', 'spec.json', 'gen.docx'), 'generate');
  assert.match(out, /DONE gen\.docx \(\d[\d ]* bytes · \d+ blocks · 1 table\)/);
  assert.match(out, /verify: PASS/);
  assert.ok(fs.existsSync(path.join(tmp, 'gen.docx')));
  const xml = await docXml('gen.docx');
  assert.ok(xml.includes('<w:b/>'), 'bold run from spec must serialize as <w:b/>');
  assert.ok(xml.includes('Paragraf tebal.'));
});

test('generate with unresolved placeholders fails verify and exits 1', () => {
  fs.writeFileSync(path.join(tmp, 'bad.json'),
    JSON.stringify({ blocks: [{ type: 'paragraph', text: 'Nama: ________________' }] }));
  const res = run('generate', 'bad.json', 'bad.docx');
  assert.equal(res.status, 1);
  assert.match(res.stdout, /verify: FAIL/);
});

test('template invoice renders and verifies', () => {
  ok(run('template', 'invoice', 'inv.docx'), 'template invoice');
  const out = ok(run('verify', 'inv.docx'), 'verify invoice');
  assert.match(out, /PASS inv\.docx/);
  const list = JSON.parse(ok(run('template', 'list', '--json'), 'template list'));
  assert.equal(list.length, 8);
});

test('structure --json lists blocks', () => {
  const j = JSON.parse(ok(run('structure', 'gen.docx', '--json'), 'structure'));
  assert.ok(j.blocks.length >= 5);
  assert.ok(j.blocks.some((b) => b.type === 'table'));
});

test('writer add-paragraph, list, set-text round-trip', () => {
  ok(run('writer', 'add-paragraph', 'gen.docx', 'Paragraf baru CLI'), 'writer add-paragraph');
  assert.match(ok(run('text', 'gen.docx'), 'text after add'), /Paragraf baru CLI/);
  const blocks = blocksOf('gen.docx');
  const added = blocks.find((b) => b.text === 'Paragraf baru CLI');
  assert.ok(added, 'added paragraph shows in writer list');
  ok(run('writer', 'set-text', 'gen.docx', added.id, 'Paragraf diubah CLI'), 'writer set-text');
  assert.match(ok(run('text', 'gen.docx'), 'text after set-text'), /Paragraf diubah CLI/);
  assert.doesNotMatch(ok(run('text', 'gen.docx'), 'text after set-text'), /Paragraf baru CLI/);
});

test('writer add-heading, add-list, add-table, set-paragraph, format, set-list, remove', async () => {
  ok(run('writer', 'add-heading', 'gen.docx', 'Sub bagian', '--level', '2'), 'add-heading');
  ok(run('writer', 'add-list', 'gen.docx', 'satu', 'dua', '--ordered'), 'add-list');
  ok(run('writer', 'add-table', 'gen.docx', '--rows', '2', '--cols', '3'), 'add-table');
  ok(run('writer', 'add-page-break', 'gen.docx'), 'add-page-break');
  const blocks = blocksOf('gen.docx');
  const heading = blocks.find((b) => b.text === 'Sub bagian');
  assert.equal(heading.style, 'Heading2');
  const first = blocks.find((b) => b.type === 'paragraph');
  assert.ok(first, 'a paragraph block exists');
  ok(run('writer', 'set-paragraph', 'gen.docx', first.id, '--align', 'center', '--line-spacing', '1.5'), 'set-paragraph');
  const xml = await docXml('gen.docx');
  assert.ok(xml.includes('w:jc w:val="center"'), 'alignment persisted');
  assert.ok(xml.includes('w:line="360"'), 'line spacing persisted');
  const para = blocks.find((b) => b.text === 'Kata lama di sini.');
  ok(run('writer', 'format', 'gen.docx', para.id, '--start', '0', '--end', '4', '--bold', '--italic'), 'format');
  const xml2 = await docXml('gen.docx');
  assert.ok(xml2.includes('<w:b/>') && xml2.includes('<w:i/>'), 'format range persisted');
  ok(run('writer', 'set-list', 'gen.docx', para.id, '--kind', 'bullet'), 'set-list');
  assert.ok((await docXml('gen.docx')).includes('<w:numPr>'), 'list persisted');
  ok(run('writer', 'remove', 'gen.docx', para.id), 'remove');
  assert.doesNotMatch(ok(run('text', 'gen.docx'), 'text after remove'), /Kata lama di sini\./);
});

test('export render md and html', () => {
  const md = ok(run('export', 'render', 'inv.docx', 'inv.md', '--format', 'md'), 'export md');
  assert.match(md, /export → inv\.md/);
  assert.match(fs.readFileSync(path.join(tmp, 'inv.md'), 'utf8'), /^# FAKTUR/m);
  assert.match(fs.readFileSync(path.join(tmp, 'inv.md'), 'utf8'), /\| No \| Deskripsi \|/);
  ok(run('export', 'render', 'inv.docx', 'inv.html', '--format', 'html'), 'export html');
  assert.match(fs.readFileSync(path.join(tmp, 'inv.html'), 'utf8'), /<table/);
  const presets = JSON.parse(ok(run('export', 'presets', '--json'), 'export presets'));
  assert.deepEqual(presets.presets.map((p) => p.format), ['md', 'html']);
});

test('document import md and document info/json', () => {
  fs.writeFileSync(path.join(tmp, 'doc.md'), '# Laporan Impor\n\n## Bagian\n\nIsi paragraf impor.\n\n- satu\n- dua\n');
  const out = ok(run('document', 'import', 'doc.md'), 'document import');
  assert.match(out, /import → doc\.docx/);
  assert.match(out, /verify: PASS/, 'document import goes through the same verify gate as dock import');
  assert.match(ok(run('text', 'doc.docx'), 'text of imported'), /Laporan Impor/);
  assert.match(ok(run('text', 'doc.docx'), 'text of imported'), /satu/);
  const info = JSON.parse(ok(run('document', 'info', 'doc.docx'), 'document info'));
  assert.equal(info.ok, true);
  assert.ok(info.blocks >= 4);
  const j = JSON.parse(ok(run('document', 'json', 'doc.docx'), 'document json'));
  assert.ok(j.blocks.some((b) => b.text === 'Laporan Impor'));
});

test('document import refuses a document that fails verify (same gate as dock import)', () => {
  fs.writeFileSync(path.join(tmp, 'bad-doc.md'),
    '# Laporan Rusak\n\n| Barang | Banyak |\n| --- | --- |\n| Kopi | |\n');
  const res = run('document', 'import', 'bad-doc.md');
  assert.equal(res.status, 1, `must exit non-zero\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /verify/i, 'failure must say it is a verify failure');
  assert.ok(!fs.existsSync(path.join(tmp, 'bad-doc.docx')), 'no output file may be created when verify FAILs');
});

test('document new carries word/styles.xml so its Title survives a round-trip', async () => {
  ok(run('document', 'new', 'blank.docx', 'Judul Baru'), 'document new');
  const entries = await DK.zip.readZip(new Uint8Array(fs.readFileSync(path.join(tmp, 'blank.docx'))));
  assert.ok(entries.has('word/styles.xml'), 'a blank doc must define the styles it references');
  const styles = new TextDecoder().decode(entries.get('word/styles.xml').data);
  assert.match(styles, /w:styleId="Title"/, 'styles must define Title');
  const xml = await docXml('blank.docx');
  assert.match(xml, /w:val="Title"/, 'the title paragraph must reference the Title style');
});

test('review accept clears tracked changes', async () => {
  ok(run('generate', 'spec.json', 'rev.docx'), 'generate rev doc');
  ok(run('replace', 'rev.docx', '--find', 'lama', '--replace', 'baru', '--track', '--all'), 'tracked replace');
  const before = await docXml('rev.docx');
  assert.ok(before.includes('<w:del ') || before.includes('<w:ins '), 'tracked markup present before review');
  const out = ok(run('review', 'accept', 'rev.docx'), 'review accept');
  assert.match(out, /review accept: \d+ tracked change\(s\)/);
  const after = await docXml('rev.docx');
  assert.ok(!after.includes('<w:del '), 'w:del gone after accept');
  assert.ok(after.includes('baru'), 'replacement text kept after accept');
});

test('project new + session undo/redo round-trip', () => {
  ok(run('generate', 'spec.json', 'proj.docx'), 'generate proj doc');
  const created = ok(run('project', 'new', 'proj.docx'), 'project new');
  assert.match(created, /project → proj\.dock\.json/);
  assert.ok(fs.existsSync(path.join(tmp, 'proj.dock.json')));
  ok(run('writer', 'add-paragraph', 'proj.docx', 'Baris sesi', '--project', 'proj.dock.json'), 'writer with project');
  const st = JSON.parse(ok(run('session', 'status', '--project', 'proj.dock.json', '--json'), 'session status'));
  assert.equal(st.history, 1);
  assert.match(ok(run('text', 'proj.docx'), 'text with session line'), /Baris sesi/);
  const hist = JSON.parse(ok(run('session', 'history', '--project', 'proj.dock.json', '--json'), 'session history'));
  assert.equal(hist.entries.length, 1);
  ok(run('session', 'undo', '--project', 'proj.dock.json'), 'session undo');
  assert.doesNotMatch(ok(run('text', 'proj.docx'), 'text after undo'), /Baris sesi/);
  ok(run('session', 'redo', '--project', 'proj.dock.json'), 'session redo');
  assert.match(ok(run('text', 'proj.docx'), 'text after redo'), /Baris sesi/);
});

test('--dry-run changes no file and takes no snapshot', () => {
  const before = sha('gen.docx');
  const out = ok(run('writer', 'add-paragraph', 'gen.docx', 'Tidak boleh muncul', '--dry-run'), 'dry-run writer');
  assert.match(out, /DRY-RUN: would writer add-paragraph/);
  assert.equal(sha('gen.docx'), before);
  assert.doesNotMatch(ok(run('text', 'gen.docx'), 'text after dry-run'), /Tidak boleh muncul/);
  const gen = ok(run('generate', 'spec.json', 'dry.docx', '--dry-run'), 'dry-run generate');
  assert.match(gen, /DRY-RUN: would generate/);
  assert.ok(!fs.existsSync(path.join(tmp, 'dry.docx')));
});

test('image insert via CLI: png file -> docx with image, media bytes identical', async () => {
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    'base64');
  fs.writeFileSync(path.join(tmp, 'logo.png'), png1x1);
  ok(run('generate', 'spec.json', 'img.docx'), 'generate img doc');
  const out = ok(run('image', 'insert', 'img.docx', 'logo.png', '--alt', 'Logo', '--json'), 'image insert');
  const j = JSON.parse(out);
  assert.equal(j.image.target, 'media/image1.png');
  assert.equal(j.image.alt, 'Logo');
  assert.equal(j.image.width, 9525); // 1px native size
  assert.ok(j.block_id);
  const entries = await DK.zip.readZip(new Uint8Array(fs.readFileSync(path.join(tmp, 'img.docx'))));
  assert.ok(Buffer.from(entries.get('word/media/image1.png').data).equals(png1x1), 'media bytes identical to source');
  const xml = new TextDecoder().decode(entries.get('word/document.xml').data);
  assert.ok(xml.includes('<w:drawing'), 'drawing in document.xml');
  assert.ok(xml.includes('r:embed="rId1"'), 'image relationship referenced');
  assert.ok(xml.includes('descr="Logo"'), 'alt text in drawing');
  const blocks = blocksOf('img.docx');
  assert.ok(blocks.some((b) => b.text.includes('[gambar: logo.png]')), 'image paragraph listed with marker');
});

test('image insert via CLI: --after placement, --width/--height, --out, --dry-run, bad file', async () => {
  const blocks = blocksOf('img.docx');
  const firstId = blocks[0].id;
  const out = ok(run('image', 'insert', 'img.docx', 'logo.png', '--after', firstId, '--width', '200', '--height', '100', '--out', 'img2.docx', '--json'), 'image insert after+size+out');
  const j = JSON.parse(out);
  assert.equal(j.image.width, 200 * 9525);
  assert.equal(j.image.height, 100 * 9525);
  assert.ok(fs.existsSync(path.join(tmp, 'img2.docx')));
  const after = blocksOf('img2.docx');
  // Block ids are assigned fresh on every parse, so placement is checked by
  // position + content, not by the id from the insert process.
  assert.equal(after[1].text, '[gambar: logo.png]', 'image paragraph placed right after the given block');
  assert.equal(after[0].id, firstId, 'the given block is still first');
  // --dry-run writes nothing
  const before = sha('img.docx');
  const dry = ok(run('image', 'insert', 'img.docx', 'logo.png', '--dry-run'), 'image insert dry-run');
  assert.match(dry, /DRY-RUN: would insert image/);
  assert.equal(sha('img.docx'), before);
  assert.ok(!fs.existsSync(path.join(tmp, 'img-dry.docx')));
  // unsupported file type fails clearly
  fs.writeFileSync(path.join(tmp, 'notes.txt'), 'bukan gambar');
  const bad = run('image', 'insert', 'img.docx', 'notes.txt');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unsupported image/);
  // missing image file fails clearly
  const missing = run('image', 'insert', 'img.docx', 'tidak-ada.png');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /image not found/);
});

test('generate with an image spec block renders a docx with the image', async () => {
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    'base64');
  fs.writeFileSync(path.join(tmp, 'spec-img.json'), JSON.stringify({
    title: 'Dokumen Bergambar',
    blocks: [
      { type: 'paragraph', text: 'Teks sebelum gambar.' },
      { type: 'image', src: 'data:image/png;base64,' + png1x1.toString('base64'), name: 'logo.png', alt: 'Logo' },
    ],
  }));
  ok(run('generate', 'spec-img.json', 'spec-img.docx'), 'generate with image spec');
  const xml = await docXml('spec-img.docx');
  assert.ok(xml.includes('<w:drawing'), 'drawing in generated docx');
});

test('legacy commands still work', () => {
  ok(run('new', 'legacy.docx', 'Dokumen Lama'), 'dock new');
  assert.match(ok(run('text', 'legacy.docx'), 'dock text'), /Dokumen Lama/);
  const info = JSON.parse(ok(run('check', 'legacy.docx'), 'dock check'));
  assert.equal(info.ok, true);
  assert.ok(info.blocks >= 3);
  ok(run('replace', 'legacy.docx', '--find', 'Lama', '--replace', 'Baru'), 'dock replace');
  assert.match(ok(run('text', 'legacy.docx'), 'text after replace'), /Dokumen Baru/);
  const ver = JSON.parse(ok(run('verify', 'legacy.docx', '--json'), 'verify --json'));
  assert.equal(ver.ok, true);
  const saved = ok(run('document', 'save', 'legacy.docx'), 'document save');
  assert.match(saved, /saved → legacy\.docx/);
});

test('version prints the installed version', () => {
  assert.match(ok(run('version'), 'dock version'), /dock-anything \d+\.\d+\.\d+/);
  assert.match(ok(run('--version'), 'dock --version'), /dock-anything \d+\.\d+\.\d+/);
});

test('update --dry-run prints the plan and changes nothing', () => {
  const out = ok(run('update', '--dry-run'), 'update dry-run');
  assert.match(out, /DRY-RUN: would check the latest release and update this install to it/);
});
