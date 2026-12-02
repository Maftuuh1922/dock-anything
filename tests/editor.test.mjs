/*
 * Editor test: the DockAnything widget in Node, behind a minimal DOM shim.
 *
 * There is no browser (and no jsdom) in this environment, so the widget runs
 * against a small hand-rolled DOM that implements only what mount/render/
 * flush touch: elements, text nodes, classList, dataset, style, events, and
 * a tiny querySelector. The shim is test scaffolding — every assertion is on
 * the real editor code (makeRunEl, readParagraphEl, flush, insertImageFile)
 * and the real engine model.
 *
 * What this covers (the fidelity gate's follow-up): a picture rendered in
 * the editor must survive typing + a DOM→model flush with its run identity
 * intact (same run object, drawingRaw included), and Insert > Pictures must
 * add a picture through the same op the CLI and MCP use.
 *
 * Run: node tests/editor.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};
const require = createRequire(import.meta.url);
const BLOCKS = require('../server/blocks.js');

// --- minimal DOM shim -------------------------------------------------------

class TextNode {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = String(value);
    this.parentNode = null;
  }
  get textContent() { return this.nodeValue; }
  set textContent(v) { this.nodeValue = String(v); }
}

class ClassList {
  constructor(el) { this.el = el; this.set = new Set(); }
  add(...c) { c.forEach((x) => this.set.add(x)); }
  remove(...c) { c.forEach((x) => this.set.delete(x)); }
  toggle(c, force) {
    if (force === undefined) force = !this.set.has(c);
    if (force) this.set.add(c); else this.set.delete(c);
    return force;
  }
  contains(c) { return this.set.has(c); }
}

function parsePart(part) {
  // tag? .class* [attr] [attr="value"] — enough for the editor's selectors.
  const out = { tag: null, classes: [], attrs: [] };
  const tag = /^[a-zA-Z][a-zA-Z0-9]*/.exec(part);
  if (tag) out.tag = tag[0].toUpperCase();
  for (const m of part.matchAll(/\.([a-zA-Z0-9_-]+)/g)) out.classes.push(m[1]);
  for (const m of part.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
    out.attrs.push({ name: m[1], value: m[2] === undefined ? null : m[2] });
  }
  return out;
}

function matchesPart(el, part) {
  if (el.nodeType !== 1) return false;
  if (part.tag && el.tagName !== part.tag) return false;
  for (const c of part.classes) if (!el.classList.contains(c)) return false;
  for (const a of part.attrs) {
    if (a.name.startsWith('data-')) {
      const key = a.name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      const v = el.dataset[key];
      if (v === undefined) return false;
      if (a.value !== null && String(v) !== a.value) return false;
    } else {
      const v = el.getAttribute(a.name);
      if (v === null && el[a.name] === undefined) return false;
      if (a.value !== null && String(v !== null ? v : el[a.name]) !== a.value) return false;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  const parts = selector.trim().split(/\s+/).map(parsePart);
  // The last part must match the element itself; earlier parts match ancestors.
  if (!matchesPart(el, parts[parts.length - 1])) return false;
  let cur = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i--) {
    let found = false;
    while (cur) {
      if (matchesPart(cur, parts[i])) { found = true; cur = cur.parentNode; break; }
      cur = cur.parentNode;
    }
    if (!found) return false;
  }
  return true;
}

class El {
  constructor(tag) {
    this.nodeType = 1;
    this.tagName = String(tag).toUpperCase();
    this.childNodes = [];
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.classList = new ClassList(this);
    this._listeners = {};
    this._html = '';
    this._text = null; // set via textContent setter
  }
  get className() { return [...this.classList.set].join(' '); }
  set className(v) {
    this.classList.set = new Set(String(v || '').split(/\s+/).filter(Boolean));
  }
  get textContent() {
    if (this._text !== null && !this.childNodes.length) return this._text;
    return this.childNodes.map((n) => n.textContent || '').join('');
  }
  set textContent(v) {
    this.childNodes = [];
    this.children = [];
    this._text = String(v == null ? '' : v);
    if (this._text) {
      const t = new TextNode(this._text);
      t.parentNode = this;
      this.childNodes.push(t);
    }
  }
  get innerHTML() { return this._html; }
  set innerHTML(v) {
    this._html = String(v);
    this.childNodes = [];
    this.children = [];
    this._text = null;
    parseHtmlInto(this, this._html);
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    if (node.nodeType === 1) this.children.push(node);
    this._text = null;
    return node;
  }
  append(...nodes) { nodes.forEach((n) => this.appendChild(n)); return this; }
  insertBefore(node, ref) {
    if (node.parentNode) node.parentNode.removeChild(node);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    node.parentNode = this;
    if (i === -1) this.childNodes.push(node);
    else this.childNodes.splice(i, 0, node);
    this.children = this.childNodes.filter((n) => n.nodeType === 1);
    this._text = null;
    return node;
  }
  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i !== -1) this.childNodes.splice(i, 1);
    this.children = this.childNodes.filter((n) => n.nodeType === 1);
    node.parentNode = null;
    return node;
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  addEventListener(type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  }
  removeEventListener(type, fn) {
    const l = this._listeners[type] || [];
    const i = l.indexOf(fn);
    if (i !== -1) l.splice(i, 1);
  }
  dispatchEvent(ev) {
    ev.target = this;
    (this._listeners[ev.type] || []).slice().forEach((fn) => fn(ev));
    return true;
  }
  contains(node) {
    let cur = node;
    while (cur) { if (cur === this) return true; cur = cur.parentNode; }
    return false;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.nodeType === 1) {
          if (matchesSelector(c, selector)) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }; }
  click() { /* no-op */ }
  focus() { /* no-op */ }
  select() { /* no-op */ }
}

