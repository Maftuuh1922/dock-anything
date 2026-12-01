/*
 * OOXML parts test: headers/footers, footnotes, table of contents, comments
 * as first-class model content (ticket #14, Fase 6).
 *
 * Seams under test, highest first:
 *   - engine parse/serialize (engine/docx.js + engine/ops.js): header/footer
 *     parts, footnotes.xml, comments.xml and the TOC field become model
 *     blocks/runs, editable through ops, and serialize back.
 *   - block model (server/blocks.js): spec {type:'header'|'footer'|'toc'},
 *     paragraph footnote/comment, render to DOCX/HTML/Markdown.
 *   - CLI (bin/dock.js): `dock header|footer|footnote|comment|toc|parts`.
 *   - MCP (server/mcp.js): dock_header_set, dock_footer_set,
 *     dock_footnote_add, dock_comment_add, dock_toc_update.
 *   - editor: covered by tests/editor.test.mjs (header/footer zones,
 *     footnote/comment markers, TOC indent).
 *
 * Run: node tests/ooxml-parts.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import { createRequire } from 'node:module';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  const src = fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8');
  new Function(src)();
}
const DK = globalThis.DockAnything;
const dec = new TextDecoder();
const enc = new TextEncoder();
const require = createRequire(import.meta.url);
const BLOCKS = require('../server/blocks.js');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const entriesOf = async (bytes) => {
  const entries = await DK.zip.readZip(bytes);
  const out = new Map();
  entries.forEach((v, k) => { out.set(k, v.data); });
  return out;
};
const docXmlOf = (entries) => dec.decode(entries.get('word/document.xml'));
const partOf = (entries, part) => {
  const e = entries.get(part);
  return e ? dec.decode(e) : null;
};
const countTag = (xml, tag) => (xml.match(new RegExp('<' + tag + '[\\s>/]', 'g')) || []).length;

const pyValidate = (file, script) => {
  try {
    return execFileSync('python3', ['-c', script, file], { encoding: 'utf8' }).trim();
  } catch (e) {
    return 'ERR: ' + String(e.stdout || e.message).slice(0, 300);
  }
};

/** Every part except document.xml must survive byte-identical (pass-through). */
function checkUntouchedParts(name, before, after) {
  let ok = true;
  const missing = [...before.keys()].filter((k) => !after.has(k));
  const extra = [...after.keys()].filter((k) => !before.has(k));
  if (missing.length || extra.length) {
    ok = false;
    check(name + ': no part lost/added', false, `missing=${missing} extra=${extra}`);
  } else {
    check(name + ': no part lost/added', true, `${before.size} entries`);
  }
  for (const [k, v] of before) {
    if (k === 'word/document.xml') continue;
    if (!Buffer.from(v).equals(Buffer.from(after.get(k)))) {
      ok = false;
      check(name + ': untouched part byte-identical: ' + k, false,
        `${v.length} -> ${after.get(k).length} bytes`);
    }
  }
  if (ok) check(name + ': untouched parts byte-identical', true, `${before.size - 1} parts`);
  return ok;
}

const CT = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
  '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
  '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
  '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' +
  '</Types>';
const RELS_ROOT = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';
const DOC_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId3" Type="' + R + '/header" Target="header1.xml"/>' +
  '<Relationship Id="rId4" Type="' + R + '/footer" Target="footer1.xml"/>' +
  '<Relationship Id="rId5" Type="' + R + '/footnotes" Target="footnotes.xml"/>' +
  '<Relationship Id="rId6" Type="' + R + '/comments" Target="comments.xml"/>' +
  '</Relationships>';
const HEADER_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:hdr xmlns:w="' + W + '"><w:p><w:r><w:t>Kop Surat PT Contoh</w:t></w:r></w:p></w:hdr>';
const FOOTER_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:ftr xmlns:w="' + W + '"><w:p><w:r><w:t xml:space="preserve">Halaman </w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  '<w:r><w:t>1</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>';
const FOOTNOTES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:footnotes xmlns:w="' + W + '">' +
  '<w:footnote w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:id="1"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:id="2"><w:p><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>' +
  '<w:footnoteRef/></w:r><w:r><w:t>Catatan kaki pertama.</w:t></w:r></w:p></w:footnote>' +
  '</w:footnotes>';
const COMMENTS_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:comments xmlns:w="' + W + '">' +
  '<w:comment w:id="0" w:author="Penguji" w:date="2026-01-01T00:00:00Z" w:initials="P">' +
  '<w:p><w:r><w:t>Perbaiki kalimat ini.</w:t></w:r></w:p></w:comment></w:comments>';

const TOC_SDT_PR = '<w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>' +
  '<w:docPartUnique/></w:docPartObj></w:sdtPr>';
const RICH_DOC = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:document xmlns:w="' + W + '" xmlns:r="' + R + '"><w:body>' +
  '<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Dokumen Bagian</w:t></w:r></w:p>' +
  '<w:sdt>' + TOC_SDT_PR + '<w:sdtContent>' +
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>' +
  '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>' +
  '<w:hyperlink w:anchor="_Toc1"><w:r><w:t>Pendahuluan</w:t></w:r><w:r><w:tab/></w:r></w:hyperlink>' +
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> PAGEREF _Toc1 \\h </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  '<w:r><w:t>1</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  '</w:sdtContent></w:sdt>' +
  '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>' +
  '<w:bookmarkStart w:id="1" w:name="_Toc1"/><w:r><w:t>Pendahuluan</w:t></w:r>' +
  '<w:bookmarkEnd w:id="1"/></w:p>' +
  '<w:p><w:r><w:t>Isi dengan catatan</w:t></w:r>' +
  '<w:r><w:footnoteReference w:id="2"/></w:r></w:p>' +
  '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Kalimat berkomentar</w:t></w:r>' +
  '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>' +
  '<w:sectPr><w:headerReference w:type="default" r:id="rId3"/>' +
  '<w:footerReference w:type="default" r:id="rId4"/>' +
  '<w:pgSz w:w="11906" w:h="16838"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>' +
  '<w:cols w:space="720"/></w:sectPr>' +
  '</w:body></w:document>';

