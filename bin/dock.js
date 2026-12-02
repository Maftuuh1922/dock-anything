#!/usr/bin/env node
/*
 * dock — DockAnything CLI (zero dependencies).
 *
 *   dock serve [port]              reference HTTP server + demo editor
 *   dock mcp [workspace]           MCP server over stdio (for Hermes/Claude/opencode)
 *   dock build [outdir]            build the landing page into docs/ (or outdir)
 *   dock new <file.docx> [title]   create a new document
 *   dock template [name] [out]     list or render a built-in template
 *   dock structure <file.docx>     list blocks (ids, styles, text) as a table
 *   dock preview <file.docx>        render a standalone HTML preview
 *   dock pdf <file.docx> [out.pdf]  export a PDF through local Chrome/Chromium
 *   dock verify <file.docx>        check package, empty cells, placeholders
 *   dock kit [dir]                 write AGENTS.md + SKILL.md + .mcp.json
 *   dock text <file.docx>          print plain text
 *   dock check <file.docx>         validate package + report structure
 *   dock replace <in> --find A --replace B [--out file] [--all] [--track]
 *   dock version
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const pkg = require(path.join(__dirname, '..', 'package.json'));
const ROOT = path.join(__dirname, '..');

// Load the browser-style engine into this process.
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;
const BLOCKS = require(path.join(ROOT, 'server', 'blocks.js'));
const TEMPLATES = require(path.join(ROOT, 'server', 'templates.js'));
const PDF = require(path.join(ROOT, 'server', 'pdf.js'));

function usage() {
  const src = fs.readFileSync(__filename, 'utf8').split('\n');
  const end = src.findIndex((l, i) => i > 2 && l.trim().startsWith('*/'));
  const lines = src.slice(3, end).map((l) => l.replace(/^ \* ?/, ''));
  console.log(lines.join('\n'));
}

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

function flag(name) {
  return process.argv.includes(name);
}

async function readDoc(file) {
  const bytes = new Uint8Array(fs.readFileSync(file));
  return { doc: await DK.docx.parseDocx(bytes), bytes };
}