class CustomEventShim {
  constructor(type, opts) {
    this.type = type;
    this.bubbles = !!(opts && opts.bubbles);
    this.detail = (opts && opts.detail) || {};
    this.target = null;
  }
}

// Minimal HTML parser for the editor's innerHTML templates (the find
// dialog, the title-bar search box): tags with class/data-*/type attributes,
// text, and void <input>. Without it, dialog.querySelector('.find-in')
// finds nothing and openFind() cannot run in this harness.
function parseHtmlInto(parent, html) {
  const VOID = { input: true, br: true, img: true, hr: true };
  const stack = [parent];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  let match;
  while ((match = tagRe.exec(html))) {
    if (match[5] !== undefined) {
      if (match[5].trim()) stack[stack.length - 1].appendChild(new TextNode(match[5]));
      continue;
    }
    if (match[1] === '/') { if (stack.length > 1) stack.pop(); continue; }
    const el = new El(match[2].toLowerCase());
    for (const attrMatch of (match[3] || '').matchAll(/([a-zA-Z-]+)="([^"]*)"/g)) {
      if (attrMatch[1] === 'class') el.className = attrMatch[2];
      else el.setAttribute(attrMatch[1], attrMatch[2]);
    }
    stack[stack.length - 1].appendChild(el);
    if (!VOID[el.tagName.toLowerCase()] && match[4] !== '/') stack.push(el);
  }
}

const head = new El('head');
const body = new El('body');
const docListeners = {};
const documentShim = {
  readyState: 'complete',
  head,
  body,
  createElement: (tag) => new El(tag),
  createTextNode: (v) => new TextNode(v),
  createRange: () => ({
    selectNodeContents() {}, setEnd() {}, setStart() {}, toString() { return ''; },
  }),
  createTreeWalker: () => ({ nextNode() { return null; } }),
  querySelectorAll: () => [],
  querySelector: () => null,
  addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); },
  getElementById: () => null,
};

// --- load the engine + editor into this process ------------------------------
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;
globalThis.window = globalThis;
globalThis.document = documentShim;
globalThis.CustomEvent = CustomEventShim;
globalThis.NodeFilter = { SHOW_TEXT: 4 };
globalThis.getSelection = () => ({
  anchorNode: null, rangeCount: 0,
  removeAllRanges() {}, addRange() {}, toString() { return ''; },
});
globalThis.fetch = async () => { throw new Error('fetch must not be called in this test'); };
globalThis.getComputedStyle = (el) => ({
  paddingLeft: (el && el._padL) || '24px',
  paddingRight: (el && el._padR) || '24px',
  display: 'block',
  overflowX: 'auto',
  overflowY: 'auto',
});