async function buildPartsFixture() {
  const entries = new Map([
    ['[Content_Types].xml', enc.encode(CT)],
    ['_rels/.rels', enc.encode(RELS_ROOT)],
    ['word/document.xml', enc.encode(RICH_DOC)],
    ['word/_rels/document.xml.rels', enc.encode(DOC_RELS)],
    ['word/header1.xml', enc.encode(HEADER_XML)],
    ['word/footer1.xml', enc.encode(FOOTER_XML)],
    ['word/footnotes.xml', enc.encode(FOOTNOTES_XML)],
    ['word/comments.xml', enc.encode(COMMENTS_XML)],
  ]);
  return DK.zip.writeZip(entries);
}

function allRuns(doc) {
  const out = [];
  DK.ops.allParagraphs(doc).forEach((e) => {
    (e.block.runs || []).forEach((r) => out.push(r));
  });
  return out;
}

// --- Slice 1: engine parse — all four parts are model content -------------
{
  const doc = await DK.docx.parseDocx(await buildPartsFixture());
  check('parse: header is modeled (type, part, text)',
    doc.headers.length === 1 && doc.headers[0].type === 'default' &&
    doc.headers[0].part === 'header1.xml' && doc.headers[0].relId === 'rId3' &&
    DK.ops.headerFooterText(doc, 'header') === 'Kop Surat PT Contoh',
    JSON.stringify(doc.headers.map((h) => [h.type, h.part])));
  check('parse: footer is modeled',
    doc.footers.length === 1 && doc.footers[0].type === 'default' &&
    DK.ops.headerFooterText(doc, 'footer').includes('Halaman'),
    DK.ops.headerFooterText(doc, 'footer'));
  const footerRuns = (doc.footers[0].blocks[0].runs || []);
  check('parse: PAGE field runs are modeled (fldChar + instrText)',
    footerRuns.some((r) => r.fldChar === 'begin') &&
    footerRuns.some((r) => r.instrText === ' PAGE ') &&
    footerRuns.some((r) => r.fldChar === 'separate') &&
    footerRuns.some((r) => r.fldChar === 'end') &&
    footerRuns.some((r) => r.text === '1'),
    JSON.stringify(footerRuns.map((r) => r.fldChar || r.instrText || r.text)));
  check('parse: footnotes are modeled (id 2 + separators kept)',
    doc.footnotes.length === 3 &&
    doc.footnotes.filter((f) => f.special).length === 2 &&
    DK.ops.footnoteText(doc, 2) === 'Catatan kaki pertama.',
    JSON.stringify(doc.footnotes.map((f) => f.id)));
  check('parse: footnote reference run is modeled in the body',
    allRuns(doc).some((r) => r.footnoteId === 2),
    JSON.stringify(allRuns(doc).filter((r) => r.footnoteId !== undefined).map((r) => r.footnoteId)));
  check('parse: footnote display number is 1',
    DK.ops.footnoteNumbers(doc)[2] === 1, JSON.stringify(DK.ops.footnoteNumbers(doc)));
  check('parse: comments are modeled (author, text)',
    doc.comments.length === 1 && doc.comments[0].author === 'Penguji' &&
    doc.comments[0].date === '2026-01-01T00:00:00Z' &&
    DK.ops.commentText(doc, 0) === 'Perbaiki kalimat ini.',
    JSON.stringify(doc.comments.map((c) => [c.id, c.author])));
  check('parse: comment reference run is modeled in the body',
    allRuns(doc).some((r) => r.commentId === 0));
  check('parse: TOC is detected (field, 1 entry)',
    !!doc.toc && doc.toc.field === true && doc.toc.entryIds.length === 1,
    JSON.stringify(doc.toc));
  check('parse: TOC entries read from the field',
    JSON.stringify(DK.ops.tocEntries(doc)) ===
    JSON.stringify([{ level: 1, text: 'Pendahuluan', blockId: doc.toc.entryIds[0] }]),
    JSON.stringify(DK.ops.tocEntries(doc)));
  check('parse: headings list has the one heading',
    JSON.stringify(DK.ops.headings(doc).map((h) => [h.level, h.text])) ===
    JSON.stringify([[1, 'Pendahuluan']]));

  const before = await entriesOf(await buildPartsFixture());
  const outBytes = await DK.docx.serializeDocx(doc);
  const after = await entriesOf(outBytes);
  checkUntouchedParts('parts', before, after);
  const xml1 = docXmlOf(after);
  check('serialize: footnoteReference kept in document.xml', countTag(xml1, 'w:footnoteReference') === 1);
  check('serialize: commentReference kept in document.xml', countTag(xml1, 'w:commentReference') === 1);
  check('serialize: comment range kept', countTag(xml1, 'w:commentRangeStart') === 1 &&
    countTag(xml1, 'w:commentRangeEnd') === 1);
  check('serialize: header/footer references kept', countTag(xml1, 'w:headerReference') === 1 &&
    countTag(xml1, 'w:footerReference') === 1);
  check('serialize: TOC field kept (instrText + fldChar)',
    xml1.includes(' TOC \\o "1-3"') && countTag(xml1, 'w:fldChar') === 6 &&
    countTag(xml1, 'w:instrText') === 2, `${countTag(xml1, 'w:fldChar')} fldChar in document.xml`);
  check('serialize: PAGE field kept in the footer part',
    countTag(partOf(after, 'word/footer1.xml'), 'w:fldChar') === 3);
  check('serialize: TOC sdt kept', countTag(xml1, 'w:sdt') === 1);
  check('serialize: footnotes part keeps separator + self-reference',
    partOf(after, 'word/footnotes.xml').includes('<w:separator/>') &&
    partOf(after, 'word/footnotes.xml').includes('<w:footnoteRef/>'));
  const doc2 = await DK.docx.parseDocx(outBytes);
  check('round-trip: header/footnote/comment/TOC still modeled',
    DK.ops.headerFooterText(doc2, 'header') === 'Kop Surat PT Contoh' &&
    DK.ops.footnoteText(doc2, 2) === 'Catatan kaki pertama.' &&
    DK.ops.commentText(doc2, 0) === 'Perbaiki kalimat ini.' &&
    !!doc2.toc && doc2.toc.entryIds.length === 1);

  fs.writeFileSync('/tmp/dock-parts-rt.docx', Buffer.from(outBytes));
  const py = pyValidate('/tmp/dock-parts-rt.docx', `
import zipfile, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
for part in z.namelist():
    if part.endswith('.xml') or part.endswith('.rels'):
        xml.dom.minidom.parseString(z.read(part))
print('parts docx valid, %d entries' % len(z.namelist()))
`);
  check('round-trip: output validates as zip+xml (python)', py.startsWith('parts docx valid'), py);
}

