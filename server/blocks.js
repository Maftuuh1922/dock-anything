#!/usr/bin/env node
/*
 * DockAnything block model — the "anything" layer.
 *
 * One JSON document spec in, and out: DOCX (own OOXML engine), HTML, Markdown,
 * or a normalised block tree. Also parses Markdown / CSV / HTML / text back into
 * the same tree, so every format routes through one code path.
 *
 * Spec:
 *   { "goal": "buatkan faktur untuk PT Senja, jatuh tempo 14 hari",
 *     "title": "Faktur", "blocks": [
 *       { "type": "title",     "text": "FAKTUR" },
 *       { "type": "heading",   "level": 1, "text": "Ringkasan" },
 *       { "type": "paragraph", "text": "...", "align": "right", "bold": true },
 *       { "type": "list",      "ordered": true, "items": ["a", "b"] },
 *       { "type": "table",     "header": ["A"], "rows": [["1"]] },
 *       { "type": "image",     "src": "data:image/png;base64,...", "name": "logo.png", "alt": "Logo", "width": 200, "height": 100 },
 *       { "type": "pagebreak" },
 *       { "type": "spacer" }
 *   ] }
 *
 * Provenance (Fase 2, proof chain): a block may carry a `source`
 * ({ kind, ref } — kind one of data-row | file | user-input | law |
 * agreement | template | reference — or a plain ref string), and a table
 * cell may be { value, source } instead of a plain string. Sources land in
 * the doc's proof store (doc.proof, shape owned by lib/proof.js) and ride
 * inside the .docx package as the `dock/proof.json` part, so they survive
 * save/load round-trips. Renders (DOCX text, HTML, Markdown) show the
 * value only — proof is data, not prose.
 *
 * `goal` is the user's stated intent for the document (Fase 1, ticket #3):
 * it travels as a field inside the Spec — the document's own description —
 * and as a parameter at the call site (`dock goal "<tujuan>"`,
 * `runGoal({ goal })` in lib/goal.js). build() preserves it on the built
 * doc as `doc.goal`; renders ignore it (a goal is metadata about intent,
 * not content — ADR 0001, one model, many renderings).
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROOF = require(path.join(__dirname, '..', 'lib', 'proof.js'));

// --- engine (browser-style globals, same trick the MCP server uses) ---------
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  // eslint-disable-next-line no-new-func
  new Function(fs.readFileSync(path.join(__dirname, '..', 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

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

const enc = (s) => new TextEncoder().encode(s);
const ALIGN = { left: 'left', center: 'center', right: 'right', justify: 'both', both: 'both' };

function newDoc(spec) {
  return {
    blocks: [],
    page: DK.docx.parseSectPr(null),
    numbering: { abstract: [], nums: {} },
    entries: new Map([
      ['[Content_Types].xml', { data: enc(CT) }],
      ['_rels/.rels', { data: enc(RELS) }],
    ]),
    rootAttrs: [['xmlns:w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main']],
  };
}

function para(text, style, opts) {
  const p = DK.ops.newParagraph(String(text == null ? '' : text), style || null);
  const o = opts || {};
  if (o.align && ALIGN[o.align]) p.jc = ALIGN[o.align];
  if (o.bold) p.runs = p.runs.map((r) => Object.assign({}, r, { bold: true }));
  return p;
}

function table(header, rows, proof) {
  const t = { type: 'table', id: DK.docx.nextId(), tblPrRaw: null, tblGrid: null, rows: [] };
  const cell = (v, row, col) => {
    const { text, source } = PROOF.cellValue(v);
    if (proof && source) PROOF.addRef(proof, t.id, source, row, col);
    return { tcPrRaw: null, blocks: [para(text)] };
  };
  t.rows.push((header || []).map((v, col) => cell(v, 0, col)));
  (rows || []).forEach((r, ri) => t.rows.push(r.map((v, col) => cell(v, ri + 1, col))));
  return t;
}

/** Build a real document model from a spec. */
function build(spec) {
  const s = spec || {};
  const blocks = Array.isArray(s.blocks) ? s.blocks : [];
  const doc = newDoc(s);
  // The goal that produced this document, when the spec carries one
  // (Fase 1). Recorded on the model, never rendered.
  if (typeof s.goal === 'string' && s.goal.trim()) doc.goal = s.goal;
  const lists = []; // {id, kind}
  // Proof store alongside the block model (ADR 0003): every source
  // reference from the spec lands here, keyed by block id.
  doc.proof = PROOF.newProof();
  const pushPara = (text, style, opts, source) => {
    const p = para(text, style, opts);
    doc.blocks.push(p);
    if (source) PROOF.addRef(doc.proof, p.id, source);
    return p;
  };

  if (s.title) pushPara(s.title, 'Title', null, s.titleSource);
  if (s.subtitle) pushPara(s.subtitle, 'Subtitle', null, s.subtitleSource);

  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    const type = String(b.type || 'paragraph').toLowerCase();

    if (type === 'title') pushPara(b.text, 'Title', b, b.source);
    else if (type === 'subtitle') pushPara(b.text, 'Subtitle', b, b.source);
    else if (type === 'heading' || type === 'h1' || type === 'h2' || type === 'h3') {
      const lvl = type === 'h1' ? 1 : type === 'h2' ? 2 : type === 'h3' ? 3 : Math.min(3, Math.max(1, Number(b.level) || 1));
      pushPara(b.text, 'Heading' + lvl, b, b.source);
    } else if (type === 'paragraph' || type === 'text' || type === 'p') {
      pushPara(b.text, null, b, b.source);
    } else if (type === 'quote') {
      const p = para(b.text, null, Object.assign({}, b, { align: b.align || 'left' }));
      p.ind = { left: 720 };
      doc.blocks.push(p);
      if (b.source) PROOF.addRef(doc.proof, p.id, b.source);
    } else if (type === 'list' || type === 'bullets' || type === 'numbers') {
      const kind = type === 'numbers' || b.ordered ? 'number' : 'bullet';
      for (const item of Array.isArray(b.items) ? b.items : []) {
        const it = item && typeof item === 'object' ? item : { text: item };
        const p = para(it.text, null, b);
        doc.blocks.push(p);
        if (it.source) PROOF.addRef(doc.proof, p.id, it.source);
        lists.push({ id: p.id, kind });
      }
    } else if (type === 'table') {
      const t = table(b.header || b.columns || [], b.rows || [], doc.proof);
      doc.blocks.push(t);
      if (b.source) PROOF.addRef(doc.proof, t.id, b.source);
    } else if (type === 'image') {
      // An image block carries its bytes as a data: URL; the op stores them
      // in the package (word/media + relationship) exactly like an insert.
      const src = String(b.src || '');
      const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(src.trim());
      if (!m) throw new Error('image block needs "src" as a data:image/...;base64,... URL');
      const afterId = doc.blocks.length ? doc.blocks[doc.blocks.length - 1].id : null;
      DK.ops.insertImage(doc, afterId, {
        bytes: new Uint8Array(Buffer.from(m[2], 'base64')),
        name: b.name || ('image.' + (m[1].split('/')[1] || 'png')),
        alt: b.alt || '',
        width: b.width != null ? Number(b.width) : undefined,
        height: b.height != null ? Number(b.height) : undefined,
      });
    } else if (type === 'pagebreak' || type === 'page-break') {
      const p = para('');
      p.pageBreakBefore = true;
      doc.blocks.push(p);
    } else if (type === 'spacer' || type === 'space') {
      pushPara('', null, null, null);
    }
  }

  for (const l of lists) {
    try { DK.ops.toggleList(doc, l.id, l.kind); } catch (e) { /* numbering optional */ }
  }
  return doc;
}