const editorSrc = fs.readFileSync(path.join(ROOT, 'editor', 'dock-anything.js'), 'utf8');
new Function(editorSrc)();
const Editor = globalThis.DockAnythingEditor;

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64');

function imageRuns(doc) {
  const out = [];
  DK.ops.allParagraphs(doc).forEach((e) => {
    (e.block.runs || []).forEach((r) => { if (r.image) out.push(r); });
  });
  return out;
}

const container = new El('div');
container.dataset = {};
const events = [];
container.addEventListener('dock:download', (e) => events.push('download'));
container.addEventListener('dock:change', (e) => events.push('change:' + (e.detail.reason || '')));
container.addEventListener('dock:error', (e) => events.push('error:' + e.detail.phase));

async function waitFor(pred, ms) {
  const deadline = Date.now() + (ms || 2000);
  while (!pred()) {
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 5));
  }
  return true;
}

const api = Editor.mount(container, { locale: 'en', fileName: 'test.docx' });
check('editor mounts', container.getAttribute('data-dock-state') === 'ready',
  container.getAttribute('data-dock-state'));

// --- render: a document with an image shows an <img> -------------------------
const doc = BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Teks sebelum gambar.' },
  { type: 'paragraph', text: 'Teks sesudah gambar.' },
] });
const imgPara = DK.ops.insertImage(doc, doc.blocks[0].id, {
  bytes: new Uint8Array(PNG_1X1), name: 'logo.png', alt: 'Logo',
});
const imageRunBefore = imgPara.runs[0];
api.loadDoc(doc);
const imgs = container.querySelectorAll('.dock-p img.dock-img');
check('editor renders the picture as <img>', imgs.length === 1, `${imgs.length} img(s)`);
check('editor img carries the relationship id',
  imgs.length === 1 && imgs[0].dataset.relId === imageRunBefore.image.relId,
  imgs[0] ? imgs[0].dataset.relId : 'no img');
check('editor img src is a data URL with the image bytes',
  imgs.length === 1 && (imgs[0].src || '').startsWith('data:image/png;base64,iVBORw0KGgo'));
check('editor img has native pixel size',
  imgs.length === 1 && imgs[0].width === 1 && imgs[0].height === 1,
  imgs[0] ? `${imgs[0].width}x${imgs[0].height}` : 'no img');

// --- flush: typing in another paragraph keeps the picture, by identity ------
const paras = container.querySelectorAll('.dock-p');
check('editor renders the text paragraphs', paras.length === 3, `${paras.length} .dock-p`);
paras[0].appendChild(documentShim.createTextNode(' DIKETIK'));
api.download(); // download() flushes the DOM back into the model first
await waitFor(() => events.includes('download')); // serialize + dispatch are async
const after = api.document;
const firstText = DK.ops.paragraphText(DK.ops.allParagraphs(after)[0].block);
check('flush: typed text reached the model', firstText.includes('DIKETIK'), firstText);
const imgsAfter = imageRuns(after);
check('flush: picture survives typing in another paragraph', imgsAfter.length === 1);
check('flush: picture run kept by identity (same object, fields intact)',
  imgsAfter.length === 1 && imgsAfter[0] === imageRunBefore &&
  imgsAfter[0].image.relId === 'rId1' && imgsAfter[0].image.target === 'media/image1.png',
  imgsAfter[0] === imageRunBefore ? 'same object' : 'different object');
check('download event fired after flush', events.includes('download'), events.join(','));

// --- flush: typing inside the picture paragraph keeps the picture -----------
const imgParaEl = container.querySelectorAll('.dock-p')[1];
imgParaEl.appendChild(documentShim.createTextNode(' keterangan'));
api.download();
await waitFor(() => events.filter((e) => e === 'download').length >= 2);
const after2 = api.document;
const imgPara2 = DK.ops.allParagraphs(after2)[1].block;
check('flush: text typed next to the picture lands in its paragraph',
  DK.ops.paragraphText(imgPara2).includes('keterangan'),
  DK.ops.paragraphText(imgPara2));
check('flush: picture survives typing in its own paragraph',
  imageRuns(after2).length === 1 && imageRuns(after2)[0] === imageRunBefore);