// --- Slice 2: header/footer editing ----------------------------------------
{
  const doc = await DK.docx.parseDocx(await buildPartsFixture());
  const before = await entriesOf(await buildPartsFixture());
  const headerBlock = doc.headers[0].blocks[0];
  const n = DK.ops.replaceInParagraph(headerBlock, 'PT Contoh', 'PT Senja');
  check('edit: header text edited through ops', n === 1, `replaced=${n}`);
  const outBytes = await DK.docx.serializeDocx(doc);
  const after = await entriesOf(outBytes);
  check('edit: header part carries the new text (run text, split by the edit)',
    partOf(after, 'word/header1.xml').includes('PT Senja') &&
    partOf(after, 'word/header1.xml').includes('Kop Surat'));
  check('edit: footer part byte-identical when only the header changed',
    Buffer.from(before.get('word/footer1.xml')).equals(Buffer.from(after.get('word/footer1.xml'))));
  check('edit: footnotes/comments parts byte-identical',
    Buffer.from(before.get('word/footnotes.xml')).equals(Buffer.from(after.get('word/footnotes.xml'))) &&
    Buffer.from(before.get('word/comments.xml')).equals(Buffer.from(after.get('word/comments.xml'))));
  check('edit: headerReference still in document.xml',
    countTag(docXmlOf(after), 'w:headerReference') === 1);
  const doc2 = await DK.docx.parseDocx(outBytes);
  check('edit: re-parse sees the edited header',
    DK.ops.headerFooterText(doc2, 'header') === 'Kop Surat PT Senja');
}

{
  // A document with no header/footer gains one: part + rel + content type
  // + sectPr reference, all created by the op.
  const doc = BLOCKS.build({ blocks: [
    { type: 'heading', level: 1, text: 'Bab Satu' },
    { type: 'paragraph', text: 'Isi.' },
  ] });
  check('create: no header on a fresh doc', doc.headers.length === 0);
  const hf = DK.ops.setHeader(doc, 'Kop Baru', { type: 'default' });
  check('create: setHeader returns the part model',
    hf.part === 'header1.xml' && hf.relId === 'rId1' && hf.type === 'default',
    `${hf.part} ${hf.relId}`);
  const ft = DK.ops.setFooter(doc, '', { type: 'default' });
  DK.ops.addPageNumber(doc, 'footer');
  check('create: footer carries a PAGE field after addPageNumber',
    (ft.blocks[0].runs || []).some((r) => r.instrText === ' PAGE ') &&
    (ft.blocks[0].runs || []).some((r) => r.text === 'Page '),
    JSON.stringify(ft.blocks[0].runs.map((r) => r.fldChar || r.instrText || r.text)));
  const bytes = await DK.docx.serializeDocx(doc);
  const after = await entriesOf(bytes);
  const xml1 = docXmlOf(after);
  check('create: header part exists in the package', after.has('word/header1.xml'));
  check('create: footer part exists in the package', after.has('word/footer1.xml'));
  check('create: header text in the part',
    partOf(after, 'word/header1.xml').includes('Kop Baru'));
  check('create: rels part names both parts',
    partOf(after, 'word/_rels/document.xml.rels').includes('Target="header1.xml"') &&
    partOf(after, 'word/_rels/document.xml.rels').includes('Target="footer1.xml"'));
  check('create: content types name both parts',
    partOf(after, '[Content_Types].xml').includes('/word/header1.xml') &&
    partOf(after, '[Content_Types].xml').includes('/word/footer1.xml'));
  check('create: sectPr references both parts',
    xml1.includes('<w:headerReference w:type="default" r:id="rId1"/>') &&
    xml1.includes('<w:footerReference w:type="default" r:id="rId2"/>'));
  // Regression: a sectPr ref uses the r: prefix, so the document root must
  // declare xmlns:r — without it the file is not well-formed XML and Word
  // rejects it (caught by a strict XML parse of a generated doc).
  check('create: document.xml declares xmlns:r when it uses r:id',
    !xml1.includes(' r:id=') ||
    xml1.includes('xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'),
    xml1.slice(0, 300));
  check('create: PAGE field serialized in the footer part',
    partOf(after, 'word/footer1.xml').includes('<w:fldChar w:fldCharType="begin"/>') &&
    partOf(after, 'word/footer1.xml').includes(' PAGE '));
  const doc2 = await DK.docx.parseDocx(bytes);
  check('create: re-parse models both parts',
    DK.ops.headerFooterText(doc2, 'header') === 'Kop Baru' &&
    DK.ops.headerFooterText(doc2, 'footer').includes('Page'));
  // Same invariant inside a header part: a hyperlink run uses r:id, so
  // the header root must declare xmlns:r too.
  doc2.headers[0].blocks[0].runs = [
    { text: 'Tautan', link: 'rId9', linkAttrs: [['r:id', 'rId9']] },
  ];
  const hdrXml = partOf(await entriesOf(await DK.docx.serializeDocx(doc2)), 'word/header1.xml');
  check('create: header part declares xmlns:r when a link uses r:id',
    !hdrXml.includes(' r:id=') ||
    hdrXml.includes('xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'),
    hdrXml.slice(0, 300));
  check('create: setHeader replaces content, keeps the relationship',
    DK.ops.setHeader(doc2, 'Kop Lain').relId === 'rId1' &&
    DK.ops.headerFooterText(doc2, 'header') === 'Kop Lain');
  let threw = '';
  try { DK.ops.setHeader(doc2, 'x', { type: 'middle' }); } catch (e) { threw = e.message; }
  check('create: bad header type throws', /default, first or even/.test(threw), threw);
  const first = DK.ops.setHeader(doc2, 'Halaman Pertama', { type: 'first' });
  check('create: first-page header is a second part',
    first.part === 'header2.xml' && doc2.headers.length === 2,
    `${first.part}, ${doc2.headers.length} headers`);
  const bytes2 = await DK.docx.serializeDocx(doc2);
  const xml2 = docXmlOf(await entriesOf(bytes2));
  check('create: sectPr references both header types',
    xml2.includes('w:type="first"') && xml2.includes('w:type="default"'));
}