async function main() {
  const cmd = process.argv[2] || 'help';

  if (cmd === 'version' || cmd === '-v' || cmd === '--version') {
    console.log(`dock-anything ${pkg.version}`);
    return;
  }

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    usage();
    return 0;
  }

  if (cmd === 'serve') {
    process.argv[3] = process.argv[3] || '8000';
    require(path.join(ROOT, 'server', 'http.js'));
    return;
  }

  if (cmd === 'mcp') {
    if (process.argv[3]) process.env.DOCK_WORKSPACE = path.resolve(process.argv[3]);
    require(path.join(ROOT, 'server', 'mcp.js'));
    return;
  }

  if (cmd === 'build') {
    const out = path.resolve(arg('--out', process.argv[3] || path.join(ROOT, 'docs')));
    const { buildSite } = require(path.join(ROOT, 'scripts', 'build-site.cjs'));
    const res = await buildSite(out);
    console.log(`site built → ${path.relative(process.cwd(), res.index)} (${res.bytes} bytes)`);
    console.log(`assets: ${res.assets.join(', ')}`);
    return;
  }

  if (cmd === 'new') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock new <file.docx> [title]');
    const title = process.argv[4] || 'Untitled document';
    const doc = {
      blocks: [
        Object.assign(DK.ops.newParagraph(title, 'Title'), {}),
        Object.assign(DK.ops.newParagraph(''), {}),
        DK.ops.newParagraph(''),
      ],
      page: DK.docx.parseSectPr(null),
      numbering: { abstract: [], nums: {} },
      entries: new Map([
        ['[Content_Types].xml', { data: enc(CT) }],
        ['_rels/.rels', { data: enc(RELS) }],
      ]),
      rootAttrs: [['xmlns:w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main']],
    };
    const bytes = await DK.docx.serializeDocx(doc);
    fs.writeFileSync(path.resolve(file), Buffer.from(bytes));
    console.log(`${file}: ${bytes.length} bytes`);
    return;
  }

  if (cmd === 'template') {
    const name = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : null;
    if (!name || name === 'list') {
      if (flag('--json')) console.log(JSON.stringify(TEMPLATES.list(), null, 2));
      else TEMPLATES.list().forEach((t) => console.log(`  ${t.id.padEnd(9)} ${t.label}`));
      if (!name) console.log('\nusage: dock template <name> [out.docx] [--title "..."]');
      return;
    }
    const spec = TEMPLATES.get(name, { topic: arg('--title'), client: arg('--title'), name: arg('--title') });
    const bytes = await BLOCKS.toDocx(spec);
    const out = path.resolve(process.argv[4] && !process.argv[4].startsWith('--') ? process.argv[4] : `${name}.docx`);
    fs.writeFileSync(out, Buffer.from(bytes));
    if (flag('--json')) console.log(JSON.stringify({ template: name, file: out, bytes: bytes.length }, null, 2));
    else console.log(`${path.relative(process.cwd(), out)}: ${bytes.length} bytes (template: ${name})`);
    return;
  }

  if (cmd === 'structure') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock structure <file.docx> [--json]');
    const { doc } = await readDoc(file);
    const rows = doc.blocks.map((b, i) => {
      if (b.type === 'table') {
        return { index: i, id: b.id, type: 'table', style: null, text: `${b.rows.length} baris x ${b.rows[0] ? b.rows[0].length : 0} kolom` };
      }
      return { index: i, id: b.id, type: b.type, style: b.style || null, text: (b.runs || []).map((r) => r.text || '').join('').slice(0, 80) };
    });
    if (flag('--json')) { console.log(JSON.stringify({ file, blocks: rows }, null, 2)); return; }
    console.log(`${rows.length} block(s) in ${file}`);
    for (const r of rows) console.log(`  ${String(r.index).padStart(3)} ${r.id.padEnd(8)} ${String(r.type).padEnd(9)} ${String(r.style || '-').padEnd(10)} ${r.text}`);
    return;
  }

  if (cmd === 'preview') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock preview <file.docx> [--out preview.html]');
    const { doc } = await readDoc(file);
    const html = BLOCKS.toHtml(doc, { isDoc: true, title: path.basename(file) });
    const out = path.resolve(arg('--out', file.replace(/\.docx$/i, '') + '.html'));
    fs.writeFileSync(out, html);
    if (flag('--json')) console.log(JSON.stringify({ file, preview: out, bytes: Buffer.byteLength(html) }, null, 2));
    else console.log(`preview → ${path.relative(process.cwd(), out)} (${Buffer.byteLength(html)} bytes)`);
    return;
  }

  if (cmd === 'pdf') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock pdf <file.docx> [out.pdf]');
    const { doc } = await readDoc(file);
    const html = BLOCKS.toHtml(doc, { isDoc: true, title: path.basename(file) });
    const bytes = await PDF.htmlToPdf(html);
    const out = path.resolve(process.argv[4] && !process.argv[4].startsWith('--') ? process.argv[4] : file.replace(/\.docx$/i, '') + '.pdf');
    fs.writeFileSync(out, Buffer.from(bytes));
    if (flag('--json')) console.log(JSON.stringify({ file, pdf: out, bytes: bytes.length }, null, 2));
    else console.log(`pdf → ${path.relative(process.cwd(), out)} (${bytes.length} bytes)`);
    return;
  }

  if (cmd === 'verify') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock verify <file.docx> [--json]');
    const checks = [];
    let doc = null;
    try {
      const parsed = await readDoc(file);
      doc = parsed.doc;
      checks.push({ name: 'zip + document.xml parse', ok: true });
    } catch (e) {
      checks.push({ name: 'zip + document.xml parse', ok: false, detail: e.message });
    }
    if (doc) {
      const paras = DK.ops.allParagraphs(doc).length;
      const tables = doc.blocks.filter((b) => b.type === 'table');
      let emptyCells = 0;
      for (const t of tables) for (const row of t.rows) for (const cell of row) {
        const txt = (cell.blocks || []).map((b) => (b.runs || []).map((r) => r.text || '').join('')).join('').trim();
        if (!txt) emptyCells++;
      }
      const text = DK.ops.docText(doc);
      const blanks = (text.match(/_{3,}/g) || []).length;
      checks.push({ name: 'has content', ok: paras > 0 || tables.length > 0, detail: `${paras} paragraf, ${tables.length} tabel` });
      checks.push({ name: 'no empty table cells', ok: emptyCells === 0, detail: `${emptyCells} kosong` });
      checks.push({ name: 'no unresolved blanks', ok: blanks === 0, detail: `${blanks} placeholder "___"` });
      checks.push({ name: 'page size resolves', ok: !!(doc.page && doc.page.w && doc.page.h), detail: doc.page ? `${doc.page.w}x${doc.page.h} twips` : 'no sectPr' });
    }
    const ok = checks.every((c) => c.ok);
    if (flag('--json')) console.log(JSON.stringify({ file, ok, checks }, null, 2));
    else {
      console.log(`${ok ? 'PASS' : 'FAIL'} ${file}`);
      for (const c of checks) console.log(`  ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.detail ? ' — ' + c.detail : ''}`);
    }
    if (!ok) process.exitCode = 1;
    return;
  }

  if (cmd === 'kit') {
    const dir = path.resolve(process.argv[3] || '.');
    fs.mkdirSync(dir, { recursive: true });
    const fromPrompts = (n) => { const f = path.join(ROOT, 'prompts', n); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; };
    const agents = fromPrompts('agents.md') || [
      '# Agent notes — DockAnything',
      '',
      'Dokumen di repo ini dibuat dan disunting lewat DockAnything, bukan lewat Office.',
      '',
      '## Tools',
      '',
      '- MCP: `dock mcp` (15 tool: dock_generate, dock_open, dock_read, dock_structure, ...).',
      '- CLI: `dock template <name> <out.docx>`, `dock structure --json`, `dock verify --json`.',
      '- REST: `GET /api/v1/schema`, `POST /api/v1/render?format=docx|html|md|json`.',
      '',
      '## Aturan',
      '',
      '1. Buat dokumen baru dengan `dock_generate` (spec JSON), jangan menulis OOXML manual.',
      '2. Setelah mengubah, jalankan `dock verify <file> --json`; jangan serahkan dokumen yang FAIL.',
      '3. Sebelum mengirim, cek tampilan dengan `dock preview <file>` lalu baca HTML-nya.',
      '4. Jangan menimpa dokumen pengguna tanpa membaca `dock_structure` lebih dulu.',
      '',
      '## Spec',
      '',
      '```json',
      '{"title":"Judul","blocks":[{"type":"heading","level":1,"text":"Bagian"},',
      ' {"type":"paragraph","text":"Isi."},',
      ' {"type":"table","header":["A","B"],"rows":[["1","2"]]}]}',
      '```',
      '',
    ].join('\n');

    const skill = fromPrompts('skill.md') || [
      '---',
      'name: dock-anything',
      'description: Buat, baca, sunting, dan verifikasi dokumen DOCX tanpa Office.',
      '---',
      '',
      '# DockAnything',
      '',
      'Pakai MCP `dock mcp` bila tersedia. Urutan kerja:',
      '',
      '1. `dock_generate` — buat dokumen dari spec JSON (judul + blocks).',
      '2. `dock_structure` — lihat id blok sebelum menyunting.',
      '3. `dock_set_paragraph` / `dock_insert_table` / `dock_replace` — sunting.',
      '4. `dock_verify` (CLI) — pastikan tidak ada sel kosong atau placeholder.',
      '5. `dock preview` — hasilkan HTML untuk pemeriksaan visual.',
      '',
      'Format blok: title, subtitle, heading {level}, paragraph {align,bold},',
      'list {ordered,items}, table {header,rows}, pagebreak, spacer.',
      '',
    ].join('\n');

    const mcp = JSON.stringify({
      mcpServers: {
        'dock-anything': {
          command: 'npx',
          args: ['-y', 'dock-anything', 'mcp', '.'],
          env: { DOCK_WORKSPACE: '.' },
        },
      },
    }, null, 2) + '\n';

    fs.writeFileSync(path.join(dir, 'AGENTS.md'), agents);
    fs.mkdirSync(path.join(dir, '.agent', 'skills', 'dock-anything'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.agent', 'skills', 'dock-anything', 'SKILL.md'), skill);
    fs.writeFileSync(path.join(dir, '.mcp.json'), mcp);
    if (flag('--json')) console.log(JSON.stringify({ dir, wrote: ['AGENTS.md', '.agent/skills/dock-anything/SKILL.md', '.mcp.json'] }, null, 2));
    else {
      console.log(`agent kit → ${dir}`);
      console.log('  AGENTS.md');
      console.log('  .agent/skills/dock-anything/SKILL.md');
      console.log('  .mcp.json');
      console.log('next: dock template invoice faktur.docx && dock verify faktur.docx');
    }
    return;
  }

  if (cmd === 'text') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock text <file.docx>');
    const { doc } = await readDoc(file);
    console.log(DK.ops.docText(doc));
    return;
  }

  if (cmd === 'check') {
    const file = process.argv[3];
    if (!file) throw new Error('usage: dock check <file.docx>');
    const { doc, bytes } = await readDoc(file);
    const paras = DK.ops.allParagraphs(doc);
    const tables = doc.blocks.filter((b) => b.type === 'table').length;
    const wc = DK.ops.wordCount(doc);
    const numbers = doc.numbering && doc.numbering.abstract.length;
    console.log(JSON.stringify({
      file: path.basename(file),
      bytes: bytes.length,
      blocks: doc.blocks.length,
      paragraphs: paras.length,
      tables,
      words: wc.words,
      page: { w: doc.page.w, h: doc.page.h, orient: doc.page.orient,
        margins: [doc.page.top, doc.page.right, doc.page.bottom, doc.page.left] },
      numberingDefinitions: numbers || 0,
      ok: true,
    }, null, 2));
    return;
  }

  if (cmd === 'replace') {
    const file = process.argv[3];
    const find = arg('--find');
    const repl = arg('--replace', '');
    if (!file || !find) throw new Error('usage: dock replace <in.docx> --find A --replace B [--out f] [--all] [--track]');
    const { doc } = await readDoc(file);
    const n = DK.ops.replaceInDoc(doc, find, repl, {
      all: flag('--all'),
      trackInsert: flag('--track'),
      trackDelete: flag('--track'),
      author: arg('--author', 'dock-cli'),
    });
    const out = path.resolve(arg('--out', file));
    const bytes = await DK.docx.serializeDocx(doc);
    fs.writeFileSync(out, Buffer.from(bytes));
    console.log(`${n} replacement(s) → ${path.basename(out)} (${bytes.length} bytes)`);
    return;
  }

  console.error(`unknown command: ${cmd}`);
  usage();
  return 1;
}

const CT = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>';

const RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';

function enc(s) { return new TextEncoder().encode(s); }

main().then((code) => {
  if (typeof code === 'number') process.exit(code);
}).catch((err) => {
  console.error(err.message);
  process.exit(1);
});