// --- insert: Insert > Pictures through the widget API ------------------------
await api.insertImage({
  name: 'foto.png',
  arrayBuffer: async () => new Uint8Array(PNG_1X1).buffer,
});
await new Promise((r) => setTimeout(r, 10));
const imgs2 = container.querySelectorAll('.dock-p img.dock-img');
check('insertImage adds a second picture', imgs2.length === 2, `${imgs2.length} img(s)`);
check('insertImage dispatches dock:change',
  events.some((e) => e === 'change:insert-image'), events.join(','));
const savedBytes = await DK.docx.serializeDocx(api.document);
const savedEntries = await DK.zip.readZip(savedBytes);
const savedXml = new TextDecoder().decode(savedEntries.get('word/document.xml').data);
check('inserted pictures serialize to two drawings',
  (savedXml.match(/<w:drawing[\s>]/g) || []).length === 2);
check('inserted pictures keep their media parts',
  savedEntries.has('word/media/image1.png') && savedEntries.has('word/media/image2.png'));

// --- insert: an unsupported file reports dock:error, adds nothing ------------
const beforeErr = imageRuns(api.document).length;
await api.insertImage({
  name: 'notes.txt',
  arrayBuffer: async () => new TextEncoder().encode('bukan gambar').buffer,
});
await new Promise((r) => setTimeout(r, 10));
check('unsupported file fires dock:error',
  events.some((e) => e.startsWith('error:insert-image')), events.join(','));
check('unsupported file adds no picture', imageRuns(api.document).length === beforeErr);

// --- render: headers/footers, footnotes, comments, TOC ----------------------
const docParts = BLOCKS.build({
  title: 'Dokumen Bagian',
  blocks: [
    { type: 'header', text: 'Kop Surat PT Contoh' },
    { type: 'toc' },
    { type: 'heading', level: 1, text: 'Pendahuluan' },
    { type: 'paragraph', text: 'Kalimat penting.', footnote: 'Sumber: arsip 2024.' },
    { type: 'paragraph', text: 'Kalimat berkomentar.', comment: { author: 'Rani', text: 'Perjelas ini.' } },
    { type: 'heading', level: 1, text: 'Penutup' },
    { type: 'footer', text: 'Dokumen Rahasia', pageNumber: true },
  ],
});
const headerRunBefore = docParts.headers[0].blocks[0].runs[0];
const headerBlockId = docParts.headers[0].blocks[0].id;
const footnoteRunBefore = docParts.footnotes.find((f) => f.id === 2).blocks[0].runs[1];
api.loadDoc(docParts);
const headerParas = container.querySelectorAll('.dock-header .dock-p');
check('editor renders the header zone with its paragraph',
  headerParas.length === 1 && headerParas[0].textContent.includes('Kop Surat PT Contoh'),
  `${headerParas.length} header .dock-p`);
const footerParas = container.querySelectorAll('.dock-footer .dock-p');
check('editor renders the footer zone (text paragraph + page-number paragraph)',
  footerParas.length === 2 && footerParas[0].textContent.includes('Dokumen Rahasia'),
  `${footerParas.length} footer .dock-p`);
check('editor footer shows the cached page number',
  footerParas.length === 2 && footerParas[1].textContent.includes('Page 1'),
  footerParas[1] ? footerParas[1].textContent : 'no second footer paragraph');
const fnMarks = container.querySelectorAll('.dock-fnmark');
check('editor renders footnote markers as superscript numbers (body + footnote area)',
  fnMarks.length === 2 && fnMarks.every((m) => m.textContent === '1'),
  `${fnMarks.length} marker(s)`);
const cmtMarks = container.querySelectorAll('.dock-cmark');
check('editor renders the comment marker with its number',
  cmtMarks.length === 1 && cmtMarks[0].textContent === '[1]',
  `${cmtMarks.length} marker(s)`);
const tocParas = container.querySelectorAll('.dock-p[data-style="TOC1"]');
check('editor renders TOC entries with the TOC style',
  tocParas.length === 2, `${tocParas.length} TOC .dock-p`);
const noteSections = container.querySelectorAll('.dock-notes');
check('editor renders footnote + comment sections',
  noteSections.length === 2, `${noteSections.length} .dock-notes`);