// --- Slice 3: footnotes + comments ------------------------------------------
{
  const doc = BLOCKS.build({ blocks: [
    { type: 'heading', level: 1, text: 'Bab Satu' },
    { type: 'paragraph', text: 'Kalimat penting.' },
    { type: 'paragraph', text: 'Kalimat berkomentar.' },
  ] });
  const target = doc.blocks[1];
  const added = DK.ops.addFootnote(doc, target.id, 'Sumber: arsip 2024.');
  check('footnote: addFootnote returns id 2 (after the separators)',
    added.id === 2, `id=${added.id}`);
  check('footnote: marker run in the paragraph',
    (target.runs || []).some((r) => r.footnoteId === 2));
  check('footnote: entry text round-trips in the model',
    DK.ops.footnoteText(doc, 2) === 'Sumber: arsip 2024.');
  check('footnote: display number is 1', DK.ops.footnoteNumbers(doc)[2] === 1);
  const added2 = DK.ops.addFootnote(doc, target.id, 'Catatan kedua.');
  check('footnote: second footnote gets id 3', added2.id === 3);
  check('footnote: numbers follow reference order',
    DK.ops.footnoteNumbers(doc)[2] === 1 && DK.ops.footnoteNumbers(doc)[3] === 2);

  const cTarget = doc.blocks[2];
  const cAdded = DK.ops.addComment(doc, cTarget.id, 'Tolong perjelas.', 'Rani');
  check('comment: addComment returns id 0', cAdded.id === 0, `id=${cAdded.id}`);
  check('comment: range inlines anchor the paragraph',
    (cTarget.inlines || []).some((i) => i.xml.includes('commentRangeStart')) &&
    (cTarget.inlines || []).some((i) => i.xml.includes('commentRangeEnd')));
  check('comment: marker run in the paragraph',
    (cTarget.runs || []).some((r) => r.commentId === 0));
  check('comment: entry keeps author + text',
    DK.ops.commentText(doc, 0) === 'Tolong perjelas.' && doc.comments[0].author === 'Rani');
  DK.ops.addComment(doc, cTarget.id, 'Setuju.', 'Budi');
  check('comment: second comment gets id 1', doc.comments.length === 2 && doc.comments[1].id === 1);

  const bytes = await DK.docx.serializeDocx(doc);
  const after = await entriesOf(bytes);
  const xml1 = docXmlOf(after);
  check('footnote: footnotes.xml created with separators + entries',
    after.has('word/footnotes.xml') &&
    partOf(after, 'word/footnotes.xml').includes('<w:separator/>') &&
    partOf(after, 'word/footnotes.xml').includes('Sumber: arsip 2024.'));
  check('footnote: marker in document.xml',
    countTag(xml1, 'w:footnoteReference') === 2);
  // Ticket #24: inside a footnote paragraph (word/footnotes.xml) Word and
  // LibreOffice expect <w:footnoteRef/> — <w:footnoteReference w:id="N"/>
  // there makes LibreOffice 24.2 refuse to load the document. Body runs
  // keep footnoteReference (checked above: 2 in document.xml).
  const fnXml = partOf(after, 'word/footnotes.xml');
  check('footnote: marker inside footnotes.xml is footnoteRef, not footnoteReference',
    fnXml.includes('<w:footnoteRef/>') && !fnXml.includes('footnoteReference'),
    fnXml.slice(0, 500));
  check('comment: comments.xml created',
    after.has('word/comments.xml') &&
    partOf(after, 'word/comments.xml').includes('Tolong perjelas.') &&
    partOf(after, 'word/comments.xml').includes('w:author="Rani"'));
  check('comment: range + reference in document.xml',
    countTag(xml1, 'w:commentRangeStart') === 2 &&
    countTag(xml1, 'w:commentReference') === 2);
  check('footnote/comment: rels + content types registered',
    partOf(after, 'word/_rels/document.xml.rels').includes('Target="footnotes.xml"') &&
    partOf(after, 'word/_rels/document.xml.rels').includes('Target="comments.xml"') &&
    partOf(after, '[Content_Types].xml').includes('/word/footnotes.xml'));
  const doc2 = await DK.docx.parseDocx(bytes);
  check('footnote/comment: re-parse keeps both modeled',
    DK.ops.footnoteText(doc2, 2) === 'Sumber: arsip 2024.' &&
    DK.ops.commentText(doc2, 1) === 'Setuju.' &&
    DK.ops.footnoteNumbers(doc2)[3] === 2);
  // Ticket #24: the marker run inside the footnote entry survives a
  // round-trip as a modeled footnoteId (not anonymous raw XML), so the
  // editor and HTML/Markdown export keep showing the footnote number.
  const fnEntry = (doc2.footnotes || []).find((f) => f.id === 2) || { blocks: [] };
  check('footnote: re-parse restores the marker run inside the footnote entry',
    (fnEntry.blocks[0] || { runs: [] }).runs.some((r) => r.footnoteId === 2),
    JSON.stringify((fnEntry.blocks[0] || { runs: [] }).runs.map((r) => r.footnoteId)));
  let threw = '';
  try { DK.ops.addFootnote(doc2, 'no-such-block', 'x'); } catch (e) { threw = e.message; }
  check('footnote: unknown block throws', /not found/.test(threw), threw);
}