/** DOCX bytes from a spec (or a prebuilt doc). */
async function toDocx(specOrDoc) {
  const doc = specOrDoc && Array.isArray(specOrDoc.blocks) && specOrDoc.entries ? specOrDoc : build(specOrDoc);
  return DK.docx.serializeDocx(doc);
}

const isDocModel = (x) => !!x && Array.isArray(x.blocks) && x.entries instanceof Map;

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function cellText(cell) {
  if (!cell || !Array.isArray(cell.blocks)) return '';
  return cell.blocks.map((b) => (b.runs || []).map((r) => r.text || '').join('')).join(' ').trim();
}

function tableRows(t) {
  return (t.rows || []).map((row) => row.map(cellText));
}

/** HTML for one paragraph's runs: text escaped, image runs become <img>. */
function runsHtml(b, doc) {
  return (b.runs || []).map((r) => {
    if (r.image) {
      const img = r.image;
      const src = DK.docx.imageDataUrl(doc, img) || '';
      const w = Math.round(img.width / DK.docx.EMU_PER_PX);
      const h = Math.round(img.height / DK.docx.EMU_PER_PX);
      return '<img src="' + esc(src) + '" alt="' + esc(img.alt || img.name || '') +
        '" width="' + w + '" height="' + h + '" style="max-width:100%;height:auto">';
    }
    return esc(r.text || '');
  }).join('');
}