check('editor footnote section shows the footnote text',
  container.querySelectorAll('.dock-notes .dock-p')[0].textContent.includes('Sumber: arsip 2024.'));

// --- flush: typing in the header writes back to the header model ----------
const downloadsBefore = events.filter((e) => e === 'download').length;
headerParas[0].appendChild(documentShim.createTextNode(' (revisi)'));
api.download();
await waitFor(() => events.filter((e) => e === 'download').length > downloadsBefore);
check('flush: typed header text reached the header model',
  DK.ops.headerFooterText(api.document, 'header').includes('(revisi)'),
  DK.ops.headerFooterText(api.document, 'header'));
check('flush: header still has one paragraph with the same block id',
  api.document.headers[0].blocks.length === 1 &&
  api.document.headers[0].blocks[0].id === headerBlockId);

// --- flush: typing next to a footnote marker keeps the marker --------------
const bodyParas = [...container.querySelectorAll('.dock-p')]
  .filter((p) => p.parentNode && p.parentNode.classList.contains('dock-pagebody'));
const notedPara = bodyParas.find((p) => p.textContent.includes('Kalimat penting'));
check('editor body paragraph with the footnote found', !!notedPara);
if (notedPara) {
  notedPara.appendChild(documentShim.createTextNode(' DITAMBAH'));
  const d2 = events.filter((e) => e === 'download').length;
  api.download();
  await waitFor(() => events.filter((e) => e === 'download').length > d2);
  const afterNote = api.document;
  const fnRuns = [];
  DK.ops.allParagraphs(afterNote).forEach((e) => {
    (e.block.runs || []).forEach((r) => { if (r.footnoteId !== undefined) fnRuns.push(r); });
  });
  check('flush: footnote marker survives typing in its paragraph',
    fnRuns.length === 1 && fnRuns[0].footnoteId === 2,
    `${fnRuns.length} marker run(s)`);
  check('flush: typed text next to the marker lands in the paragraph',
    DK.ops.paragraphText(DK.ops.allParagraphs(afterNote)
      .find((e) => e.block.id === notedPara.dataset.blockId).block).includes('DITAMBAH'));
  const savedParts = await DK.docx.serializeDocx(afterNote);
  const savedEntries = await DK.zip.readZip(savedParts);
  const savedFootnotes = new TextDecoder().decode(savedEntries.get('word/footnotes.xml').data);
  check('flush: footnote part still carries the footnote after save',
    savedFootnotes.includes('Sumber: arsip 2024.'));
  check('flush: header part still carries the edited header after save',
    new TextDecoder().decode(savedEntries.get('word/header1.xml').data).includes('(revisi)'));
}

// --- updateToc: rename a heading in the DOM, update through the widget API --
const headingEl = [...container.querySelectorAll('.dock-p[data-style="Heading1"]')]
  .find((p) => p.textContent.includes('Pendahuluan'));
check('editor heading paragraph found for the rename', !!headingEl);
if (headingEl) {
  headingEl.textContent = 'Pembukaan';
  const tocRes = api.updateToc();
  check('updateToc: widget API rebuilds the TOC',
    tocRes.entries === 2 && DK.ops.tocEntries(api.document)[0].text === 'Pembukaan',
    JSON.stringify(tocRes));
  const tocAfter = container.querySelectorAll('.dock-p[data-style="TOC1"]');
  check('updateToc: renamed entry re-renders in the editor',
    tocAfter.length === 2 && tocAfter[0].textContent.includes('Pembukaan'),
    tocAfter[0] ? tocAfter[0].textContent : 'no TOC');
}