// --- Slice 4: table of contents ----------------------------------------------
{
  const doc = BLOCKS.build({ blocks: [
    { type: 'heading', level: 1, text: 'Pendahuluan' },
    { type: 'paragraph', text: 'Isi bab satu.' },
    { type: 'heading', level: 2, text: 'Latar Belakang' },
    { type: 'paragraph', text: 'Isi bab dua.' },
    { type: 'heading', level: 1, text: 'Penutup' },
  ] });
  check('toc: no TOC on a fresh doc', doc.toc === null);
  const res = DK.ops.insertToc(doc, null);
  check('toc: insertToc reports the heading count',
    res.entries === 3 && res.headings === 3, JSON.stringify(res));
  check('toc: TOC detected after insert', !!doc.toc && doc.toc.field === true);
  check('toc: entries mirror the headings',
    JSON.stringify(DK.ops.tocEntries(doc).map((e) => [e.level, e.text])) ===
    JSON.stringify([[1, 'Pendahuluan'], [2, 'Latar Belakang'], [1, 'Penutup']]));
  check('toc: headings gained _Toc bookmarks',
    doc.blocks.some((b) => (b.inlines || []).some((i) => i.xml.includes('_Toc1'))) &&
    doc.blocks.some((b) => (b.inlines || []).some((i) => i.xml.includes('_Toc2'))));
  const bytes = await DK.docx.serializeDocx(doc);
  const xml1 = docXmlOf(await entriesOf(bytes));
  check('toc: field instruction serialized',
    xml1.includes(' TOC \\o "1-3"') && countTag(xml1, 'w:instrText') === 4,
    `${countTag(xml1, 'w:instrText')} instrText`);
  check('toc: sdt wrapper serialized', countTag(xml1, 'w:sdt') === 1);
  check('toc: entries link to their bookmarks',
    xml1.includes('w:anchor="_Toc1"') && xml1.includes('PAGEREF _Toc2'));
  check('toc: bookmarks serialized on the headings',
    countTag(xml1, 'w:bookmarkStart') === 3 && countTag(xml1, 'w:bookmarkEnd') === 3);
  const doc2 = await DK.docx.parseDocx(bytes);
  check('toc: re-parse detects the TOC + entries',
    !!doc2.toc && DK.ops.tocEntries(doc2).length === 3 &&
    DK.ops.tocEntries(doc2)[1].text === 'Latar Belakang');

  // Rename a heading -> updateToc rewrites the entry label, keeps the link.
  const h1 = DK.ops.headings(doc2)[0];
  DK.ops.replaceInParagraph(DK.ops.findBlockDeep(doc2, h1.blockId), 'Pendahuluan', 'Pembukaan');
  const upd1 = DK.ops.updateToc(doc2);
  check('toc: updateToc after a rename',
    upd1.updated && DK.ops.tocEntries(doc2)[0].text === 'Pembukaan',
    JSON.stringify(DK.ops.tocEntries(doc2).map((e) => e.text)));
  const xml2 = docXmlOf(await entriesOf(await DK.docx.serializeDocx(doc2)));
  check('toc: renamed entry keeps its hyperlink + PAGEREF',
    xml2.includes('w:anchor="_Toc1"') && xml2.includes('PAGEREF _Toc1'));

  // Add a heading -> updateToc adds an entry; remove one -> entry removed.
  const penutup = DK.ops.headings(doc2).find((h) => h.text === 'Penutup');
  DK.ops.insertParagraph(doc2, penutup.blockId, 'Lampiran', 'Heading1');
  DK.ops.updateToc(doc2);
  check('toc: updateToc adds an entry for a new heading',
    DK.ops.tocEntries(doc2).length === 4 &&
    DK.ops.tocEntries(doc2)[3].text === 'Lampiran',
    JSON.stringify(DK.ops.tocEntries(doc2).map((e) => e.text)));
  const xml3 = docXmlOf(await entriesOf(await DK.docx.serializeDocx(doc2)));
  check('toc: new entry links to the new heading bookmark',
    xml3.includes('w:anchor="_Toc4"') && xml3.includes('PAGEREF _Toc4'));
  const latar = DK.ops.headings(doc2).find((h) => h.text === 'Latar Belakang');
  DK.ops.deleteBlock(doc2, latar.blockId);
  DK.ops.updateToc(doc2);
  check('toc: updateToc drops the entry of a removed heading',
    DK.ops.tocEntries(doc2).length === 3 &&
    !DK.ops.tocEntries(doc2).some((e) => e.text === 'Latar Belakang'),
    JSON.stringify(DK.ops.tocEntries(doc2).map((e) => e.text)));
  const doc3 = await DK.docx.parseDocx(await DK.docx.serializeDocx(doc2));
  check('toc: round-trip keeps the updated TOC',
    DK.ops.tocEntries(doc3).length === 3 &&
    DK.ops.tocEntries(doc3)[0].text === 'Pembukaan');
}