/** Markdown for one paragraph's runs: image runs become ![alt](target). */
function runsMarkdown(b) {
  return (b.runs || []).map((r) => {
    if (r.image) return '![' + (r.image.alt || r.image.name || '') + '](' + (r.image.target || '') + ')';
    return r.text || '';
  }).join('');
}

/** HTML for a spec (or doc). Styles are inline so the output is portable. */
function toHtml(specOrDoc, opts) {
  const doc = (opts && opts.isDoc) || isDocModel(specOrDoc) ? specOrDoc : build(specOrDoc);
  const title = (opts && opts.title) || '';
  const out = [];
  for (const b of doc.blocks) {
    if (b.type === 'table') {
      const rows = tableRows(b);
      if (!rows.length) continue;
      out.push('<table style="border-collapse:collapse;width:100%;margin:12px 0">');
      out.push('<tr>' + rows[0].map((c) => '<th style="border:1px solid #ccc;padding:6px 8px;text-align:left;background:#f5f1ea">' + esc(c) + '</th>').join('') + '</tr>');
      rows.slice(1).forEach((r) => out.push('<tr>' + r.map((c) => '<td style="border:1px solid #ccc;padding:6px 8px">' + esc(c) + '</td>').join('') + '</tr>'));
      out.push('</table>');
      continue;
    }
    if (b.type !== 'paragraph') continue;
    const text = runsHtml(b, doc);
    const align = b.jc === 'both' ? 'justify' : (b.jc || 'left');
    const style = 'text-align:' + align + ';margin:0 0 10px;line-height:1.55';
    if (b.style === 'Title') out.push('<h1 style="font-size:32px;margin:0 0 16px;line-height:1.15">' + text + '</h1>');
    else if (b.style === 'Subtitle') out.push('<p style="font-size:18px;color:#555;margin:0 0 16px">' + text + '</p>');
    else if (/^Heading([1-3])$/.test(b.style || '')) {
      const lvl = Number(b.style.slice(-1)) + 1;
      out.push('<h' + lvl + ' style="margin:20px 0 8px;line-height:1.2">' + text + '</h' + lvl + '>');
    } else if (b.pageBreakBefore) out.push('<hr style="border:0;border-top:1px solid #ddd;margin:22px 0">');
    else out.push('<p style="' + style + '">' + (text || '&nbsp;') + '</p>');
  }
  return '<!doctype html><html lang="id"><head><meta charset="utf-8"><title>' + esc(title) + '</title>' +
    '<meta name="generator" content="DockAnything"><style>body{max-width:820px;margin:48px auto;padding:0 24px;' +
    'font:16px/1.55 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a}</style></head><body>' +
    out.join('\n') + '</body></html>';
}

