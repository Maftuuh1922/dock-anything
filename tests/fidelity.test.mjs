/*
 * Fidelity test: DOCX upload -> parse -> serialize round-trip must not lose
 * content. This is the regression test for the reported bug: "output dokumen
 * yang di-upload belum tampil seperti dokumen aslinya".
 *
 * Feedback loop (skill diagnosing-bugs): node tests/fidelity.test.mjs
 * Deterministic, no network, no timestamps asserted (ZIP bytes differ run
 * to run; all assertions compare decompressed part bytes / parsed XML).
 *
 * Fixtures:
 *  A. demo/sample.docx    — real Word/SuperDoc file: hyperlink, content
 *     controls (w:sdt), tracked changes, comment ranges, trPr, rsid attrs.
 *  B. examples/resume.docx — minimal real file; must round-trip byte-identical.
 *  C. synthetic rich fixture built in-test from literal OOXML + engine ZIP
 *     (styles, header/footer, 1x1 PNG image, numbering, table with trPr,
 *     hyperlink, inline + block-level sdt, ins/del, comment range, page-break
 *     br, footnote, TOC field). Minimised repro: one construct per paragraph,
 *     every element load-bearing — removing any one makes its assertion go green.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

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

const entriesOf = async (bytes) => {
  const entries = await DK.zip.readZip(bytes);
  const out = new Map();
  entries.forEach((v, k) => { out.set(k, v.data); });
  return out;
};
const countTag = (xml, tag) => (xml.match(new RegExp('<' + tag + '[\\s>/]', 'g')) || []).length;
const countSub = (xml, sub) => xml.split(sub).length - 1;
const docXml = (entries) => dec.decode(entries.get('word/document.xml'));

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
    const a = Buffer.from(v), b = Buffer.from(after.get(k));
    if (!a.equals(b)) {
      ok = false;
      check(name + ': untouched part byte-identical: ' + k, false, `${a.length} -> ${b.length} bytes`);
    }
  }
  if (ok) check(name + ': untouched parts byte-identical', true, `${before.size - 1} parts`);
  const orderBefore = [...before.keys()].join('|');
  const orderAfter = [...after.keys()].join('|');
  check(name + ': ZIP entry order preserved', orderBefore === orderAfter);
  return ok;
}

// --- Fixture A: demo/sample.docx (real file, rich constructs) ---------------
{
  const origBytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'demo', 'sample.docx')));
  const before = await entriesOf(origBytes);
  const doc = await DK.docx.parseDocx(origBytes);
  const text0 = DK.ops.docText(doc);
  const outBytes = await DK.docx.serializeDocx(doc);
  const after = await entriesOf(outBytes);
  const xml0 = docXml(before), xml1 = docXml(after);

  checkUntouchedParts('sample', before, after);
  check('sample: hyperlink survives', countTag(xml1, 'w:hyperlink') === countTag(xml0, 'w:hyperlink'),
    `${countTag(xml0, 'w:hyperlink')} -> ${countTag(xml1, 'w:hyperlink')}`);
  check('sample: hyperlink target kept', xml1.includes('r:id="rId9"'));
  check('sample: sdt survives', countTag(xml1, 'w:sdt') === countTag(xml0, 'w:sdt'),
    `${countTag(xml0, 'w:sdt')} -> ${countTag(xml1, 'w:sdt')}`);
  check('sample: sdtPr survives', countTag(xml1, 'w:sdtPr') === 2, `${countTag(xml1, 'w:sdtPr')}`);
  check('sample: ins survives', countTag(xml1, 'w:ins') === countTag(xml0, 'w:ins'),
    `${countTag(xml0, 'w:ins')} -> ${countTag(xml1, 'w:ins')}`);
  check('sample: del survives', countTag(xml1, 'w:del') === countTag(xml0, 'w:del'),
    `${countTag(xml0, 'w:del')} -> ${countTag(xml1, 'w:del')}`);
  const trackIds = [...xml1.matchAll(/<w:(?:ins|del) w:id="(\d+)"/g)].map((m) => m[1]);
  check('sample: tracked-change ids preserved', trackIds.sort().join(',') === '0,1,2,3,4',
    `ids=${trackIds.sort().join(',')}`);
  check('sample: tracked-change ids unique', new Set(trackIds).size === trackIds.length);
  check('sample: ins keeps w16du:dateUtc', xml1.includes('w16du:dateUtc="2026-02-12T22:01:00Z"'));
  check('sample: commentRangeStart survives',
    countTag(xml1, 'w:commentRangeStart') === countTag(xml0, 'w:commentRangeStart'),
    `${countTag(xml0, 'w:commentRangeStart')} -> ${countTag(xml1, 'w:commentRangeStart')}`);
  check('sample: commentRangeEnd survives',
    countTag(xml1, 'w:commentRangeEnd') === countTag(xml0, 'w:commentRangeEnd'),
    `${countTag(xml0, 'w:commentRangeEnd')} -> ${countTag(xml1, 'w:commentRangeEnd')}`);
  check('sample: trPr survives', countTag(xml1, 'w:trPr') === countTag(xml0, 'w:trPr'),
    `${countTag(xml0, 'w:trPr')} -> ${countTag(xml1, 'w:trPr')}`);
  for (const t of ['w:p', 'w:tbl', 'w:tr', 'w:tc']) {
    check(`sample: ${t} count preserved`, countTag(xml1, t) === countTag(xml0, t),
      `${countTag(xml0, t)} -> ${countTag(xml1, t)}`);
  }
  check('sample: w14:paraId preserved', countSub(xml1, 'w14:paraId') === countSub(xml0, 'w14:paraId'),
    `${countSub(xml0, 'w14:paraId')} -> ${countSub(xml1, 'w14:paraId')}`);
  check('sample: rsid attrs preserved', countSub(xml1, 'rsidR') === countSub(xml0, 'rsidR'),
    `${countSub(xml0, 'rsidR')} -> ${countSub(xml1, 'rsidR')}`);
  // Model-level: text inside content controls must be visible to the editor.
  check('sample: sdt text in model (ins inside sdt)', text0.includes('the Party envisioned'),
    'sdt1 ins text');
  check('sample: sdt text in model (plain sdt run)', text0.includes('exceptional'), 'sdt2 text');
  check('sample: hyperlink text in model', text0.includes('we have a component'));
  const doc2 = await DK.docx.parseDocx(outBytes);
  check('sample: round-trip text identical', DK.ops.docText(doc2) === text0);
  check('sample: sdt text survives round-trip', DK.ops.docText(doc2).includes('exceptional'));

  // One small edit (ops): untouched parts stay byte-identical, constructs stay.
  const dEdit = await DK.docx.parseDocx(origBytes);
  const n = DK.ops.replaceInDoc(dEdit, 'Agreement', 'DEAL', { all: false });
  check('sample: edit applied', n === 1, `replaced=${n}`);
  const editBytes = await DK.docx.serializeDocx(dEdit);
  const editEntries = await entriesOf(editBytes);
  checkUntouchedParts('sample+edit', before, editEntries);
  const editXml = docXml(editEntries);
  check('sample+edit: hyperlink still present', countTag(editXml, 'w:hyperlink') === 1);
  check('sample+edit: sdt still present', countTag(editXml, 'w:sdt') === 2);
  check('sample+edit: comment range still present', countTag(editXml, 'w:commentRangeStart') === 1);
  check('sample+edit: trPr still present', countTag(editXml, 'w:trPr') === 3);
  check('sample+edit: edited text present', DK.ops.docText(await DK.docx.parseDocx(editBytes)).includes('DEAL'));

  fs.writeFileSync('/tmp/dock-fidelity-sample.docx', Buffer.from(outBytes));
  const py = pyValidate('/tmp/dock-fidelity-sample.docx', `
import zipfile, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
xml.dom.minidom.parseString(z.read('word/document.xml'))
print('zip ok')
`);
  check('sample: output validates as zip+xml (python)', py.startsWith('zip ok'), py);
}

// --- Fixture B: examples/resume.docx (must be byte-identical) --------------
{
  const origBytes = new Uint8Array(fs.readFileSync(path.join(ROOT, 'examples', 'resume.docx')));
  const before = await entriesOf(origBytes);
  const doc = await DK.docx.parseDocx(origBytes);
  const outBytes = await DK.docx.serializeDocx(doc);
  const after = await entriesOf(outBytes);
  checkUntouchedParts('resume', before, after);
  check('resume: document.xml byte-identical',
    Buffer.from(before.get('word/document.xml')).equals(Buffer.from(after.get('word/document.xml'))),
    `${before.get('word/document.xml').length} bytes`);
  check('resume: text identical',
    DK.ops.docText(await DK.docx.parseDocx(outBytes)) === DK.ops.docText(doc));
}

// --- Fixture C: synthetic rich docx (minimised repro, literal OOXML) --------
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64');
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Default Extension="png" ContentType="image/png"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
  '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
  '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
  '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
  '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
  '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' +
  '<Override PartName="/word/fontTable.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.fontTable+xml"/>' +
  '</Types>';
const RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '</Relationships>';
const DOC_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="' + R + '/styles" Target="styles.xml"/>' +
  '<Relationship Id="rId2" Type="' + R + '/numbering" Target="numbering.xml"/>' +
  '<Relationship Id="rId3" Type="' + R + '/header" Target="header1.xml"/>' +
  '<Relationship Id="rId4" Type="' + R + '/footer" Target="footer1.xml"/>' +
  '<Relationship Id="rId5" Type="' + R + '/image" Target="media/image1.png"/>' +
  '<Relationship Id="rId6" Type="' + R + '/comments" Target="comments.xml"/>' +
  '<Relationship Id="rId9" Type="' + R + '/footnotes" Target="footnotes.xml"/>' +
  '<Relationship Id="rId7" Type="' + R + '/hyperlink" Target="https://example.com/docs" TargetMode="External"/>' +
  '<Relationship Id="rId8" Type="' + R + '/fontTable" Target="fontTable.xml"/>' +
  '</Relationships>';
const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:styles xmlns:w="' + W + '">' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/>' +
  '<w:rPr><w:b/><w:sz w:val="52"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:qFormat/>' +
  '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>' +
  '</w:styles>';
const NUMBERING = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:numbering xmlns:w="' + W + '">' +
  '<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>' +
  '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>' +
  '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:hdr xmlns:w="' + W + '"><w:p><w:r><w:t>Fidelity Header</w:t></w:r></w:p></w:hdr>';
const FOOTER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:ftr xmlns:w="' + W + '"><w:p><w:r><w:t>Fidelity Footer</w:t></w:r></w:p></w:ftr>';
const COMMENTS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:comments xmlns:w="' + W + '"><w:comment w:id="0" w:author="Penguji" w:date="2026-01-01T00:00:00Z">' +
  '<w:p><w:r><w:t>Catatan penguji</w:t></w:r></w:p></w:comment></w:comments>';
const FOOTNOTES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:footnotes xmlns:w="' + W + '">' +
  '<w:footnote w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:id="1"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:id="2"><w:p><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>' +
  '<w:footnoteReference w:id="2"/></w:r><w:r><w:t>Catatan kaki penguji.</w:t></w:r></w:p></w:footnote>' +
  '</w:footnotes>';
const FONTTABLE = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:fonts xmlns:w="' + W + '"><w:font w:name="Calibri"><w:family w:val="swiss"/></w:font></w:fonts>';
const DRAWING = '<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  '<wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Picture 1"/>' +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:nvPicPr><pic:cNvPr id="0" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId5" xmlns:r="' + R + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="914400" cy="914400"/></a:xfrm>' +
  '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>' +
  '</a:graphicData></a:graphic></wp:inline></w:drawing>';
const RICH_DOC = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:document xmlns:w="' + W + '" xmlns:r="' + R + '" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>' +
  '<w:p><w:pPr><!-- komentar pPr --><w:pStyle w:val="Title"/></w:pPr>' +
  '<w:r w:rsidRPr="00112233"><w:rPr><w:b/></w:rPr><w:t>Fidelity Rich Fixture</w:t></w:r></w:p>' +
  '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>' +
  '<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' +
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
  '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><!-- komentar isi -->' +
  '<w:bookmarkStart w:id="1" w:name="_Toc1"/><w:r><w:t>Pendahuluan</w:t></w:r>' +
  '<w:bookmarkEnd w:id="1"/></w:p>' +
  '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
  '<w:r><w:t>Langkah satu</w:t></w:r></w:p>' +
  '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
  '<w:r><w:t>Langkah dua</w:t></w:r></w:p>' +
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
  '<w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid>' +
  '<w:tr w:rsidR="00112233" w:rsidTr="00445566"><w:trPr><w:cnfStyle w:val="100000000000" w:firstRow="1"/>' +
  '<w:trHeight w:val="360" w:hRule="atLeast"/></w:trPr>' +
  '<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Sel A1</w:t></w:r></w:p></w:tc>' +
  '<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Sel B1</w:t></w:r></w:p></w:tc></w:tr>' +
  '<w:tr><w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Sel A2</w:t></w:r></w:p></w:tc>' +
  '<w:tc><w:tcPr><w:tcW w:w="4680" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Sel B2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
  '<w:p><w:hyperlink r:id="rId7"><w:r><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>' +
  '<w:t>tautan contoh</w:t></w:r></w:hyperlink>' +
  '<w:r><w:t xml:space="preserve"> dan </w:t></w:r>' +
  '<w:r><w:t>teks sebelum tab</w:t><w:tab/><w:t>sesudah tab</w:t><w:br w:type="page"/>' +
  '<w:t>setelah page break</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Sebelum kontrol </w:t></w:r><w:sdt><w:sdtPr><w:alias w:val="pilihan"/>' +
  '<w:tag w:val="pilihan"/><w:id w:val="123456789"/></w:sdtPr><w:sdtContent>' +
  '<w:ins w:id="10" w:author="Penguji" w:date="2026-02-01T00:00:00Z"><w:r><w:t>isi kontrol terpilih</w:t></w:r></w:ins>' +
  '</w:sdtContent></w:sdt><w:r><w:t> sesudah kontrol.</w:t></w:r></w:p>' +
  '<w:sdt><w:sdtPr><w:alias w:val="blok"/><w:tag w:val="blok"/><w:id w:val="987654321"/></w:sdtPr>' +
  '<w:sdtContent><w:p><w:r><w:t>Paragraf dalam kontrol blok.</w:t></w:r></w:p></w:sdtContent></w:sdt>' +
  '<w:p><w:r><w:t>Isi dengan catatan</w:t></w:r>' +
  '<w:r><w:footnoteReference w:id="2"/></w:r></w:p>' +
  '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Kalimat berkomentar</w:t></w:r>' +
  '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/>' +
  '<w:t xml:space="preserve"> </w:t></w:r>' +
  '<w:del w:id="11" w:author="Penguji" w:date="2026-02-01T00:00:00Z">' +
  '<w:r><w:delText>teks terhapus</w:delText></w:r></w:del></w:p>' +
  '<w:p><w:r><w:t>Gambar di bawah:</w:t></w:r></w:p>' +
  '<w:p><w:r>' + DRAWING + '</w:r></w:p>' +
  '<w:sectPr><w:headerReference w:type="default" r:id="rId3"/>' +
  '<w:footerReference w:type="default" r:id="rId4"/>' +
  '<w:pgSz w:w="11906" w:h="16838"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>' +
  '<w:cols w:space="720"/></w:sectPr>' +
  '</w:body></w:document>';

async function buildRichFixture() {
  const entries = new Map([
    ['[Content_Types].xml', enc.encode(CT)],
    ['_rels/.rels', enc.encode(RELS)],
    ['word/document.xml', enc.encode(RICH_DOC)],
    ['word/_rels/document.xml.rels', enc.encode(DOC_RELS)],
    ['word/styles.xml', enc.encode(STYLES)],
    ['word/numbering.xml', enc.encode(NUMBERING)],
    ['word/header1.xml', enc.encode(HEADER)],
    ['word/footer1.xml', enc.encode(FOOTER)],
    ['word/footnotes.xml', enc.encode(FOOTNOTES)],
    ['word/comments.xml', enc.encode(COMMENTS)],
    ['word/fontTable.xml', enc.encode(FONTTABLE)],
    ['word/media/image1.png', new Uint8Array(PNG_1X1)],
  ]);
  return DK.zip.writeZip(entries);
}

{
  const origBytes = await buildRichFixture();
  const before = await entriesOf(origBytes);
  const doc = await DK.docx.parseDocx(origBytes);
  const text0 = DK.ops.docText(doc);
  const outBytes = await DK.docx.serializeDocx(doc);
  const after = await entriesOf(outBytes);
  const xml0 = docXml(before), xml1 = docXml(after);

  checkUntouchedParts('rich', before, after);
  check('rich: media bytes identical',
    Buffer.from(before.get('word/media/image1.png')).equals(Buffer.from(after.get('word/media/image1.png'))));
  check('rich: header/footer entries byte-identical',
    Buffer.from(before.get('word/header1.xml')).equals(Buffer.from(after.get('word/header1.xml'))) &&
    Buffer.from(before.get('word/footer1.xml')).equals(Buffer.from(after.get('word/footer1.xml'))));
  for (const [tag, want] of [['w:hyperlink', 2], ['w:sdt', 3], ['w:ins', 1], ['w:del', 1],
    ['w:commentRangeStart', 1], ['w:commentRangeEnd', 1], ['w:commentReference', 1],
    ['w:footnoteReference', 1], ['w:bookmarkStart', 1], ['w:bookmarkEnd', 1],
    ['w:fldChar', 6], ['w:instrText', 2],
    ['w:trPr', 1], ['w:drawing', 1], ['w:tbl', 1], ['w:tr', 2], ['w:tc', 4], ['w:numPr', 2],
    ['w:headerReference', 1], ['w:footerReference', 1]]) {
    check(`rich: ${tag} count ${want}`, countTag(xml1, tag) === want,
      `${countTag(xml0, tag)} -> ${countTag(xml1, tag)}`);
  }
  check('rich: page-break br type kept', xml1.includes('<w:br w:type="page"/>'));
  check('rich: hyperlink target kept', xml1.includes('r:id="rId7"'));
  check('rich: sdt aliases kept', xml1.includes('w:val="pilihan"') && xml1.includes('w:val="blok"'));
  check('rich: trHeight kept', xml1.includes('w:trHeight w:val="360"'));
  check('rich: tr attrs kept', xml1.includes('w:rsidTr="00445566"'));
  check('rich: XML comment in pPr kept', xml1.includes('<!-- komentar pPr -->'));
  check('rich: XML comment in paragraph kept', xml1.includes('<!-- komentar isi -->'));
  check('rich: w14:paraId kept', countSub(xml1, 'w14:paraId') === countSub(xml0, 'w14:paraId'));
  for (const t of ['isi kontrol terpilih', 'Paragraf dalam kontrol blok', 'tautan contoh',
    'Sel A1', 'Sel B2', 'Kalimat berkomentar', 'teks terhapus', 'Langkah satu',
    'teks sebelum tab', 'sesudah tab', 'setelah page break']) {
    check(`rich: model text has "${t}"`, text0.includes(t));
  }
  const doc2 = await DK.docx.parseDocx(outBytes);
  check('rich: round-trip text identical', DK.ops.docText(doc2) === text0);
  check('rich: list labels work', DK.ops.listLabels(doc)['Langkah satu'] !== undefined ||
    Object.values(DK.ops.listLabels(doc)).includes('1.'));
  check('rich: title style parsed',
    doc.blocks.some((b) => b.type === 'paragraph' && b.style === 'Title'));
  // Ticket #13: the picture is model content, not raw XML pass-through.
  const richImgs = [];
  DK.ops.allParagraphs(doc).forEach((e) => {
    (e.block.runs || []).forEach((r) => { if (r.image) richImgs.push(r); });
  });
  check('rich: image is modeled (not raw XML)', richImgs.length === 1, `${richImgs.length} image run(s)`);
  check('rich: image model fields',
    richImgs.length === 1 && richImgs[0].image.relId === 'rId5' &&
    richImgs[0].image.target === 'media/image1.png' &&
    richImgs[0].image.width === 914400 && richImgs[0].image.height === 914400 &&
    richImgs[0].image.contentType === 'image/png',
    richImgs[0] ? `${richImgs[0].image.relId} ${richImgs[0].image.target} ${richImgs[0].image.width}x${richImgs[0].image.height}` : 'no image');
  check('rich: image run holds no raw drawing XML',
    richImgs.length === 1 && !(richImgs[0].unknownRaw || []).some((u) => u.includes('w:drawing')));
  const richImgs2 = [];
  DK.ops.allParagraphs(doc2).forEach((e) => {
    (e.block.runs || []).forEach((r) => { if (r.image) richImgs2.push(r); });
  });
  check('rich: image still modeled after round-trip',
    richImgs2.length === 1 && richImgs2[0].image.relId === 'rId5' &&
    richImgs2[0].image.target === 'media/image1.png',
    `${richImgs2.length} image run(s)`);
  // Ticket #14: headers/footers, footnotes, TOC and comments are model
  // content, not raw XML pass-through.
  check('rich: header is modeled',
    DK.ops.headerFooterText(doc, 'header') === 'Fidelity Header');
  check('rich: footer is modeled',
    DK.ops.headerFooterText(doc, 'footer').includes('Fidelity Footer'));
  check('rich: footnote is modeled',
    DK.ops.footnoteText(doc, 2) === 'Catatan kaki penguji.');
  check('rich: comment is modeled',
    DK.ops.commentText(doc, 0) === 'Catatan penguji');
  check('rich: TOC is detected (field, 1 entry)',
    !!doc.toc && doc.toc.field === true && DK.ops.tocEntries(doc).length === 1 &&
    DK.ops.tocEntries(doc)[0].text === 'Pendahuluan',
    JSON.stringify(doc.toc));
  check('rich: TOC field instruction kept', xml1.includes(' TOC \\o "1-3"'));
  check('rich: footnotes part byte-identical',
    Buffer.from(before.get('word/footnotes.xml')).equals(Buffer.from(after.get('word/footnotes.xml'))));

  // Edit round-trip: one small edit, everything else untouched.
  const dEdit = await DK.docx.parseDocx(origBytes);
  const n = DK.ops.replaceInDoc(dEdit, 'Langkah', 'Tahap', { all: true });
  check('rich: edit applied', n === 2, `replaced=${n}`);
  const editBytes = await DK.docx.serializeDocx(dEdit);
  const editEntries = await entriesOf(editBytes);
  checkUntouchedParts('rich+edit', before, editEntries);
  const editXml = docXml(editEntries);
  for (const [tag, want] of [['w:hyperlink', 2], ['w:sdt', 3], ['w:drawing', 1],
    ['w:trPr', 1], ['w:commentRangeStart', 1], ['w:footnoteReference', 1]]) {
    check(`rich+edit: ${tag} still ${want}`, countTag(editXml, tag) === want,
      `${countTag(editXml, tag)}`);
  }
  const editText = DK.ops.docText(await DK.docx.parseDocx(editBytes));
  check('rich+edit: edited text present', editText.includes('Tahap satu') && editText.includes('Tahap dua'));
  check('rich+edit: sdt text still present', editText.includes('isi kontrol terpilih'));

  // Ticket #14: editing a header rewrites only its part; adding a footnote
  // adds a marker + entry without touching the other parts.
  const dParts = await DK.docx.parseDocx(origBytes);
  const n2 = DK.ops.replaceInParagraph(dParts.headers[0].blocks[0], 'Fidelity Header', 'Fidelity Kop');
  check('rich+parts-edit: header edit applied', n2 === 1, `replaced=${n2}`);
  const fnTarget = DK.ops.allParagraphs(dParts)
    .find((e) => DK.ops.paragraphText(e.block).includes('Langkah satu'));
  const fnAdded = DK.ops.addFootnote(dParts, fnTarget.block.id, 'Catatan baru.');
  check('rich+parts-edit: footnote added', fnAdded.id === 3, `id=${fnAdded.id}`);
  const partsBytes = await DK.docx.serializeDocx(dParts);
  const partsEntries = await entriesOf(partsBytes);
  const partsXml = docXml(partsEntries);
  check('rich+parts-edit: header part carries the new text',
    dec.decode(partsEntries.get('word/header1.xml')).includes('Fidelity Kop'));
  check('rich+parts-edit: footer part byte-identical',
    Buffer.from(before.get('word/footer1.xml')).equals(Buffer.from(partsEntries.get('word/footer1.xml'))));
  check('rich+parts-edit: comments part byte-identical',
    Buffer.from(before.get('word/comments.xml')).equals(Buffer.from(partsEntries.get('word/comments.xml'))));
  check('rich+parts-edit: footnotes part carries the new footnote',
    dec.decode(partsEntries.get('word/footnotes.xml')).includes('Catatan baru.'));
  check('rich+parts-edit: footnote marker in document.xml',
    countTag(partsXml, 'w:footnoteReference') === 2);
  check('rich+parts-edit: headerReference still present',
    countTag(partsXml, 'w:headerReference') === 1);
  const dParts2 = await DK.docx.parseDocx(partsBytes);
  check('rich+parts-edit: re-parse models the edited header + new footnote',
    DK.ops.headerFooterText(dParts2, 'header') === 'Fidelity Kop' &&
    DK.ops.footnoteText(dParts2, 3) === 'Catatan baru.');

  fs.writeFileSync('/tmp/dock-fidelity-rich.docx', Buffer.from(outBytes));
  const py = pyValidate('/tmp/dock-fidelity-rich.docx', `
import zipfile, sys, xml.dom.minidom
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
for part in z.namelist():
    if part.endswith('.xml') or part.endswith('.rels'):
        xml.dom.minidom.parseString(z.read(part))
print('zip ok, %d entries' % len(z.namelist()))
`);
  check('rich: output validates as zip+xml (python)', py.startsWith('zip ok'), py);
}

const failed = results.filter((r) => !r.ok);
console.log(`=== FIDELITY: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