{
  // A plain TOC (TOC-styled paragraphs, no field) updates the same way.
  const doc = BLOCKS.build({ blocks: [
    { type: 'heading', level: 1, text: 'Satu' },
    { type: 'heading', level: 1, text: 'Dua' },
  ] });
  const p1 = DK.ops.newParagraph('Satu');
  p1.style = 'TOC1';
  const p2 = DK.ops.newParagraph('Dua');
  p2.style = 'TOC1';
  doc.blocks.unshift(p2);
  doc.blocks.unshift(p1);
  doc.toc = DK.docx.detectToc(doc);
  check('toc: plain TOC detected (no field)', !!doc.toc && doc.toc.field === false);
  DK.ops.replaceInParagraph(DK.ops.findBlockDeep(doc, DK.ops.headings(doc)[1].blockId), 'Dua', 'Dua Baru');
  DK.ops.updateToc(doc);
  check('toc: plain TOC entry updated',
    DK.ops.tocEntries(doc)[1].text === 'Dua Baru',
    JSON.stringify(DK.ops.tocEntries(doc).map((e) => e.text)));
}

{
  // updateToc repairs a TOC entry whose label merged with its tab run
  // ('Label\t' in one run — what an editor flush produces) and whose
  // hyperlink was lost (what an editor flush used to do): the label is
  // split back out and re-linked to the heading's bookmark.
  const doc = BLOCKS.build({ blocks: [
    { type: 'heading', level: 1, text: 'Satu' },
    { type: 'heading', level: 1, text: 'Dua' },
  ] });
  DK.ops.insertToc(doc, null);
  const entry = DK.ops.findBlockDeep(doc, DK.ops.tocEntries(doc)[0].blockId);
  entry.runs = [
    { text: 'Satu\t' },
    { text: '', fldChar: 'begin' },
    { text: '', instrText: ' PAGEREF _Toc1 \\h ' },
    { text: '', fldChar: 'separate' },
    { text: '1' },
    { text: '', fldChar: 'end' },
  ];
  DK.ops.replaceInParagraph(DK.ops.findBlockDeep(doc, DK.ops.headings(doc)[0].blockId), 'Satu', 'Satu Baru');
  DK.ops.updateToc(doc);
  check('toc: merged label/tab run is split back out on update',
    DK.ops.tocEntries(doc)[0].text === 'Satu Baru',
    JSON.stringify(DK.ops.tocEntries(doc).map((e) => e.text)));
  const xml = docXmlOf(await entriesOf(await DK.docx.serializeDocx(doc)));
  check('toc: repaired entry is hyperlinked again',
    xml.includes('w:anchor="_Toc1"'));
}

// --- Slice 5: block model (server/blocks.js) -------------------------------
{
  const doc = BLOCKS.build({
    title: 'Laporan',
    blocks: [
      { type: 'header', text: 'Kop Laporan' },
      { type: 'toc' },
      { type: 'heading', level: 1, text: 'Pendahuluan' },
      { type: 'paragraph', text: 'Kalimat penting.', footnote: 'Sumber: arsip 2024.' },
      { type: 'paragraph', text: 'Kalimat berkomentar.', comment: { author: 'Rani', text: 'Perjelas ini.' } },
      { type: 'heading', level: 1, text: 'Penutup' },
      { type: 'footer', text: 'Dokumen Rahasia', pageNumber: true },
    ],
  });
  check('spec: header block sets the header',
    DK.ops.headerFooterText(doc, 'header') === 'Kop Laporan');
  check('spec: footer block sets the footer + PAGE field',
    DK.ops.headerFooterText(doc, 'footer').includes('Dokumen Rahasia') &&
    DK.ops.headerFooterText(doc, 'footer').includes('Page'));
  check('spec: toc block built from the spec headings',
    DK.ops.tocEntries(doc).length === 2 &&
    DK.ops.tocEntries(doc)[0].text === 'Pendahuluan' &&
    DK.ops.tocEntries(doc)[1].text === 'Penutup',
    JSON.stringify(DK.ops.tocEntries(doc).map((e) => e.text)));
  check('spec: toc comes before the headings (position kept)',
    doc.blocks.findIndex((b) => (b.runs || []).some((r) => r.instrText && /TOC/.test(r.instrText))) <
    doc.blocks.findIndex((b) => b.style === 'Heading1'));
  check('spec: paragraph footnote attached',
    DK.ops.footnoteText(doc, 2) === 'Sumber: arsip 2024.');
  check('spec: paragraph comment attached',
    DK.ops.commentText(doc, 0) === 'Perjelas ini.' && doc.comments[0].author === 'Rani');
  const bytes = await BLOCKS.toDocx(doc);
  const doc2 = await DK.docx.parseDocx(bytes);
  check('spec: header/footer/footnote/comment/toc survive build -> docx -> parse',
    DK.ops.headerFooterText(doc2, 'header') === 'Kop Laporan' &&
    DK.ops.footnoteText(doc2, 2) === 'Sumber: arsip 2024.' &&
    DK.ops.commentText(doc2, 0) === 'Perjelas ini.' &&
    DK.ops.tocEntries(doc2).length === 2);
  const html = BLOCKS.toHtml(doc, { isDoc: true });
  check('spec: HTML renders <header> + <footer>',
    html.includes('<header class="dock-header"') && html.includes('Kop Laporan') &&
    html.includes('<footer class="dock-footer"') && html.includes('Dokumen Rahasia'));
  check('spec: HTML renders footnote marker + footnotes section',
    html.includes('<sup class="dock-fn"><a href="#fn-1">1</a></sup>') &&
    html.includes('<li id="fn-1">Sumber: arsip 2024.</li>'),
    html.slice(html.indexOf('dock-footnotes') - 40, html.indexOf('dock-footnotes') + 120));
  check('spec: HTML renders comment marker + comments section',
    html.includes('class="dock-cmt"') && html.includes('<strong>Rani</strong>: Perjelas ini.'));
  check('spec: HTML renders TOC entries as indented lines',
    html.includes('class="dock-toc"') && html.includes('Pendahuluan'));
  check('spec: HTML field runs render no stray text (no "TOC \\o" visible)',
    !html.includes('TOC \\o') && !html.includes('PAGE'));
  const md = BLOCKS.toMarkdown(doc, { isDoc: true });
  check('spec: Markdown renders footnote reference + definition',
    md.includes('Kalimat penting.[^1]') && md.includes('[^1]: Sumber: arsip 2024.'),
    md.split('\n').filter((l) => l.includes('[^')).join(' | '));
  check('spec: Markdown renders comment reference + definition',
    md.includes('[^c1]') && md.includes('[^c1]: Rani: Perjelas ini.'));
  check('spec: Markdown renders header/footer text',
    md.startsWith('Kop Laporan') && md.includes('Dokumen Rahasia'));
  check('spec: Markdown renders TOC entries as list items',
    md.includes('- Pendahuluan') && md.includes('- Penutup'));
  const schemaParts = (BLOCKS.SCHEMA.properties.blocks.items.oneOf || [])
    .filter((v) => JSON.stringify(v).includes('"toc"') || JSON.stringify(v).includes('"header"'));
  check('spec: JSON Schema documents header/footer/toc blocks', schemaParts.length >= 2,
    `${schemaParts.length} schema entries`);
}