// --- responsive: fit-to-width ----------------------------------------------
// Seam: the public widget API (api.fitToWidth / api.setZoom) plus the zoom
// label and the pages transform — the same values a user sees. The canvas
// width and padding are driven through the shim (clientWidth + the
// getComputedStyle stub), mimicking a 390px viewport (364px canvas, 8px
// gutters) and a wide desktop canvas.
const canvasEl = container.querySelector('.dock-canvas');
const pagesEl = container.querySelector('.dock-pages');
const zoomLabel = container.querySelector('.dock-zoom .item');
const zoomRangeEl = container.querySelector('.dock-zoom input[type=range]');
check('fitToWidth: API exposes fitToWidth', typeof api.fitToWidth === 'function');
if (typeof api.fitToWidth === 'function') {
  canvasEl.clientWidth = 364;
  canvasEl.scrollWidth = 825;
  canvasEl._padL = '8px';
  canvasEl._padR = '8px';
  api.fitToWidth();
  check('fitToWidth: narrow canvas zooms out so the Letter page fits',
    zoomLabel.textContent === '43%', 'label=' + zoomLabel.textContent);
  check('fitToWidth: pages scaled to the fit zoom',
    pagesEl.style.transform === 'scale(0.43)', 'transform=' + pagesEl.style.transform);
  check('fitToWidth: canvas is centred on the fitted page',
    canvasEl.scrollLeft === 230.5, 'scrollLeft=' + canvasEl.scrollLeft);
  check('fitToWidth: zoom slider minimum reaches the fit zoom',
    zoomRangeEl.min === '25', 'min=' + zoomRangeEl.min);
  api.setZoom(1);
  check('fitToWidth: manual zoom sets 100%', zoomLabel.textContent === '100%',
    'label=' + zoomLabel.textContent);
  api.loadDoc(api.document);
  check('fitToWidth: manual zoom survives a rerender', zoomLabel.textContent === '100%',
    'label=' + zoomLabel.textContent);
  api.fitToWidth();
  check('fitToWidth: explicit fit resets to the fit zoom', zoomLabel.textContent === '43%',
    'label=' + zoomLabel.textContent);
  canvasEl.clientWidth = 1400;
  canvasEl._padL = '24px';
  canvasEl._padR = '24px';
  api.fitToWidth();
  check('fitToWidth: wide canvas stays at 100%', zoomLabel.textContent === '100%',
    'label=' + zoomLabel.textContent);
}

// --- responsive: zoom label is keyboard-operable ------------------------------
// The fit reset is a <span>, so it needs button semantics + an Enter/Space
// handler — otherwise the reset is mouse/touch-only.
canvasEl.clientWidth = 364;
canvasEl._padL = '8px';
canvasEl._padR = '8px';
api.setZoom(1);
zoomLabel.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} });
check('responsive: zoom label refits on Enter', zoomLabel.textContent === '43%',
  'label=' + zoomLabel.textContent);
check('responsive: zoom label exposes button semantics',
  zoomLabel.getAttribute('role') === 'button' && zoomLabel.getAttribute('tabindex') === '0',
  'role=' + zoomLabel.getAttribute('role') + ' tabindex=' + zoomLabel.getAttribute('tabindex'));

// --- responsive: chat toggle reachable on mobile ---------------------------
// Seam: the injected stylesheet (read back from the <style> the widget
// injected) plus the marker class on the toggle button. On master the
// ≤820px media query hides every .dock-tbtn — including the AI Chat toggle
// — so the chat panel is unreachable on a phone.
const injectedCss = head.children.map((c) => c.textContent || '').join('\n');
check('responsive: chat toggle has its marker class',
  !!container.querySelector('.dock-chatbtn'));
const chatPanelEl = container.querySelector('.dock-chat');
api.chat.open();
check('responsive: chat panel opens through the widget API',
  chatPanelEl.classList.contains('on'));
api.chat.close();
check('responsive: chat panel closes through the widget API',
  !chatPanelEl.classList.contains('on'));
check('responsive: chat toggle stays visible in the mobile media query',
  injectedCss.includes('.dock-tbtn.dock-chatbtn{display:inline-flex;min-width:var(--dk-touch);min-height:var(--dk-touch);justify-content:center;padding:4px}'),
  'chatbtn rule present: ' + injectedCss.includes('.dock-tbtn.dock-chatbtn{display:inline-flex'));