/** Markdown for a spec (or doc). */
function toMarkdown(specOrDoc, opts) {
  const doc = (opts && opts.isDoc) || isDocModel(specOrDoc) ? specOrDoc : build(specOrDoc);
  const lines = [];
  for (const b of doc.blocks) {
    if (b.type === 'table') {
      const rows = tableRows(b);
      if (!rows.length) continue;
      lines.push('| ' + rows[0].join(' | ') + ' |');
      lines.push('|' + rows[0].map(() => ' --- ').join('|') + '|');
      rows.slice(1).forEach((r) => lines.push('| ' + r.join(' | ') + ' |'));
      lines.push('');
      continue;
    }
    if (b.type !== 'paragraph') continue;
    const text = runsMarkdown(b);
    if (b.style === 'Title') lines.push('# ' + text, '');
    else if (b.style === 'Subtitle') lines.push('*' + text + '*', '');
    else if (/^Heading([1-3])$/.test(b.style || '')) lines.push('#'.repeat(Number(b.style.slice(-1)) + 1) + ' ' + text, '');
    else if (b.pageBreakBefore) lines.push('---', '');
    else if (b.numId != null) lines.push('- ' + text);
    else lines.push(text, '');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// --- parsers ---------------------------------------------------------------

function docFromBlocks(blocks) {
  return build({ blocks });
}

/** Markdown (headings, lists, pipe tables, paragraphs, rules) → doc. */
function parseMarkdown(md) {
  const src = String(md || '').replace(/\r\n/g, '\n');
  const lines = src.split('\n');
  const blocks = [];
  let i = 0;
  let firstHeading = true;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      if (level === 1 && firstHeading) { blocks.push({ type: 'title', text: h[2] }); firstHeading = false; }
      else blocks.push({ type: 'heading', level: Math.min(3, level), text: h[2] });
      i++; continue;
    }
    if (/^(---|\*\*\*|___)\s*$/.test(line)) { blocks.push({ type: 'pagebreak' }); i++; continue; }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*+]\s+/, ''));
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ''));
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
      const split = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const header = split(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(split(lines[i++]));
      blocks.push({ type: 'table', header, rows });
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*[-*+]\s|\s*\d+[.)]\s|\s*\|)/.test(lines[i])) {
      buf.push(lines[i++].trim());
    }
    blocks.push({ type: 'paragraph', text: buf.join(' ') });
  }
  return docFromBlocks(blocks);
}

/** CSV (comma or semicolon) → doc with one real table. */
function parseCsv(text, opts) {
  const rows = String(text || '').replace(/\r\n/g, '\n').split('\n').filter((l) => l.trim());
  const delim = (opts && opts.delimiter) || (rows[0] && (rows[0].split(';').length > rows[0].split(',').length) ? ';' : ',');
  const cells = (line) => line.split(delim).map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
  if (!rows.length) return docFromBlocks([{ type: 'paragraph', text: '' }]);
  const header = cells(rows[0]);
  const body = rows.slice(1).map(cells);
  return docFromBlocks([{ type: 'title', text: (opts && opts.title) || 'Data' }, { type: 'table', header, rows: body }]);
}