{
  // HTML/Markdown render of a parsed document (not just a built one).
  const doc = await DK.docx.parseDocx(await buildPartsFixture());
  const html = BLOCKS.toHtml(doc, { isDoc: true });
  check('render: parsed header/footer render in HTML',
    html.includes('Kop Surat PT Contoh') && html.includes('Halaman'));
  check('render: parsed footnote renders in HTML',
    html.includes('Catatan kaki pertama.') && html.includes('href="#fn-1"'));
  check('render: parsed comment renders in HTML',
    html.includes('Perbaiki kalimat ini.') && html.includes('Penguji'));
  check('render: parsed TOC entry renders in HTML',
    html.includes('class="dock-toc"') && html.includes('Pendahuluan'));
  const md = BLOCKS.toMarkdown(doc, { isDoc: true });
  check('render: parsed footnote renders in Markdown',
    md.includes('[^1]: Catatan kaki pertama.'));
  check('render: parsed comment renders in Markdown',
    md.includes('[^c1]: Penguji: Perbaiki kalimat ini.'));
}


// --- Slice 6: CLI (bin/dock.js) ---------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-parts-cli-'));
  const DOCK = path.join(ROOT, 'bin', 'dock.js');
  const run = (...args) => spawnSync(process.execPath, [DOCK, ...args], { cwd: tmp, encoding: 'utf8' });
  const ok = (res, msg) => {
    check('cli: ' + msg, res.status === 0, res.status === 0 ? '' : `exit ${res.status}\n${res.stdout}\n${res.stderr}`);
    return res.stdout;
  };
  fs.writeFileSync(path.join(tmp, 'spec.json'), JSON.stringify({
    title: 'Dokumen CLI',
    blocks: [
      { type: 'heading', level: 1, text: 'Pendahuluan' },
      { type: 'paragraph', text: 'Kalimat penting.' },
      { type: 'heading', level: 1, text: 'Penutup' },
    ],
  }));
  ok(run('generate', 'spec.json', 'cli.docx'), 'generate builds the doc');
  const struct = JSON.parse(ok(run('structure', 'cli.docx', '--json'), 'structure lists blocks'));
  const para = struct.blocks.find((b) => b.type === 'paragraph' && b.text.includes('Kalimat penting'));
  check('cli: structure finds the target paragraph', !!para, para ? para.id : 'no paragraph');
  const hOut = JSON.parse(ok(run('header', 'set', 'cli.docx', 'Kop CLI', '--json'), 'header set'));
  check('cli: header set reports the part', hOut.part_name === 'header1.xml' && hOut.text === 'Kop CLI',
    JSON.stringify(hOut));
  const fOut = JSON.parse(ok(run('footer', 'set', 'cli.docx', 'Rahasia', '--page-number', '--json'), 'footer set --page-number'));
  check('cli: footer set reports the part', fOut.part_name === 'footer1.xml', JSON.stringify(fOut));
  const fnOut = JSON.parse(ok(run('footnote', 'add', 'cli.docx', '--block', para.id, '--text', 'Catatan CLI.', '--json'), 'footnote add'));
  check('cli: footnote add reports id + number',
    fnOut.footnote_id === 2 && fnOut.number === 1, JSON.stringify(fnOut));
  const cOut = JSON.parse(ok(run('comment', 'add', 'cli.docx', '--block', para.id, '--text', 'Perjelas.', '--author', 'Rani', '--json'), 'comment add'));
  check('cli: comment add reports id + author',
    cOut.comment_id === 0 && cOut.author === 'Rani', JSON.stringify(cOut));
  const tOut = JSON.parse(ok(run('toc', 'update', 'cli.docx', '--json'), 'toc update'));
  check('cli: toc update reports entries from headings',
    tOut.entries === 2 && tOut.headings === 2, JSON.stringify(tOut));
  const parts = JSON.parse(ok(run('parts', 'cli.docx', '--json'), 'parts --json'));
  check('cli: parts lists header/footer/footnote/comment/toc',
    parts.headers[0].text === 'Kop CLI' &&
    parts.footers[0].text.includes('Rahasia') &&
    parts.footnotes[0].text === 'Catatan CLI.' &&
    parts.comments[0].author === 'Rani' &&
    parts.toc.entries.length === 2,
    JSON.stringify(parts.toc));
  const entries = await DK.zip.readZip(new Uint8Array(fs.readFileSync(path.join(tmp, 'cli.docx'))));
  const xml1 = dec.decode(entries.get('word/document.xml').data);
  check('cli: on-disk docx has the PAGE field + TOC field',
    dec.decode(entries.get('word/footer1.xml').data).includes(' PAGE ') &&
    xml1.includes(' TOC \\o "1-3"'));
  check('cli: on-disk docx has the footnote + comment parts',
    entries.has('word/footnotes.xml') && entries.has('word/comments.xml'));
  const bad = run('header', 'set', 'cli.docx', 'x', '--type', 'middle');
  check('cli: bad header type exits non-zero', bad.status !== 0, `exit ${bad.status}`);
  const badFn = run('footnote', 'add', 'cli.docx', '--block', 'no-such-block', '--text', 'x');
  check('cli: footnote on unknown block exits non-zero', badFn.status !== 0, `exit ${badFn.status}`);
  const dry = run('--dry-run', 'header', 'set', 'cli.docx', 'Tidak Tertulis');
  check('cli: --dry-run writes nothing',
    dry.status === 0 && dry.stdout.includes('DRY-RUN'), dry.stdout.trim());
}

