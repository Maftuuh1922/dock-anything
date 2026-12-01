#!/usr/bin/env node
/*
 * dock — DockAnything CLI (zero dependencies).
 *
 *   dock serve [port]              reference HTTP server + demo editor
 *   dock mcp [workspace]           MCP server over stdio (for Hermes/Claude/opencode)
 *   dock build [outdir]            build the landing page into docs/ (or outdir)
 *   dock new <file.docx> [title]   create a new document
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

function usage() {
  const lines = fs.readFileSync(__filename, 'utf8').split('\n').slice(3, 13)
    .map((l) => l.replace(/^ \* ?/, ''));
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