/** Very small HTML → doc: headings, paragraphs, list items, tables. */
function parseHtml(html) {
  const src = String(html || '');
  const blocks = [];
  const tableRe = /<table[\s\S]*?<\/table>/gi;
  let rest = src.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  const tables = rest.match(tableRe) || [];
  rest = rest.replace(tableRe, '\n');

  const strip = (s) => s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

  const parts = rest.split(/\n+/);
  for (const chunk of parts) {
    const headings = [...chunk.matchAll(/<(h[1-4])[^>]*>([\s\S]*?)<\/\1>/gi)];
    for (const h of headings) {
      const level = Number(h[1].slice(1));
      blocks.push(level === 1 ? { type: 'title', text: strip(h[2]) } : { type: 'heading', level: Math.min(3, level - 1), text: strip(h[2]) });
    }
    const lis = [...chunk.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => strip(m[1])).filter(Boolean);
    if (lis.length) { blocks.push({ type: 'list', ordered: false, items: lis }); }
    const paras = [...chunk.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => strip(m[1])).filter(Boolean);
    for (const p of paras) blocks.push({ type: 'paragraph', text: p });
  }

  for (const t of tables) {
    const trs = [...t.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
    const rows = trs.map((tr) => [...tr.matchAll(/<(td|th)[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => strip(m[2])));
    if (!rows.length) continue;
    blocks.push({ type: 'table', header: rows[0], rows: rows.slice(1) });
  }

  if (!blocks.length) blocks.push({ type: 'paragraph', text: strip(src) });
  return docFromBlocks(blocks);
}

/** Plain text → doc: blank-line separated paragraphs, # lines become headings. */
function parseText(text) {
  const blocks = [];
  for (const chunk of String(text || '').split(/\n{2,}/)) {
    const t = chunk.trim();
    if (!t) continue;
    const h = /^#{1,4}\s+(.*)$/.exec(t);
    if (h && !t.includes('\n')) blocks.push({ type: 'heading', level: 1, text: h[1] });
    else blocks.push({ type: 'paragraph', text: t.replace(/\n/g, ' ') });
  }
  return docFromBlocks(blocks.length ? blocks : [{ type: 'paragraph', text: '' }]);
}

const PARSERS = { md: parseMarkdown, markdown: parseMarkdown, csv: parseCsv, html: parseHtml, htm: parseHtml, txt: parseText, text: parseText };

function parse(content, from, opts) {
  const fn = PARSERS[String(from || 'txt').toLowerCase()];
  if (!fn) throw new Error('unsupported source format: ' + from);
  return fn(content, opts);
}

// --- schema ----------------------------------------------------------------

const SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://maftuuh1922.github.io/dock-anything/schema/doc.json',
  title: 'DockAnything document',
  type: 'object',
  $defs: {
    // Provenance (Fase 2): a Source is a { kind, ref } object or a plain ref
    // string. Kinds: data-row | file | user-input | law | agreement |
    // template | reference. See lib/proof.js.
    source: {
      oneOf: [
        { type: 'string' },
        {
          type: 'object', required: ['ref'],
          properties: {
            kind: { type: 'string' },
            ref: { type: 'string' },
            detail: { type: 'string' },
          },
        },
      ],
    },
    // A table cell is a plain string, or { value, source } when the number
    // carries provenance.
    cell: {
      oneOf: [
        { type: 'string' },
        {
          type: 'object', required: ['value'],
          properties: { value: { type: 'string' }, source: { $ref: '#/$defs/source' } },
        },
      ],
    },
  },
  properties: {
    goal: { type: 'string', description: 'The user\'s stated intent for the document, in plain language (Fase 1: `dock goal`). Recorded with the spec, never rendered.' },
    title: { type: 'string', description: 'Rendered as the document Title style.' },
    page: {
      type: 'object',
      properties: {
        orientation: { enum: ['portrait', 'landscape'] },
        size: { enum: ['A4', 'Letter'] },
      },
    },
    blocks: {
      type: 'array',
      items: {
        oneOf: [
          { type: 'object', required: ['type', 'text'], properties: { type: { enum: ['title', 'subtitle', 'paragraph', 'text', 'quote'] }, text: { type: 'string' }, align: { enum: ['left', 'center', 'right', 'justify'] }, bold: { type: 'boolean' }, source: { $ref: '#/$defs/source' } } },
          { type: 'object', required: ['type', 'text'], properties: { type: { enum: ['heading', 'h1', 'h2', 'h3'] }, level: { type: 'integer', minimum: 1, maximum: 3 }, text: { type: 'string' }, source: { $ref: '#/$defs/source' } } },
          { type: 'object', required: ['type', 'items'], properties: { type: { enum: ['list', 'bullets', 'numbers'] }, ordered: { type: 'boolean' }, items: { type: 'array', items: { oneOf: [{ type: 'string' }, { type: 'object', required: ['text'], properties: { text: { type: 'string' }, source: { $ref: '#/$defs/source' } } }] } } } },
          { type: 'object', required: ['type', 'header', 'rows'], properties: { type: { const: 'table' }, header: { type: 'array', items: { $ref: '#/$defs/cell' } }, rows: { type: 'array', items: { type: 'array', items: { $ref: '#/$defs/cell' } } }, source: { $ref: '#/$defs/source' } } },
          { type: 'object', required: ['type', 'src'], properties: { type: { const: 'image' }, src: { type: 'string', description: 'Image bytes as a data:image/...;base64,... URL' }, name: { type: 'string', description: 'File name, e.g. logo.png' }, alt: { type: 'string', description: 'Alt text' }, width: { type: 'integer', minimum: 1, description: 'Display width in pixels' }, height: { type: 'integer', minimum: 1, description: 'Display height in pixels' } } },
          { type: 'object', required: ['type'], properties: { type: { enum: ['pagebreak', 'page-break', 'spacer'] } } },
        ],
      },
    },
  },
  required: ['blocks'],
};

module.exports = { DK, build, toDocx, toHtml, toMarkdown, parse, parseMarkdown, parseCsv, parseHtml, parseText, SCHEMA };