// --- Slice 7: MCP (server/mcp.js) --------------------------------------------
{
  const { spawn } = await import('node:child_process');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-parts-mcp-'));
  fs.writeFileSync(path.join(ws, 'sample.docx'), Buffer.from(await BLOCKS.toDocx({
    title: 'Dokumen MCP',
    blocks: [
      { type: 'heading', level: 1, text: 'Pendahuluan' },
      { type: 'paragraph', text: 'Kalimat penting untuk MCP.' },
      { type: 'heading', level: 1, text: 'Penutup' },
    ],
  })));
  const mcpEnv = { ...process.env, DOCK_WORKSPACE: ws };
  delete mcpEnv.DOCK_AI_API_KEY; delete mcpEnv.DOCK_AI_BASE_URL; delete mcpEnv.DOCK_AI_MODEL;
  const child = spawn('node', [path.join(ROOT, 'server', 'mcp.js')], {
    cwd: ROOT, env: mcpEnv, stdio: ['pipe', 'pipe', 'pipe'],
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
      if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const request = (method, params, timeoutMs = 15000) => {
    const id = nextId++;
    const p = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)); }, timeoutMs);
      pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return p;
  };
  const tool = async (name, args) => {
    const res = await request('tools/call', { name, arguments: args });
    if (res.error) throw new Error(res.error.message);
    const text = res.result.content[0].text;
    if (res.result.isError) throw new Error(text);
    return JSON.parse(text);
  };
  try {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dock-test', version: '1.0.0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const list = await request('tools/list');
    const toolNames = (list.result.tools || []).map((t) => t.name);
    check('mcp: tools/list has the five new tools',
      ['dock_header_set', 'dock_footer_set', 'dock_footnote_add', 'dock_comment_add', 'dock_toc_update']
        .every((t) => toolNames.includes(t)), `${toolNames.length} tools`);
    const opened = await tool('dock_open', { file: 'sample.docx' });
    check('mcp: dock_open summary carries empty parts',
      opened.parts && opened.parts.headers.length === 0 && opened.parts.toc === null,
      JSON.stringify(opened.parts));
    const struct = await tool('dock_structure', { id: opened.id });
    const para = struct.blocks.find((b) => b.type === 'paragraph' && b.text.includes('Kalimat penting'));
    const h = await tool('dock_header_set', { id: opened.id, text: 'Kop MCP' });
    check('mcp: dock_header_set creates the part',
      h.part === 'header1.xml' && h.text === 'Kop MCP', JSON.stringify(h));
    const f = await tool('dock_footer_set', { id: opened.id, text: 'Rahasia', page_number: true });
    check('mcp: dock_footer_set with page_number',
      f.part === 'footer1.xml' && f.page_number === true, JSON.stringify(f));
    const fn = await tool('dock_footnote_add', { id: opened.id, block_id: para.id, text: 'Catatan MCP.' });
    check('mcp: dock_footnote_add returns id + number',
      fn.footnote_id === 2 && fn.number === 1, JSON.stringify(fn));
    const cm = await tool('dock_comment_add', { id: opened.id, block_id: para.id, text: 'Perjelas.', author: 'Rani' });
    check('mcp: dock_comment_add returns id + author',
      cm.comment_id === 0 && cm.author === 'Rani', JSON.stringify(cm));
    const tc = await tool('dock_toc_update', { id: opened.id });
    check('mcp: dock_toc_update builds entries from headings',
      tc.entries === 2 && tc.headings === 2, JSON.stringify(tc));
    await tool('dock_save', { id: opened.id });
    const saved = await DK.docx.parseDocx(new Uint8Array(fs.readFileSync(path.join(ws, 'sample.docx'))));
    check('mcp: saved file carries all four parts modeled',
      DK.ops.headerFooterText(saved, 'header') === 'Kop MCP' &&
      DK.ops.footnoteText(saved, 2) === 'Catatan MCP.' &&
      DK.ops.commentText(saved, 0) === 'Perjelas.' &&
      DK.ops.tocEntries(saved).length === 2);
    let threw = '';
    try { await tool('dock_footnote_add', { id: opened.id, block_id: 'no-such', text: 'x' }); }
    catch (e) { threw = e.message; }
    check('mcp: footnote on unknown block errors', /not found/.test(threw), threw);
  } finally {
    child.kill();
    if (stderr) console.log('mcp stderr: ' + stderr.slice(0, 300));
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`=== OOXML-PARTS: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