// --- responsive: ribbon scroll fade ----------------------------------------
// Seam: the .more class on the ribbon (toggled by the real tab-click and
// scroll wiring) plus the mask rule in the injected CSS. The Home panel is
// ~1161px wide, so on a 364px canvas the ribbon scrolls with no hint.
const ribbonEl = container.querySelector('.dock-ribbon');
const homeTab = container.querySelector('.dock-tab[data-tab="home"]');
function setRibbon(sw, cw, sl) {
  ribbonEl.scrollWidth = sw;
  ribbonEl.clientWidth = cw;
  ribbonEl.scrollLeft = sl;
  homeTab.dispatchEvent({ type: 'click' });
}
check('responsive: ribbon fade rule exists in the injected CSS',
  injectedCss.includes('.dock-ribbon.has-more{') &&
  injectedCss.includes('mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent 100%)'));
setRibbon(1161, 364, 0);
check('responsive: ribbon shows the fade while groups hide off-screen',
  ribbonEl.classList.contains('has-more'));
setRibbon(1161, 364, 797);
check('responsive: ribbon hides the fade once scrolled to the end',
  !ribbonEl.classList.contains('has-more'));
setRibbon(364, 364, 0);
check('responsive: ribbon hides the fade when everything fits',
  !ribbonEl.classList.contains('has-more'));

// --- responsive: 44px touch targets at ≤820px --------------------------------
// Seam: the injected CSS. Buttons and text controls get a 44px minimum in
// the mobile media query; the dense picker grids (colour swatches, table
// cells) get a smaller bump instead — 44px cells would make the 8×8 table
// picker wider than a 390px viewport.
check('responsive: buttons get a 44px minimum in the mobile media query',
  injectedCss.includes('.dock-btn{min-height:var(--dk-touch);min-width:var(--dk-touch)}'));
check('responsive: selects and tabs get 44px in the mobile media query',
  injectedCss.includes('.dock-select{height:var(--dk-touch)}') &&
  injectedCss.includes('.dock-tab{padding:7px 9px 8px;font-size:12px;white-space:nowrap;min-height:var(--dk-touch)}'));
check('responsive: titlebar and statusbar grow to fit 44px controls',
  injectedCss.includes('.dock-titlebar{gap:6px;padding:0 8px;height:48px}') &&
  injectedCss.includes('.dock-statusbar{gap:10px;font-size:11px;height:auto;min-height:var(--dk-touch)}'));
check('responsive: zoom slider shrinks so the 44px zoom buttons fit',
  injectedCss.includes('.dock-zoom input[type=range]{width:64px}'));

// --- responsive: find dialog and modal fit narrow screens ------------------
// Seam: the injected CSS. The dialog is 300px wide with 12px padding and
// its inputs are width:100% with padding — without border-box the inputs
// stick out 12px past the dialog (measured scrollW 338 vs clientW 326 at
// 390px). The modal card is content-sized, so a short word-count modal
// renders as a 127px sliver.
check('responsive: find dialog fits the canvas and its inputs fit the dialog',
  injectedCss.includes('.dock-dialog{position:absolute;z-index:70;right:18px;top:12px;width:300px;max-width:calc(100% - 24px);box-sizing:border-box;') &&
  injectedCss.includes('.dock-dialog input{width:100%;height:26px;box-sizing:border-box;'));
check('responsive: modal card has margins, a minimum width, and a scroll cap',
  injectedCss.includes('.dock-modal .card{background:#fff;border-radius:8px;padding:16px 18px;width:min(420px,calc(100% - 32px));min-width:min(280px,calc(100% - 32px));max-height:calc(100% - 32px);overflow:auto;box-sizing:border-box;'));

// The find dialog must not live inside the scrolling canvas: fit-to-width
// centres the canvas (scrollLeft > 0), which pushes an absolutely
// positioned canvas child off-screen to the left (measured x=-171 at
// 390px). It belongs to the editor shell, positioned below the ribbon.
const dialogEl = container.querySelector('.dock-dialog');
check('responsive: find dialog is a child of the editor, not the canvas',
  dialogEl.parentNode === container);
// A realistic ribbon height: the dialog top must be canvas offset + 12px,
// not a vacuous 12px from a zero offsetTop.
canvasEl.offsetTop = 200;
api.find();
check('responsive: find dialog positions below the ribbon when opened',
  dialogEl.classList.contains('on') && dialogEl.style.top === '212px',
  'top=' + dialogEl.style.top);

const failed = results.filter((r) => !r.ok);
console.log(`=== EDITOR: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
