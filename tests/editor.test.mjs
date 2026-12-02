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
    if (ev.target == null) ev.target = this;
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
  scrollIntoView() { /* no-op */ }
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
// Minimal window event registry: the editor listens for window resize, and
// the test drives it (Node's globalThis has no addEventListener).
const windowListeners = {};
globalThis.addEventListener = (type, fn) => { (windowListeners[type] = windowListeners[type] || []).push(fn); };
globalThis.removeEventListener = (type, fn) => {
  const arr = windowListeners[type] || [];
  const i = arr.indexOf(fn);
  if (i >= 0) arr.splice(i, 1);
};
globalThis.dispatchEvent = (ev) => {
  (windowListeners[ev.type] || []).slice().forEach((fn) => fn(ev));
  return true;
};
globalThis.CustomEvent = CustomEventShim;
globalThis.NodeFilter = { SHOW_TEXT: 4 };
globalThis.getSelection = () => ({
  anchorNode: null, rangeCount: 0,
  removeAllRanges() {}, addRange() {}, toString() { return ''; },
});
globalThis.fetch = async () => { throw new Error('fetch must not be called in this test'); };
// The stub mirrors the editor CSS: gutters are 24px/side on desktop and
// 8px/side at <=820px. An explicit _padL/_padR on the element wins; without
// one, a narrow element (the mobile canvas) gets the narrow gutters, so a
// fit computed from the stub matches a real narrow browser.
globalThis.getComputedStyle = (el) => ({
  paddingLeft: (el && el._padL) || ((el && el.clientWidth && el.clientWidth <= 820) ? '8px' : '24px'),
  paddingRight: (el && el._padR) || ((el && el.clientWidth && el.clientWidth <= 820) ? '8px' : '24px'),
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

// --- open: the file input accepts every importable type ----------------------
// .docx opens in the browser, like before; any other supported type goes
// through POST /api/v1/import (the server converts it) and opens the
// returned docx. The file input is driven directly with fake File objects
// and a stubbed fetch — no server, no real PDF bytes.
const openedEvents = [];
container.addEventListener('dock:open', (e) => openedEvents.push(e.detail));
// The document input is the file input whose accept list holds .docx —
// the picture input (Insert > Pictures) is a different one with image MIME types.
const fileInput = container.querySelectorAll('input').find((i) => (i.accept || '').includes('.docx'));
check('open: file input exists', !!fileInput);
check('open: file input accepts every importable type',
  !!fileInput && ['.docx', '.pdf', '.odt', '.rtf', '.doc', '.txt', '.md', '.csv', '.html']
    .every((ext) => fileInput.accept.includes(ext)),
  fileInput ? fileInput.accept : 'no input');

const realFetch = globalThis.fetch;
const fetchCalls = [];
const importedDocxBytes = await BLOCKS.toDocx({
  title: 'Laporan PDF',
  blocks: [
    { type: 'heading', level: 1, text: 'Ringkasan' },
    { type: 'paragraph', text: 'Isi impor dari PDF.' },
  ],
});
const fakePdfBytes = new TextEncoder().encode('%PDF-1.4 fake pdf for the editor test');

globalThis.fetch = async (url, opts) => {
  fetchCalls.push({ url, body: opts && opts.body });
  return {
    ok: true,
    status: 200,
    headers: {
      get: (n) => ({
        'x-dock-import-format': 'pdf',
        'x-dock-import-via': 'libreoffice',
        'x-dock-verify': 'PASS',
      })[(n || '').toLowerCase()] || null,
    },
    arrayBuffer: async () => new Uint8Array(importedDocxBytes).buffer,
  };
};
fileInput.files = [{ name: 'laporan.pdf', arrayBuffer: async () => new Uint8Array(fakePdfBytes).buffer }];
fileInput.dispatchEvent(new CustomEventShim('change'));
// The status hint narrates the import while it runs (locale en in this
// test): Importing… now, Imported once it opens, Import failed on error.
const statusItems = container.querySelectorAll('.dock-statusbar .item');
const stWords = statusItems && statusItems[1];
check('open: status hint says Importing… while the import runs',
  !!stWords && stWords.textContent === 'Importing…',
  stWords ? stWords.textContent : 'no statusbar');
await waitFor(() => openedEvents.length > 0);
check('open: status hint says Imported once the import opens',
  !!stWords && stWords.textContent === 'Imported',
  stWords ? stWords.textContent : 'no statusbar');
check('open: pdf goes through POST /api/v1/import with the file bytes',
  fetchCalls.length === 1 && fetchCalls[0].url.startsWith('/api/v1/import?filename=laporan.pdf') &&
  fetchCalls[0].body instanceof ArrayBuffer && fetchCalls[0].body.byteLength === fakePdfBytes.length,
  fetchCalls.map((c) => c.url).join(','));
check('open: imported pdf opens in the editor with its text',
  DK.ops.docText(api.document).includes('Ringkasan') &&
  DK.ops.docText(api.document).includes('Isi impor dari PDF'),
  DK.ops.docText(api.document).slice(0, 80));
check('open: dock:open reports the import (format + verify)',
  openedEvents.length > 0 && openedEvents[0].imported === true &&
  openedEvents[0].format === 'pdf' && openedEvents[0].verify === 'PASS',
  JSON.stringify(openedEvents[0] || {}));

// .docx still opens in the browser without any fetch.
const docxBytes = await BLOCKS.toDocx({
  title: 'Dokumen DOCX',
  blocks: [{ type: 'paragraph', text: 'Isi docx lokal.' }],
});
const callsBefore = fetchCalls.length;
fileInput.files = [{ name: 'lokal.docx', arrayBuffer: async () => new Uint8Array(docxBytes).buffer }];
fileInput.dispatchEvent(new CustomEventShim('change'));
await waitFor(() => openedEvents.length > 1);
check('open: docx still opens in the browser (no fetch)',
  fetchCalls.length === callsBefore && DK.ops.docText(api.document).includes('Isi docx lokal'),
  `fetch calls: ${fetchCalls.length}`);
check('open: docx dock:open has no import flag',
  openedEvents.length > 1 && openedEvents[1].imported === undefined &&
  openedEvents[1].name === 'lokal.docx',
  JSON.stringify(openedEvents[1] || {}));

// A failed import (server says 422) reports dock:error phase 'import' and
// leaves the current document untouched.
globalThis.fetch = async () => ({
  ok: false,
  status: 422,
  json: async () => ({ ok: false, error: 'import refused: the imported document does not verify PASS (no empty table cells: 1 kosong)' }),
});
const docBeforeError = api.document;
const errorsBefore = events.length;
fileInput.files = [{ name: 'rusak.pdf', arrayBuffer: async () => new Uint8Array(fakePdfBytes).buffer }];
fileInput.dispatchEvent(new CustomEventShim('change'));
await waitFor(() => events.length > errorsBefore);
check('open: failed import dispatches dock:error phase import',
  events.slice(errorsBefore).includes('error:import'), events.slice(errorsBefore).join(','));
check('open: failed import leaves the current document untouched',
  api.document === docBeforeError);
check('open: status hint says Import failed on a failed import',
  !!stWords && stWords.textContent === 'Import failed',
  stWords ? stWords.textContent : 'no statusbar');
globalThis.fetch = realFetch;
// --- Settings modal: gear opens it, test probes, save stores --------------
// The editor never sees the key: the server returns hasKey, never apiKey.
// fetch is stubbed to record every call and answer with canned settings.
// The stub is stateful and mirrors the real server: each provider
// remembers its own base URL / model / key, and a provider-only POST
// switches the brain (one click) and returns that provider's stored
// settings.
const settingsCalls = [];
const settingsState = {
  provider: 'hermes',
  stored: {
    openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', hasKey: false },
    hermes: { baseUrl: 'http://localhost:8642/v1', model: 'hermes-agent', hasKey: true },
    opencode: { baseUrl: 'http://127.0.0.1:8080/v1', model: 'opencode/hy4-flash-free', hasKey: false },
    custom: { baseUrl: '', model: '', hasKey: false },
    claude: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', hasKey: false },
  },
};
const settingsProviders = [
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', needsKey: true, jsonMode: true, api: 'openai', hint: 'OpenAI hint' },
  { id: 'hermes', name: 'Hermes (Nous)', baseUrl: 'http://localhost:8642/v1', model: 'hermes-agent', needsKey: true, jsonMode: false, api: 'openai', hint: 'Hermes hint' },
  { id: 'opencode', name: 'OpenCode (via Bridge)', baseUrl: 'http://127.0.0.1:8080/v1', model: 'opencode/hy4-flash-free', needsKey: false, jsonMode: false, api: 'openai', hint: 'OpenCode hint' },
  { id: 'custom', name: 'Custom (OpenAI-compatible)', baseUrl: '', model: '', needsKey: true, jsonMode: true, api: 'openai', hint: 'Custom hint' },
  { id: 'claude', name: 'Claude (Anthropic)', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', needsKey: true, jsonMode: false, api: 'anthropic', hint: 'Claude hint' },
];
function settingsView() {
  // With the env lock on, the server reports the env provider
  // (Hermes) no matter what the file says — the faithful simulation
  // of DOCK_AI_PROVIDER winning over a card click.
  const effectiveProvider = settingsEnvLock ? 'hermes' : settingsState.provider;
  const cur = settingsState.stored[effectiveProvider];
  return {
    ok: true, provider: effectiveProvider,
    baseUrl: cur.baseUrl, model: cur.model, hasKey: cur.hasKey,
    mode: cur.hasKey ? 'provider' : 'local',
    overriddenByEnv: { provider: settingsEnvLock, baseUrl: false, model: false, apiKey: false },
    providers: settingsProviders.map((p) => Object.assign({}, p, { hasKey: settingsState.stored[p.id].hasKey })),
  };
}
let settingsEnvLock = false;
// The probe can be forced to fail (and to report the server as
// unreachable) so the auto-connect failure paths are testable.
let settingsTestFail = null;
globalThis.fetch = async (url, opts) => {
  const method = (opts && opts.method) || 'GET';
  const body = opts && opts.body ? JSON.parse(opts.body) : null;
  settingsCalls.push({ url, method, body });
  const json = (obj) => ({ ok: true, status: 200, json: async () => obj });
  if (url === '/api/v1/settings/ai' && method === 'GET') return json(settingsView());
  if (url === '/api/v1/settings/ai/test' && method === 'POST') {
    if (settingsTestFail) {
      return json(Object.assign({
        ok: false, baseUrl: body.baseUrl, model: body.model, models: [],
        provider: body.provider, mode: 'provider',
      }, settingsTestFail));
    }
    return json({ ok: true, baseUrl: body.baseUrl, model: body.model, models: ['hermes-agent'], error: '', provider: body.provider, mode: 'provider' });
  }
  if (url === '/api/v1/settings/ai' && method === 'POST') {
    if (body.provider && settingsState.stored[body.provider]) settingsState.provider = body.provider;
    const cur = settingsState.stored[settingsState.provider];
    if (body.baseUrl !== undefined) cur.baseUrl = body.baseUrl;
    if (body.model !== undefined) cur.model = body.model;
    if (body.apiKey) cur.hasKey = true;
    return json(Object.assign({ saved: true }, settingsView()));
  }
  throw new Error('unexpected fetch: ' + method + ' ' + url);
};

const container2 = new El('div');
container2.dataset = {};
const api2 = Editor.mount(container2, { locale: 'en', fileName: 'settings.docx', settingsUrl: '/api/v1/settings/ai' });
// Shorthand for the card lookups below (the card grid re-renders on
// every switch, so lookups always re-query).
function settingsCardByName(name) {
  return container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes(name));
}
check('settings: editor mounts with a settingsUrl', container2.getAttribute('data-dock-state') === 'ready');
const gearBtns = container2.querySelectorAll('.dock-settings-btn');
check('settings: gear button in the title bar and the chat header', gearBtns.length === 2, `${gearBtns.length} gear button(s)`);
const settingsModal = container2.querySelector('.dock-settings');
check('settings: modal exists and starts closed', !!settingsModal && !settingsModal.classList.contains('on'));
gearBtns[0].dispatchEvent({ type: 'click' });
await waitFor(() => settingsModal.classList.contains('on'));
check('settings: gear opens the modal', settingsModal.classList.contains('on'));
const settingsInputs = container2.querySelectorAll('.dock-settings input');
await waitFor(() => container2.querySelectorAll('.dock-provider-card').length === 5);
check('settings: opening the modal loads settings from the server',
  settingsCalls.some((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET'));
const providerCards = container2.querySelectorAll('.dock-provider-card');
check('settings: provider cards render for all five providers, Claude included',
  providerCards.length === 5 && providerCards.some((c) => c.textContent.includes('Claude')));
const activeCard = providerCards.find((c) => c.classList.contains('active'));
check('settings: the saved provider (Hermes) is the active card',
  !!activeCard && activeCard.textContent.includes('Hermes'));
check('settings: cards show state (Hermes: active brain, OpenAI: needs a key, OpenCode: no key needed)',
  activeCard.textContent.includes('Active brain') &&
  providerCards.find((c) => c.textContent.includes('OpenAI')).textContent.includes('Needs a key') &&
  providerCards.find((c) => c.textContent.includes('OpenCode')).textContent.includes('No key needed'));
check('settings: base URL + model filled from the server',
  settingsInputs[0] && settingsInputs[0].value === 'http://localhost:8642/v1' &&
  settingsInputs[1] && settingsInputs[1].value === 'hermes-agent');
check('settings: key field starts empty (the key is never sent to the editor)',
  settingsInputs[2] && settingsInputs[2].value === '');
// One click on a card connects by itself: it probes FIRST, and only
// switches the brain when the probe passes.
const opencodeCard = providerCards.find((c) => c.textContent.includes('OpenCode'));
opencodeCard.dispatchEvent({ type: 'click' });
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.provider === 'opencode'));
check('settings: clicking a card probes the provider before switching',
  settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body && c.body.provider === 'opencode'));
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai' && c.method === 'POST' && c.body.provider === 'opencode'));
check('settings: after a passing probe, the card switches with a provider-only POST (one click, no key retyped)',
  settingsCalls.some((c) => c.url === '/api/v1/settings/ai' && c.method === 'POST' &&
    c.body && Object.keys(c.body).length === 1 && c.body.provider === 'opencode'));
await waitFor(() => settingsInputs[0].value === 'http://127.0.0.1:8080/v1');
check('settings: switching provider fills the stored base URL + model',
  settingsInputs[0].value === 'http://127.0.0.1:8080/v1' && settingsInputs[1].value === 'opencode/hy4-flash-free');
check('settings: auto-connect result says Connected + the brain name',
  container2.querySelector('.dock-settings .result').textContent.includes('Connected: OpenCode'));
check('settings: the previous brain card now shows its key is saved',
  container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('Hermes')).textContent.includes('Key saved'));
// Test connection with an empty key field: the probe must not carry a key.
const settingsBtns = container2.querySelectorAll('.dock-settings button');
const testBtn = settingsBtns.find((b) => b.textContent === 'Test connection');
testBtn.dispatchEvent({ type: 'click' });
// The auto-connect probe above carries only {provider}; the manual
// Test button carries the form values — find that one.
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.baseUrl));
const testCall = settingsCalls.filter((c) => c.url === '/api/v1/settings/ai/test').find((c) => c.body.baseUrl);
check('settings: test connection probes the selected provider',
  testCall && testCall.body.provider === 'opencode' && testCall.body.baseUrl === 'http://127.0.0.1:8080/v1');
check('settings: test sends no key when the field is empty', testCall && !('apiKey' in testCall.body));
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('Connection OK'));
check('settings: test result shows Connection OK + the model list',
  container2.querySelector('.dock-settings .result').textContent.includes('hermes-agent'));
// Save with a typed key: the key goes out once, then the field is cleared.
// (There are two POSTs by now — the card-click switch and this save —
// so the save is the one carrying the typed key.)
settingsInputs[2].value = 'typed-secret-1';
const saveBtn = settingsBtns.find((b) => b.textContent === 'Save');
saveBtn.dispatchEvent({ type: 'click' });
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai' && c.method === 'POST' && c.body.apiKey === 'typed-secret-1'));
const saveCall = settingsCalls.find((c) => c.url === '/api/v1/settings/ai' && c.method === 'POST' && c.body.apiKey === 'typed-secret-1');
check('settings: save posts the provider + the typed key',
  saveCall && saveCall.body.provider === 'opencode' && saveCall.body.apiKey === 'typed-secret-1');
await waitFor(() => settingsInputs[2].value === '');
check('settings: key field is cleared after save (never kept in the form)', settingsInputs[2].value === '');
check('settings: save result says Settings saved.',
  container2.querySelector('.dock-settings .result').textContent.includes('Settings saved.'));
// Clicking a provider without a stored key asks for the key once —
// it does NOT switch, and does not probe without a key.
const callsBeforeClaude = settingsCalls.length;
const claudeCard = container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('Claude'));
claudeCard.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('press Enter'));
check('settings: clicking a provider without a key asks for the key instead of switching',
  container2.querySelector('.dock-settings .result').textContent.includes('press Enter') &&
  settingsCalls.length === callsBeforeClaude);
check('settings: no probe and no switch happens before the key is given',
  !settingsCalls.slice(callsBeforeClaude).some((c) => c.url.includes('/settings/ai')));
// Typing the key and pressing Enter connects automatically: probe,
// then switch — no extra click.
settingsInputs[2].value = 'typed-claude-key';
settingsInputs[2].dispatchEvent({ type: 'keydown', key: 'Enter' });
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.provider === 'claude' && c.body.apiKey === 'typed-claude-key'));
check('settings: Enter in the key field probes with the typed key',
  settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.provider === 'claude' && c.body.apiKey === 'typed-claude-key'));
await waitFor(() => settingsInputs[0].value === 'https://api.anthropic.com/v1');
check('settings: auto-connect after the key switches to the Anthropic base URL + model',
  settingsInputs[0].value === 'https://api.anthropic.com/v1' && settingsInputs[1].value === 'claude-sonnet-5-5');
check('settings: auto-connect result says Connected: Claude',
  container2.querySelector('.dock-settings .result').textContent.includes('Connected: Claude'));
// Typing/pasting the key connects by itself once typing pauses — no
// Enter, no click. Custom still needs a key here.
const customCard = settingsCardByName('Custom');
customCard.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('press Enter'));
settingsInputs[2].value = 'debounced-custom-key';
settingsInputs[2].dispatchEvent({ type: 'input' });
await waitFor(() => settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.provider === 'custom' && c.body.apiKey === 'debounced-custom-key'), 3000);
check('settings: typing/pasting the key probes automatically once typing pauses',
  settingsCalls.some((c) => c.url === '/api/v1/settings/ai/test' && c.body.provider === 'custom' && c.body.apiKey === 'debounced-custom-key'));
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('Connected: Custom'));
check('settings: the paused-typing connect switches the brain by itself',
  container2.querySelector('.dock-settings .result').textContent.includes('Connected: Custom'));
// A failed probe does NOT switch the brain: the old brain stays, and
// the error names the provider that failed.
settingsTestFail = { error: 'provider error: HTTP 401' };
const hermesCard = container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('Hermes'));
const activeBeforeFail = container2.querySelectorAll('.dock-provider-card').find((c) => c.classList.contains('active')).textContent;
const callsBeforeFail = settingsCalls.length;
hermesCard.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('Could not connect'));
check('settings: a failed probe does not switch the brain',
  container2.querySelector('.dock-settings .result').textContent.includes('Could not connect') &&
  container2.querySelector('.dock-settings .result').textContent.includes('Hermes') &&
  !settingsCalls.slice(callsBeforeFail).some((c) => c.url === '/api/v1/settings/ai' && c.method === 'POST') &&
  container2.querySelectorAll('.dock-provider-card').find((c) => c.classList.contains('active')).textContent === activeBeforeFail);
settingsTestFail = null;
// ...and the next click, with the probe passing again, does switch.
const hermesCardRetry = container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('Hermes'));
hermesCardRetry.dispatchEvent({ type: 'click' });
await waitFor(() => settingsInputs[0].value === 'http://localhost:8642/v1');
check('settings: retry after a failure switches once the probe passes',
  settingsInputs[0].value === 'http://localhost:8642/v1' &&
  container2.querySelector('.dock-settings .result').textContent.includes('Connected: Hermes'));
// An unreachable local server says so and shows how to start it.
settingsTestFail = { error: 'cannot reach http://127.0.0.1:8080/v1 — is the server running? (connect ECONNREFUSED 127.0.0.1:8080)', unreachable: true };
const opencodeCard2 = container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('OpenCode'));
opencodeCard2.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('is the server running'));
check('settings: an unreachable server shows the run command from the provider hint',
  container2.querySelector('.dock-settings .result').textContent.includes('is the server running') &&
  container2.querySelector('.dock-settings .result').textContent.includes('OpenCode hint') &&
  settingsCardByName('OpenCode').textContent.includes('Server unreachable') &&
  container2.querySelectorAll('.dock-provider-card').find((c) => c.classList.contains('active')).textContent.includes('Hermes'));
settingsTestFail = null;
// A later failure that is NOT unreachable clears the mark: the card
// reports the newest probe, not the oldest.
settingsTestFail = { error: 'provider error: HTTP 401' };
const opencodeCardAgain = settingsCardByName('OpenCode');
opencodeCardAgain.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('Could not connect'));
check('settings: a non-unreachable failure clears the stale unreachable mark',
  container2.querySelector('.dock-settings .result').textContent.includes('provider error: HTTP 401') &&
  !settingsCardByName('OpenCode').textContent.includes('Server unreachable'));
settingsTestFail = null;
// A key typed for one provider is never spent on another: the pending
// key request belongs to the card that asked for it.
const openaiCard = settingsCardByName('OpenAI');
openaiCard.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('press Enter'));
settingsInputs[2].value = 'key-meant-for-openai';
const opencodeCard3 = settingsCardByName('OpenCode');
opencodeCard3.dispatchEvent({ type: 'click' });
await waitFor(() => settingsInputs[0].value === 'http://127.0.0.1:8080/v1');
check('settings: a key typed for one provider is not spent on another card',
  !settingsCalls.some((c) => c.body && c.body.apiKey === 'key-meant-for-openai') &&
  container2.querySelector('.dock-settings .result').textContent.includes('Connected: OpenCode'));
// A stray value in the key field is ignored by a stored-key click too.
settingsInputs[2].value = 'stray-key-not-for-hermes';
const callsBeforeStray = settingsCalls.length;
const hermesCard3 = settingsCardByName('Hermes');
hermesCard3.dispatchEvent({ type: 'click' });
await waitFor(() => settingsInputs[0].value === 'http://localhost:8642/v1');
check('settings: clicking a provider with a stored key ignores a stray value in the key field',
  !settingsCalls.slice(callsBeforeStray).some((c) => c.body && c.body.apiKey === 'stray-key-not-for-hermes'));
// The chat-header gear opens Settings too (second .dock-settings-btn).
const getsBefore = settingsCalls.filter((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET').length;
gearBtns[1].dispatchEvent({ type: 'click' });
await waitFor(() => settingsCalls.filter((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET').length > getsBefore);
check('settings: chat-header gear also opens the modal',
  settingsModal.classList.contains('on') &&
  settingsCalls.filter((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET').length > getsBefore);
// Env lock: with DOCK_AI_PROVIDER set, a card click saves the choice
// but the active brain stays the env provider — and the result says so.
settingsEnvLock = true;
const getsBeforeLock = settingsCalls.filter((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET').length;
gearBtns[0].dispatchEvent({ type: 'click' });
await waitFor(() => settingsCalls.filter((c) => c.url === '/api/v1/settings/ai' && c.method === 'GET').length > getsBeforeLock);
// Wait until the reopened modal reflects the env-locked provider
// (Hermes active) — the click below must not race the GET response.
await waitFor(() => {
  const a = container2.querySelectorAll('.dock-provider-card').find((c) => c.classList.contains('active'));
  return !!a && a.textContent.includes('Hermes');
});
check('settings: reopening the modal clears the stale unreachable mark',
  !container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('OpenCode')).textContent.includes('Server unreachable'));
const claudeCard2 = container2.querySelectorAll('.dock-provider-card').find((c) => c.textContent.includes('Claude'));
claudeCard2.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('Saved, but the active brain stays'));
check('settings: env-locked switch saves but reports the active brain stays the env provider',
  container2.querySelector('.dock-settings .result').textContent.includes('Saved, but the active brain stays') &&
  container2.querySelector('.dock-settings .result').textContent.includes('Hermes'));
const stillActive = container2.querySelectorAll('.dock-provider-card').find((c) => c.classList.contains('active'));
check('settings: the active card stays the env provider under an env lock',
  !!stillActive && stillActive.textContent.includes('Hermes'));
settingsEnvLock = false;
// Closing the modal cancels a pending auto-connect: typing a key,
// then closing before the pause elapses, must not probe or switch.
const openaiCard2 = settingsCardByName('OpenAI');
openaiCard2.dispatchEvent({ type: 'click' });
await waitFor(() => container2.querySelector('.dock-settings .result').textContent.includes('press Enter'));
settingsInputs[2].value = 'key-typed-then-closed';
settingsInputs[2].dispatchEvent({ type: 'input' });
const closeBtn = settingsBtns.find((b) => b.textContent === 'Close');
closeBtn.dispatchEvent({ type: 'click' });
await new Promise((r) => setTimeout(r, 900));
check('settings: closing the modal cancels a pending auto-connect',
  !settingsModal.classList.contains('on') &&
  !settingsCalls.some((c) => c.body && c.body.apiKey === 'key-typed-then-closed'));

// --- Settings load failure: clear error + disabled Test/Save ------------
globalThis.fetch = async () => { throw new Error('network down'); };
const container3 = new El('div');
container3.dataset = {};
const api3 = Editor.mount(container3, { locale: 'en', fileName: 'settings-fail.docx', settingsUrl: '/api/v1/settings/ai' });
check('settings: editor mounts for the load-failure case', container3.getAttribute('data-dock-state') === 'ready');
const gear3 = container3.querySelectorAll('.dock-settings-btn')[0];
const modal3 = container3.querySelector('.dock-settings');
gear3.dispatchEvent({ type: 'click' });
await waitFor(() => container3.querySelector('.dock-settings .result').textContent.includes('Could not load settings'));
check('settings: load failure shows a clear error in the modal',
  container3.querySelector('.dock-settings .result').textContent.includes('Could not load settings: network down'));
const failBtns = container3.querySelectorAll('.dock-settings button');
const failTest = failBtns.find((b) => b.textContent === 'Test connection');
const failSave = failBtns.find((b) => b.textContent === 'Save');
check('settings: Test + Save are disabled when settings failed to load',
  failTest && failTest.disabled === true && failSave && failSave.disabled === true);
check('settings: modal still opens on load failure (with the error shown)',
  modal3.classList.contains('on'));
// --- select-all: Ctrl+A ------------------------------------------------------
// The editor's keydown handler lives on the mount element; the shim's
// dispatchEvent does not bubble, so dispatch directly on the container with
// a fake event. Selection/range are stubbed through the globals the editor
// reads (getSelection / document.createRange).
function firstTextNode(el) {
  if (el.nodeType === 3) return el;
  for (const c of el.childNodes || []) {
    const f = firstTextNode(c);
    if (f) return f;
  }
  return null;
}
const createdRanges = [];
documentShim.createRange = () => {
  const r = {
    selNode: null, endNode: null, endOffset: null, endContainer: null,
    selectNodeContents(n) {
      this.selNode = n; this.endContainer = n;
      this.endOffset = (n.childNodes || []).length;
    },
    setEnd(n, o) { this.endNode = n; this.endOffset = o; },
    setStart() {}, toString() { return ''; },
  };
  createdRanges.push(r);
  return r;
};
const selCalls = { removed: 0, added: [] };
function setFakeSelection(anchorNode) {
  globalThis.getSelection = () => ({
    anchorNode, rangeCount: anchorNode ? 1 : 0,
    removeAllRanges() { selCalls.removed++; },
    addRange(r) { selCalls.added.push(r); },
    getRangeAt() {
      return {
        startContainer: anchorNode, startOffset: 0,
        endContainer: anchorNode, endOffset: 0,
        toString() { return ''; },
      };
    },
    toString() { return ''; },
  });
}
function dispatchKey(key, ctrl, target) {
  let prevented = false;
  const ev = {
    type: 'keydown', key, ctrlKey: !!ctrl, metaKey: false,
    preventDefault() { prevented = true; },
  };
  if (target !== undefined) ev.target = target;
  container.dispatchEvent(ev);
  return prevented;
}

api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Paragraf satu.' },
  { type: 'paragraph', text: 'Paragraf dua.' },
  { type: 'paragraph', text: 'Paragraf tiga.' },
] }));
const selParas = container.querySelectorAll('.dock-p');
check('select-all fixture renders three paragraphs', selParas.length === 3, `${selParas.length} .dock-p`);

setFakeSelection(firstTextNode(selParas[0]));
selCalls.added.length = 0; createdRanges.length = 0;
const prevented1 = dispatchKey('a', true);
check('ctrl+a with caret in a paragraph selects the whole document',
  prevented1 && selCalls.added.length === 1 && createdRanges.length === 2 &&
  createdRanges[0].selNode === selParas[0] &&
  createdRanges[1].selNode === selParas[selParas.length - 1] &&
  createdRanges[0].endNode === selParas[selParas.length - 1],
  `prevented=${prevented1} added=${selCalls.added.length} ranges=${createdRanges.length}`);

// The reported bug: with focus on the editor shell/canvas (caret in no
// paragraph), Ctrl+A did nothing at all.
setFakeSelection(null);
selCalls.added.length = 0; createdRanges.length = 0;
const prevented2 = dispatchKey('a', true);
check('ctrl+a with no caret in any paragraph still selects the whole document',
  prevented2 && selCalls.added.length === 1 && createdRanges.length === 2,
  `prevented=${prevented2} added=${selCalls.added.length} ranges=${createdRanges.length}`);

// ...but typing in a form field must never be hijacked.
setFakeSelection(firstTextNode(selParas[0]));
selCalls.added.length = 0; createdRanges.length = 0;
const fakeInput = documentShim.createElement('input');
const prevented3 = dispatchKey('a', true, fakeInput);
check('ctrl+a inside a text input is left to the browser (no hijack)',
  !prevented3 && selCalls.added.length === 0 && createdRanges.length === 0,
  `prevented=${prevented3} added=${selCalls.added.length}`);

// Same for a textarea (e.g. a comment draft).
setFakeSelection(firstTextNode(selParas[0]));
selCalls.added.length = 0; createdRanges.length = 0;
const fakeTextarea = documentShim.createElement('textarea');
const prevented4 = dispatchKey('a', true, fakeTextarea);
check('ctrl+a inside a textarea is left to the browser (no hijack)',
  !prevented4 && selCalls.added.length === 0 && createdRanges.length === 0,
  `prevented=${prevented4} added=${selCalls.added.length}`);


// --- New file ---------------------------------------------------------------
function btnByTitle(title) {
  return container.querySelectorAll('.dock-btn').find((b) => b.title === title);
}
function docNameEl() { return container.querySelector('.dock-docname'); }
function modalEl() { return container.querySelector('.dock-modal'); }
function modalBtn(label) {
  return container.querySelectorAll('.dock-modal .dock-btn').find((b) => b.textContent === label);
}
function clickEl(b) { b.dispatchEvent({ type: 'click' }); }
function bodyParaTexts() {
  return DK.ops.allParagraphs(api.document).map((e) => DK.ops.paragraphText(e.block));
}
container.addEventListener('dock:new', (e) => events.push('new:' + (e.detail.template || 'blank')));

check('api.newDocument exists', typeof api.newDocument === 'function');

api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Dokumen lama satu.' },
  { type: 'paragraph', text: 'Dokumen lama dua.' },
  { type: 'paragraph', text: 'Dokumen lama tiga.' },
] }));
await api.newDocument();
check('new blank: one empty paragraph', bodyParaTexts().length === 1 && bodyParaTexts()[0] === '',
  JSON.stringify(bodyParaTexts()));
check('new blank: not dirty', api.dirty === false);
check('new blank: title becomes Untitled document', docNameEl().textContent === 'Untitled document',
  docNameEl().textContent);
check('new blank: dispatches dock:new', events.includes('new:blank'));
check('new blank: undo is reset (button disabled)',
  btnByTitle('Undo') && btnByTitle('Undo').disabled === true &&
  btnByTitle('Redo') && btnByTitle('Redo').disabled === true);

// History reset: an undoable edit first, then New must clear it.
clickEl(btnByTitle('Page Break'));
check('setup: page break makes undo available', btnByTitle('Undo').disabled === false);
await api.newDocument({ force: true });
check('new blank: undo/redo reset after an undoable edit',
  btnByTitle('Undo').disabled === true && btnByTitle('Redo').disabled === true);

// Selection + chat reset: state belonging to the old document must not survive New.
api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Dokumen lama.' }] }));
setFakeSelection(firstTextNode(container.querySelectorAll('.dock-p')[0]));
selCalls.removed = 0;
await api.newDocument({ force: true });
check('new blank: selection is cleared', selCalls.removed >= 1, `removed=${selCalls.removed}`);

// Chat reset: a message sent in the old doc is gone after New.
const chatFetch = globalThis.fetch;
globalThis.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ reply: 'Baik.' }) });
const chatInputEl = container.querySelector('.dock-chat-input input');
const chatSendBtn = container.querySelector('.dock-chat-input button');
const chatMsgsEl = container.querySelector('.dock-chat-msgs');
chatInputEl.value = 'Ringkaskan dokumen ini.';
clickEl(chatSendBtn);
await waitFor(() => chatMsgsEl.childNodes.length === 3);
check('setup: chat exchange is shown before New', chatMsgsEl.childNodes.length === 3,
  `${chatMsgsEl.childNodes.length} messages`);
globalThis.fetch = chatFetch;
await api.newDocument({ force: true });
check('new blank: chat history is reset',
  chatMsgsEl.childNodes.length === 1 &&
  chatMsgsEl.childNodes[0].textContent === 'Ask for a summary, word count, or an edit — e.g. replace "old" with "new".',
  `${chatMsgsEl.childNodes.length} messages`);

// Dirty check: Discard / Cancel / Save.
function makeDirtyDoc() {
  api.loadDoc(BLOCKS.build({ blocks: [
    { type: 'paragraph', text: 'Dokumen lama satu.' },
    { type: 'paragraph', text: 'Dokumen lama dua.' },
  ] }));
  container.querySelector('.dock-canvas').dispatchEvent({
    type: 'input', target: container.querySelector('.dock-p'),
  });
}
makeDirtyDoc();
check('setup: doc is dirty before New', api.dirty === true);
const newCountBefore = events.filter((e) => e === 'new:blank').length;
api.newDocument();
check('dirty: New asks first (confirm modal opens)', modalEl().classList.contains('on'));
check('dirty: doc untouched while asking', bodyParaTexts().length === 2);
clickEl(modalBtn('Discard'));
check('dirty: Discard opens a blank doc', bodyParaTexts().length === 1 && bodyParaTexts()[0] === '');
check('dirty: Discard clears the dirty flag', api.dirty === false);
check('dirty: Discard closes the modal', !modalEl().classList.contains('on'));
check('dirty: Discard dispatches dock:new',
  events.filter((e) => e === 'new:blank').length === newCountBefore + 1);

makeDirtyDoc();
api.newDocument();
clickEl(modalBtn('Cancel'));
check('dirty: Cancel keeps the old doc', bodyParaTexts().length === 2);
check('dirty: Cancel keeps the dirty flag', api.dirty === true);
check('dirty: Cancel dispatches no dock:new',
  events.filter((e) => e === 'new:blank').length === newCountBefore + 1);

// force skips the confirm entirely.
makeDirtyDoc();
const forceBefore = events.filter((e) => e === 'new:blank').length;
await api.newDocument({ force: true });
check('dirty: force skips the confirm modal', !modalEl().classList.contains('on'));
check('dirty: force opens a blank doc', bodyParaTexts().length === 1 && bodyParaTexts()[0] === '');
check('dirty: force dispatches dock:new',
  events.filter((e) => e === 'new:blank').length === forceBefore + 1);

makeDirtyDoc();
const dlBefore = events.filter((e) => e === 'download').length;
api.newDocument();
clickEl(modalBtn('Save'));
await waitFor(() => events.filter((e) => e === 'download').length === dlBefore + 1);
check('dirty: Save downloads the old doc first',
  events.filter((e) => e === 'download').length === dlBefore + 1);
check('dirty: Save then opens a blank doc', bodyParaTexts().length === 1);

// A failed save keeps the old document: New must not discard it.
makeDirtyDoc();
const origCreateObjectURL = URL.createObjectURL;
URL.createObjectURL = () => { throw new Error('no blob URLs'); };
const saveErrBefore = events.filter((e) => e.startsWith('error:')).length;
const savePromise = api.newDocument();
clickEl(modalBtn('Save'));
const saveResolved = await savePromise;
URL.createObjectURL = origCreateObjectURL;
check('dirty: failed Save keeps the old doc', bodyParaTexts().length === 2);
check('dirty: failed Save keeps the dirty flag', api.dirty === true);
check('dirty: failed Save reports an error',
  events.filter((e) => e.startsWith('error:')).length === saveErrBefore + 1);
check('dirty: failed Save resolves false', saveResolved === false, `saved=${saveResolved}`);

// Backdrop dismiss: clicking outside the modal resolves the New promise
// (a pending promise that never settles would hang the caller).
makeDirtyDoc();
const backdropPromise = api.newDocument();
modalEl().dispatchEvent({ type: 'click', target: modalEl() });
const backdropResolved = await Promise.race([
  backdropPromise,
  new Promise((r) => setTimeout(() => r('TIMEOUT'), 2000)),
]);
check('dirty: backdrop dismiss closes the modal', !modalEl().classList.contains('on'));
check('dirty: backdrop dismiss keeps the old doc', bodyParaTexts().length === 2);
check('dirty: backdrop dismiss resolves false', backdropResolved === false,
  `resolved=${backdropResolved}`);

// File panel: the New button wires through the same dirty check.
check('file panel: New button exists', !!btnByTitle('New'));
makeDirtyDoc();
clickEl(btnByTitle('New'));
check('file panel: New button asks when dirty', modalEl().classList.contains('on'));
clickEl(modalBtn('Discard'));
check('file panel: Discard from the button opens a blank doc', bodyParaTexts().length === 1);

// New from template (server round-trip stubbed).
const templateDoc = BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Invoice', style: 'Title' },
  { type: 'paragraph', text: 'Tagihan untuk layanan.' },
] });
const templateBytes = await DK.docx.serializeDocx(templateDoc);
const templateFetch = (url, opts) => {
  if (String(url).endsWith('/api/v1/templates')) {
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, templates: [
      { id: 'invoice', label: 'Faktur / invoice' }, { id: 'surat', label: 'Surat resmi' },
      { id: 'laporan', label: 'Laporan' }, { id: 'cv', label: 'CV' },
      { id: 'proposal', label: 'Proposal' }, { id: 'notulen', label: 'Notulen rapat' },
      { id: 'kontrak', label: 'Kontrak / perjanjian' }, { id: 'sop', label: 'SOP' },
    ] }) });
  }
  if (String(url).endsWith('/api/v1/templates/invoice')) {
    return Promise.resolve({
      // The real server names the file from the template title slug
      // (invoice's title is FAKTUR), not from the template id.
      ok: true, headers: { get: () => 'attachment; filename="faktur.docx"' },
      arrayBuffer: () => Promise.resolve(templateBytes.buffer.slice(0)),
    });
  }
  return Promise.reject(new Error('unexpected fetch: ' + url));
};
globalThis.fetch = templateFetch;

// The picker with a cold cache: a failed list fetch shows an error. This
// must run before any successful picker open, which caches the list.
globalThis.fetch = () => Promise.reject(new Error('server down'));
clickEl(btnByTitle('New from Template'));
await waitFor(() => {
  const menu = container.querySelector('.dock-menu');
  return menu && menu.textContent.includes('Could not load templates');
});
check('template picker: failed list fetch shows an error',
  container.querySelector('.dock-menu').textContent.includes('Could not load templates'));
clickEl(btnByTitle('New from Template')); // toggle the popover closed again
globalThis.fetch = templateFetch;

await api.newDocument({ template: 'invoice' });
check('new from template: loads the template doc', bodyParaTexts().includes('Invoice'),
  JSON.stringify(bodyParaTexts()));
check('new from template: title from the server filename', docNameEl().textContent === 'faktur',
  docNameEl().textContent);
check('new from template: dispatches dock:new with the template id',
  events.includes('new:invoice'));

// RFC 5987 filename* (non-ASCII names) is honoured over plain filename=.
globalThis.fetch = (url, opts) => {
  if (String(url).endsWith('/api/v1/templates/invoice')) {
    return Promise.resolve({
      ok: true,
      headers: { get: () => 'attachment; filename="faktur.docx"; filename*=UTF-8\'\'faktur%20baru.docx' },
      arrayBuffer: () => Promise.resolve(templateBytes.buffer.slice(0)),
    });
  }
  return templateFetch(url, opts);
};
await api.newDocument({ template: 'invoice' });
check('new from template: RFC 5987 filename* is honoured', docNameEl().textContent === 'faktur baru',
  docNameEl().textContent);
globalThis.fetch = templateFetch;

// Template picker: the File panel lists all eight templates.
clickEl(btnByTitle('New from Template'));
await waitFor(() => container.querySelectorAll('.dock-template-item').length === 8);
check('template picker: lists all eight templates',
  container.querySelectorAll('.dock-template-item').length === 8);
const invoiceItem = container.querySelectorAll('.dock-template-item')
  .find((b) => b.textContent.includes('Faktur'));
check('template picker: invoice item present', !!invoiceItem);
// Wait for the picker's own load to finish (the dock:new dispatch), not
// just for the word 'Invoice' — the previous template doc already contains
// it, so a text check alone returns at once and the load leaks into the
// next test.
const pickerNewBefore = events.filter((e) => e === 'new:invoice').length;
clickEl(invoiceItem);
await waitFor(() => events.filter((e) => e === 'new:invoice').length === pickerNewBefore + 1);
check('template picker: clicking a template loads it', bodyParaTexts().includes('Invoice'));

// The template list is cached after the first successful load: opening
// the picker again shows the list even when the server is down.
globalThis.fetch = () => Promise.reject(new Error('server down'));
clickEl(btnByTitle('New from Template'));
await waitFor(() => container.querySelectorAll('.dock-template-item').length === 8);
check('template picker: list is cached after a successful load',
  container.querySelectorAll('.dock-template-item').length === 8);
clickEl(btnByTitle('New from Template')); // toggle the popover closed again
globalThis.fetch = templateFetch;

// Dirty check also guards the template path.
makeDirtyDoc();
const invBefore = events.filter((e) => e === 'new:invoice').length;
api.newDocument({ template: 'invoice' });
check('dirty: template New asks first', modalEl().classList.contains('on'));
check('dirty: template doc untouched while asking', bodyParaTexts().length === 2);
clickEl(modalBtn('Discard'));
await waitFor(() => bodyParaTexts().includes('Invoice'));
check('dirty: Discard loads the template', bodyParaTexts().includes('Invoice'));
check('dirty: Discard dispatches dock:new with the template id',
  events.filter((e) => e === 'new:invoice').length === invBefore + 1,
  `${events.filter((e) => e === 'new:invoice').length} vs ${invBefore + 1}`);

// A failed template load keeps the current doc and reports an error.
globalThis.fetch = () => Promise.reject(new Error('server down'));
const errBefore = events.filter((e) => e.startsWith('error:')).length;
await api.newDocument({ template: 'invoice' });
check('new from template: failure keeps the current doc', bodyParaTexts().includes('Invoice'));
check('new from template: failure dispatches dock:error',
  events.filter((e) => e.startsWith('error:')).length === errBefore + 1);
globalThis.fetch = realFetch;

// --- Search: Find / Replace -------------------------------------------------
// Dialog buttons are real nodes; the dialog click handler is delegated, so
// dispatch the click on the dialog with the button as the target.
function dlgBtn(act) {
  return container.querySelectorAll('.dock-dialog .dock-btn').find((b) => b.getAttribute('data-act') === act);
}
function findCount() { return container.querySelector('.dock-find-count').textContent; }
function findDlg() { return container.querySelector('.dock-dialog'); }
function clickDlg(act) {
  findDlg().dispatchEvent({ type: 'click', target: dlgBtn(act) });
}
function findInput() { return container.querySelector('.find-in'); }
function replInput() { return container.querySelector('.repl-in'); }

api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Apel merah dan apel hijau.' },
  { type: 'paragraph', text: 'Apel lagi di sini, apel.' },
  { type: 'paragraph', text: 'Tidak ada buah itu.' },
] }));

// Title-bar Search opens the Find dialog (it used to be a dead pill).
check('search: title-bar Search opens the Find dialog',
  (() => {
    container.querySelector('.dock-search').dispatchEvent({ type: 'click' });
    return findDlg().classList.contains('on');
  })());
// The Search pill is keyboard-accessible (role=button + tabIndex).
clickDlg('close');
check('search: Enter on the title-bar Search opens the Find dialog',
  (() => {
    container.querySelector('.dock-search').dispatchEvent({ type: 'keydown', key: 'Enter' });
    return findDlg().classList.contains('on');
  })());
check('search: Space on the title-bar Search opens the Find dialog',
  (() => {
    clickDlg('close');
    container.querySelector('.dock-search').dispatchEvent({ type: 'keydown', key: ' ' });
    return findDlg().classList.contains('on');
  })());
check('search: ctrl+f opens the Find dialog',
  (() => {
    findDlg().classList.remove('on');
    dispatchKey('f', true);
    return findDlg().classList.contains('on');
  })());
check('search: ctrl+h opens the Find dialog',
  (() => {
    findDlg().classList.remove('on');
    dispatchKey('h', true);
    return findDlg().classList.contains('on');
  })());

findInput().value = 'apel';
clickDlg('next');
check('search: first next shows 1 / 4', findCount() === '1 / 4', findCount());
check('search: all four matches are highlighted',
  container.querySelectorAll('.dock-findmark').length === 4,
  `${container.querySelectorAll('.dock-findmark').length} marks`);
check('search: exactly one current match',
  container.querySelectorAll('.dock-findmark-current').length === 1);
clickDlg('next');
check('search: second next shows 2 / 4', findCount() === '2 / 4', findCount());
clickDlg('next');
clickDlg('next');
check('search: fourth next shows 4 / 4', findCount() === '4 / 4', findCount());
clickDlg('next');
check('search: next wraps around to 1 / 4', findCount() === '1 / 4', findCount());
clickDlg('prev');
check('search: prev from the first wraps to 4 / 4', findCount() === '4 / 4', findCount());
clickDlg('prev');
check('search: prev goes back to 3 / 4', findCount() === '3 / 4', findCount());

findInput().value = 'zzz';
clickDlg('next');
check('search: no match reports Not found', findCount() === 'Not found', findCount());
check('search: no match leaves no highlight',
  container.querySelectorAll('.dock-findmark').length === 0);

// Replace one: only the current match changes.
findInput().value = 'apel';
clickDlg('next'); // current = 1st 'Apel' in para 1
replInput().value = 'jeruk';
clickDlg('one');
check('search: replace one changes only the current match',
  bodyParaTexts()[0] === 'jeruk merah dan apel hijau.' && bodyParaTexts()[1] === 'Apel lagi di sini, apel.',
  JSON.stringify(bodyParaTexts()));
check('search: replace one moves to the next match', findCount() === '1 / 3', findCount());

// Replace all.
api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Apel merah dan apel hijau.' },
  { type: 'paragraph', text: 'Apel lagi di sini, apel.' },
] }));
findInput().value = 'apel';
replInput().value = 'jeruk';
clickDlg('all');
check('search: replace all removes every occurrence',
  bodyParaTexts().every((t) => !t.toLowerCase().includes('apel')),
  JSON.stringify(bodyParaTexts()));
check('search: replace all reports how many were replaced',
  findCount() === 'Replaced 4', findCount());
check('search: replace all inserts the replacement four times',
  bodyParaTexts().join(' ').split('jeruk').length - 1 === 4);

// Highlight never pollutes the model: flush keeps runs identical.
findInput().value = 'jeruk';
clickDlg('next');
const runsBefore = DK.ops.allParagraphs(api.document)[0].block.runs.length;
api.download(); // flush() runs synchronously inside download
check('search: highlight survives flush without splitting runs',
  DK.ops.allParagraphs(api.document)[0].block.runs.length === runsBefore,
  `${DK.ops.allParagraphs(api.document)[0].block.runs.length} vs ${runsBefore}`);
check('search: model text unchanged by highlighting',
  bodyParaTexts()[0] === 'jeruk merah dan jeruk hijau.');

// Typing in the document clears the highlight; closing the dialog too.
check('search: marks present before typing',
  container.querySelectorAll('.dock-findmark').length === 4);
container.querySelector('.dock-canvas').dispatchEvent({
  type: 'input', target: container.querySelector('.dock-p'),
});
check('search: typing clears the highlight',
  container.querySelectorAll('.dock-findmark').length === 0);
clickDlg('next');
check('search: marks return on the next find',
  container.querySelectorAll('.dock-findmark').length === 4);
clickDlg('close');
check('search: closing the dialog clears the highlight',
  container.querySelectorAll('.dock-findmark').length === 0 &&
  !findDlg().classList.contains('on'));

// Replacement containing the query is not re-found immediately.
api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Apel merah, apel hijau.' }] }));
api.find();
findInput().value = 'apel';
clickDlg('next'); // 1 / 2
replInput().value = 'apel-apel';
clickDlg('one');
check('search: replacement containing the query is not re-found',
  bodyParaTexts()[0] === 'apel-apel merah, apel hijau.' && findCount() === '3 / 3',
  `${bodyParaTexts()[0]} — ${findCount()}`);

// Empty replacement deletes the match.
api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Apel merah, apel hijau.' }] }));
findInput().value = 'apel';
clickDlg('next'); // 1 / 2
replInput().value = '';
clickDlg('one');
check('search: replace one with an empty string deletes the match',
  bodyParaTexts()[0] === ' merah, apel hijau.' && findCount() === '1 / 1',
  `${bodyParaTexts()[0]} — ${findCount()}`);

// Replace all with an empty string removes every remaining occurrence.
replInput().value = '';
clickDlg('all');
check('search: replace all with an empty string removes every occurrence',
  bodyParaTexts()[0] === ' merah,  hijau.' && findCount() === 'Replaced 1',
  `${bodyParaTexts()[0]} — ${findCount()}`);
clickDlg('close');

// --- Find highlight offsets -------------------------------------------------
// Match offsets are in searchable-text coordinates, but the paragraph DOM
// also holds text that is NOT searchable: list labels, tracked deletions,
// footnote/comment markers. The highlight must skip those subtrees or it
// lands on the wrong characters.
function markedTexts() {
  return container.querySelectorAll('.dock-findmark').map((m) => m.textContent);
}

// List paragraphs: the "1." label must not shift the highlight.
api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'list', ordered: true, items: ['Apel merah.', 'Apel hijau.'] },
] }));
check('setup: list labels render', container.querySelectorAll('.dock-listmark').length === 2,
  `${container.querySelectorAll('.dock-listmark').length} listmarks`);
api.find();
findInput().value = 'apel';
clickDlg('next');
check('search: highlight skips the list label',
  JSON.stringify(markedTexts().sort()) === JSON.stringify(['Apel', 'Apel']),
  JSON.stringify(markedTexts()));
clickDlg('close');

// Footnote marker before the match: the marker number must not shift it.
{
  const fnDoc = BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Awal Apel merah.' }] });
  const fnPara = DK.ops.allParagraphs(fnDoc)[0].block;
  fnPara.runs = [{ text: 'Awal ', footnoteId: 7 }, { text: 'Apel merah.' }];
  api.loadDoc(fnDoc);
}
check('setup: footnote marker renders', container.querySelectorAll('.dock-fnmark').length === 1,
  `${container.querySelectorAll('.dock-fnmark').length} fnmarks`);
api.find();
findInput().value = 'apel';
clickDlg('next');
check('search: highlight skips the footnote marker',
  JSON.stringify(markedTexts()) === JSON.stringify(['Apel']),
  JSON.stringify(markedTexts()));
clickDlg('close');

// Tracked deletion before the match: deleted text is not searchable.
{
  const trDoc = BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Apel jeruk merah.' }] });
  const trPara = DK.ops.allParagraphs(trDoc)[0].block;
  trPara.runs = [{ text: 'Apel ', delAuthor: 'Raja' }, { text: 'jeruk merah.' }];
  api.loadDoc(trDoc);
}
api.find();
findInput().value = 'merah';
clickDlg('next');
check('search: highlight skips tracked-deleted text',
  findCount() === '1 / 1' && JSON.stringify(markedTexts()) === JSON.stringify(['merah']),
  `${findCount()} — ${JSON.stringify(markedTexts())}`);
clickDlg('close');

// --- New resets Find state --------------------------------------------------
// After New, no stale count, query, marks or open dialog may survive.
api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Apel merah.' }] }));
api.find();
findInput().value = 'apel';
clickDlg('next');
check('setup: find shows a count before New', findCount() === '1 / 1', findCount());
await api.newDocument({ force: true });
check('new blank: Find dialog is closed', !findDlg().classList.contains('on'));
check('new blank: Find count is cleared', findCount() === '');
check('new blank: Find query is cleared', findInput().value === '');
check('new blank: Find marks are cleared',
  container.querySelectorAll('.dock-findmark').length === 0);

// --- Word parity: dead buttons + daily basics -------------------------------
// Every visible control must work. Each feature is guarded so a missing
// button records a FAIL instead of aborting the suite.
function tbtn(label) {
  return container.querySelectorAll('.dock-tbtn').find((b) => b.textContent === label);
}
function promptInputEl() { return container.querySelector('.dock-prompt-input'); }

// Subtitle style chip (existed in I18N/CSS, missing from the style chips).
check('parity: Subtitle style chip exists',
  container.querySelectorAll('.dock-stylechip').some((b) => b.textContent === 'Subtitle'));

// Help -> Shortcuts shows the real shortcuts, not the About text.
const shortcutsBtn = btnByTitle('Keyboard shortcuts');
check('parity: Shortcuts button exists', !!shortcutsBtn);
if (shortcutsBtn) {
  clickEl(shortcutsBtn);
  const body = container.querySelector('.dock-modal p').textContent;
  check('parity: Shortcuts lists real shortcuts',
    body.includes('Ctrl+A') && body.includes('Ctrl+F') && body.includes('Ctrl+S'), body.slice(0, 80));
  check('parity: Shortcuts body names the undo shortcut',
    body.includes('Ctrl+Z undo'), body.slice(0, 80));
  clickEl(modalBtn('OK'));
}

// Comments: title-bar button opens a panel; add + list a comment.
api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'paragraph', text: 'Paragraf untuk komentar.' },
  { type: 'paragraph', text: 'Paragraf kedua.' },
] }));
setFakeSelection(firstTextNode(container.querySelectorAll('.dock-p')[0]));
const commentsBtn = tbtn('Comments');
check('parity: Comments button exists', !!commentsBtn);
if (commentsBtn) {
  clickEl(commentsBtn);
  const pop = container.querySelector('.dock-pop.on');
  check('parity: Comments opens a panel', !!pop);
  const cInput = container.querySelector('.dock-comment-input');
  check('parity: comments panel has an input', !!cInput);
  if (cInput) {
    cInput.value = 'Perbaiki bagian ini.';
    const addBtn = container.querySelectorAll('.dock-pop.on .dock-btn')
      .find((b) => b.textContent === 'Add');
    clickEl(addBtn);
    check('parity: adding a comment stores it',
      (api.document.comments || []).length === 1 &&
      DK.ops.commentText(api.document, api.document.comments[0].id) === 'Perbaiki bagian ini.',
      JSON.stringify((api.document.comments || []).map((c) => DK.ops.commentText(api.document, c.id))));
    clickEl(commentsBtn);
    check('parity: comments panel lists the comment',
      container.querySelectorAll('.dock-comment-item').length === 1 &&
      container.querySelector('.dock-comment-item').textContent.includes('Perbaiki bagian ini.'));
  }
}

// Editing mode: switch Editing / Reviewing (track changes).
const editingBtn = tbtn('Editing');
check('parity: Editing mode button exists', !!editingBtn);
if (editingBtn) {
  clickEl(editingBtn);
  const reviewOpt = container.querySelectorAll('.dock-pop.on button')
    .find((b) => b.textContent.includes('Reviewing'));
  check('parity: mode menu offers Reviewing', !!reviewOpt);
  if (reviewOpt) {
    clickEl(reviewOpt);
    check('parity: Reviewing turns track changes on',
      btnByTitle('Track Changes').getAttribute('aria-pressed') === 'true');
    check('parity: mode button shows Reviewing', editingBtn.textContent === 'Reviewing');
    clickEl(editingBtn);
    const editOpt = container.querySelectorAll('.dock-pop.on button')
      .find((b) => b.textContent.includes('Editing'));
    clickEl(editOpt);
    check('parity: Editing turns track changes off',
      btnByTitle('Track Changes').getAttribute('aria-pressed') === 'false');
  }
}

// Tracked replace: with Reviewing on, Replace marks the insertion and
// keeps the replaced text as a tracked deletion (rendered as <ins>/<del>).
clickEl(editingBtn);
const reviewOpt2 = container.querySelectorAll('.dock-pop.on button')
  .find((b) => b.textContent.includes('Reviewing'));
clickEl(reviewOpt2);
api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Apel merah.' }] }));
api.find();
findInput().value = 'apel';
clickDlg('next');
replInput().value = 'jeruk';
clickDlg('one');
const trackedRuns = DK.ops.allParagraphs(api.document)[0].block.runs;
check('parity: tracked replace stores the insertion with an author',
  trackedRuns.some((r) => r.text === 'jeruk' && r.insAuthor),
  JSON.stringify(trackedRuns.map((r) => [r.text, r.insAuthor, r.delAuthor])));
check('parity: tracked replace stores the deletion with an author',
  trackedRuns.some((r) => r.text === 'Apel' && r.delAuthor),
  JSON.stringify(trackedRuns.map((r) => [r.text, r.insAuthor, r.delAuthor])));
const trackedParaEl = container.querySelectorAll('.dock-p')[0];
// Tracked runs render as spans, not <ins>/<del> elements.
check('parity: tracked replace renders the insertion as .dock-ins',
  !!trackedParaEl.querySelector('.dock-ins') && trackedParaEl.querySelector('.dock-ins').textContent === 'jeruk');
check('parity: tracked replace renders the deletion as .dock-del',
  !!trackedParaEl.querySelector('.dock-del') && trackedParaEl.querySelector('.dock-del').textContent === 'Apel');
clickEl(editingBtn);
const editOpt2 = container.querySelectorAll('.dock-pop.on button')
  .find((b) => b.textContent.includes('Editing'));
clickEl(editOpt2);
check('parity: tracking is off again after the tracked replace',
  btnByTitle('Track Changes').getAttribute('aria-pressed') === 'false');
clickDlg('close');

// Share: copies the link, or shows it when the clipboard is unavailable.
const realLocation = globalThis.location;
globalThis.location = { href: 'https://example.test/dokumen.docx' };
const shareBtn = tbtn('Share');
check('parity: Share button exists', !!shareBtn);
if (shareBtn) {
  clickEl(shareBtn);
  check('parity: Share shows the document link when clipboard is unavailable',
    modalEl().classList.contains('on') &&
    container.querySelector('.dock-modal p').textContent.includes('https://example.test/dokumen.docx'));
  clickEl(modalBtn('OK'));
}
globalThis.location = realLocation;

// Insert footnote (prompt for the text, marker lands in the paragraph).
const footnoteBtn = btnByTitle('Footnote');
check('parity: Footnote button exists', !!footnoteBtn);
if (footnoteBtn) {
  clickEl(footnoteBtn);
  check('parity: Footnote asks for the text', !!promptInputEl() && modalEl().classList.contains('on'));
  promptInputEl().value = 'Catatan kaki tes.';
  clickEl(modalBtn('OK'));
  // addFootnote also creates Word's two special separator footnotes (id 0, 1);
  // only the real one counts here.
  const fns = (api.document.footnotes || []).filter((f) => !f.special);
  check('parity: footnote is stored', fns.length === 1, `${fns.length} footnote(s)`);
  if (fns.length) {
    check('parity: footnote text is kept', DK.ops.footnoteText(api.document, fns[0].id) === 'Catatan kaki tes.');
  }
  check('parity: paragraph carries the footnote marker',
    DK.ops.allParagraphs(api.document)[0].block.runs.some((r) => r.footnoteId !== undefined && r.footnoteId !== null));
}

// Insert hyperlink: selection gets the link; empty paragraph inserts it.
const linkBtn = btnByTitle('Link');
check('parity: Link button exists', !!linkBtn);
if (linkBtn) {
  // Anchor the fake selection on the live paragraph: the test must not
  // depend on whatever selection an earlier test left behind (a stale
  // anchor makes linkCmd find no paragraph at all).
  setFakeSelection(container.querySelectorAll('.dock-p')[0]);
  clickEl(linkBtn);
  promptInputEl().value = 'https://example.test';
  clickEl(modalBtn('OK'));
  check('parity: link is applied to the paragraph runs',
    DK.ops.allParagraphs(api.document)[0].block.runs
      .filter((r) => (r.text || '').length).every((r) => r.link === 'https://example.test'),
    JSON.stringify(DK.ops.allParagraphs(api.document)[0].block.runs.map((r) => r.link)));
  api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: '' }] }));
  // The empty paragraph has no text node: anchor the fake selection on the
  // paragraph element itself.
  setFakeSelection(container.querySelectorAll('.dock-p')[0]);
  clickEl(linkBtn);
  promptInputEl().value = 'https://example.test';
  clickEl(modalBtn('OK'));
  const linkRuns = DK.ops.allParagraphs(api.document)[0].block.runs;
  check('parity: link with no selection inserts a linked run',
    linkRuns.length === 1 && linkRuns[0].text === 'https://example.test' &&
    linkRuns[0].link === 'https://example.test',
    JSON.stringify(linkRuns));

  // Link on an empty paragraph that holds a footnote marker keeps the marker.
  api.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: '' }] }));
  setFakeSelection(container.querySelectorAll('.dock-p')[0]);
  clickEl(footnoteBtn);
  promptInputEl().value = 'Catatan untuk tautan.';
  clickEl(modalBtn('OK'));
  check('setup: footnote marker is on the empty paragraph',
    DK.ops.allParagraphs(api.document)[0].block.runs
      .some((r) => r.footnoteId !== undefined && r.footnoteId !== null));
  clickEl(linkBtn);
  promptInputEl().value = 'https://example.test';
  clickEl(modalBtn('OK'));
  const linkRuns2 = DK.ops.allParagraphs(api.document)[0].block.runs;
  check('parity: link on a marked empty paragraph keeps the marker',
    linkRuns2.some((r) => r.text === 'https://example.test' && r.link === 'https://example.test') &&
    linkRuns2.some((r) => r.footnoteId !== undefined && r.footnoteId !== null),
    JSON.stringify(linkRuns2));
}

// Table of Contents: insert, then update after a heading changes.
api.loadDoc(BLOCKS.build({ blocks: [
  { type: 'h1', text: 'Bab Satu' },
  { type: 'paragraph', text: 'Isi bab satu.' },
  { type: 'h2', text: 'Bab Dua' },
  { type: 'paragraph', text: 'Isi bab dua.' },
] }));
const tocBtn = btnByTitle('Table of Contents');
check('parity: Table of Contents button exists', !!tocBtn);
if (tocBtn) {
  clickEl(tocBtn);
  check('parity: TOC is inserted', !!api.document.toc,
    api.document.toc ? `${api.document.toc.entryIds.length} entries` : 'no toc');
  check('parity: TOC lists both headings',
    api.document.toc && api.document.toc.entryIds.length === 2);
  // Rename a heading through the DOM (like a user typing), then update the TOC.
  const headEl = container.querySelectorAll('.dock-p').find((p) => p.textContent === 'Bab Satu');
  check('parity: heading paragraph found for the rename', !!headEl);
  if (headEl) headEl.textContent = 'Bab Satu (Revisi)';
  clickEl(tocBtn);
  const entries = DK.ops.tocEntries(api.document);
  check('parity: TOC updates after a heading is renamed',
    entries.some((e) => e.text === 'Bab Satu (Revisi)'), JSON.stringify(entries.map((e) => e.text)));
}

// --- Audit: every visible button must be wired --------------------------------
// Every ribbon/title-bar button and style chip present in the DOM must have
// a click handler — its own listener, or the Find dialog's delegated one
// (the dialog buttons have no listener of their own). A button with no
// handler is a dead button. Popovers rebuild on open, so their buttons are
// covered once opened (the suite opens the File, Comments, Editing and
// template popovers above).
{
  const hasOwnClick = (b) =>
    (b._listeners && b._listeners.click && b._listeners.click.length > 0) ||
    typeof b.onclick === 'function';
  const insideFindDialog = (b) => {
    let n = b.parentNode;
    while (n) {
      if (n.classList && n.classList.contains('dock-dialog')) return true;
      n = n.parentNode;
    }
    return false;
  };
  const btns = [
    ...container.querySelectorAll('.dock-btn'),
    ...container.querySelectorAll('.dock-tbtn'),
    ...container.querySelectorAll('.dock-stylechip'),
  ];
  const dead = btns.filter((b) => !hasOwnClick(b) && !insideFindDialog(b))
    .map((b) => b.title || b.textContent || b.className);
  check('audit: every button has a click handler', dead.length === 0,
    dead.length ? `dead: ${dead.join(', ')}` : `${btns.length} buttons checked`);
  check('audit: buttons enumerated', btns.length >= 30, `${btns.length} buttons`);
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

// --- ribbon 390 fit: Clipboard + Font fit, tabs fit, scroll cue -------------
// Bug (owner report, live 390px screenshot): the Font group was cut at the
// right edge (the "A" colour button half-visible, the size dropdown
// clipped) and the last tab ("Bantuan") was half-cut. The fix compresses
// the ribbon at <=480px (26px buttons, 96px font select, wrapped Font
// row, icon-only Paste) so Clipboard + Font fit the 364px ribbon, and
// adds an obvious scroll cue (64px fade + chevron) for the rest.
// These tests measure the ribbon from the real injected CSS + the real
// mounted DOM (Indonesian labels are the longest). They FAIL on master,
// where the <=480px block does not exist and the ribbon is 44px buttons
// with a 128px font select, and PASS on the fix. Widths are border-box:
// the compact rules set box-sizing on the ribbon controls.
// The 390px viewport geometry (demo wraps the editor with 8px padding):
// editor 374px, ribbon/tab content width 364px.
const m480 = injectedCss.match(/@media \(max-width:480px\)\{([\s\S]*?)\n\}/);
const css480 = m480 ? m480[1] : '';
function css480Px(re) {
  const m = css480.match(re);
  return m ? parseInt(m[1], 10) : null;
}
const fitVals = {
  btn: css480Px(/\.dock-ribbon \.dock-btn\{min-width:(\d+)px/),
  wideBtn: css480Px(/\.dock-ribbon \.dock-btn\.wide\{min-width:(\d+)px/),
  gap: css480Px(/\.dock-ribbon \.dock-grow\{gap:(\d+)px/),
  gpad: css480Px(/\.dock-ribbon \.dock-group\{padding:0 (\d+)px/),
  gmax: css480Px(/\.dock-ribbon \.dock-group\{[^}]*max-width:(\d+)px/),
  fontSel: css480Px(/\.dock-ribbon \.dock-select\.font\{width:(\d+)px/),
  sizeSel: css480Px(/\.dock-ribbon \.dock-select\.size\{width:(\d+)px/),
  tabPad: css480Px(/\.dock-tab\{padding:7px (\d+)px 8px/),
};
check('ribbon 390 fit: compact rules exist in the injected CSS',
  m480 !== null &&
  css480.includes('.dock-ribbon .dock-btn .lbl{display:none}') &&
  css480.includes('.dock-ribbon .dock-grow{gap:2px;flex-wrap:wrap}') &&
  css480.includes('.dock-ribbon .dock-select{box-sizing:border-box}') &&
  Object.values(fitVals).every((v) => typeof v === 'number'),
  'parsed: ' + JSON.stringify(fitVals));
// The strong fade (64px) lives in the <=820px block; desktop keeps 28px.
check('ribbon 390 fit: strong fade rule exists at <=820px',
  injectedCss.includes('.dock-ribbon.has-more,.dock-ribbon.more{-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 64px),transparent 100%)'));
const fitContainer = new El('div');
fitContainer.dataset = {};
const fitApi = Editor.mount(fitContainer, { locale: 'id', fileName: 'fit390.docx' });
const fitRibbon = fitContainer.querySelector('.dock-ribbon');
const fitTabs = fitContainer.querySelector('.dock-tabs');
fitRibbon.clientWidth = 364;
fitTabs.clientWidth = 364;
function fitRowWidth(row, v) {
  let w = 0;
  let n = 0;
  row.childNodes.forEach((ch) => {
    if (ch.nodeType !== 1) return;
    n++;
    if (ch.className.indexOf('dock-stylechip') !== -1) {
      w += 80; // style chip: 62px min-width + padding + border (border-box)
    } else if (ch.tagName === 'SELECT') {
      w += ch.className.indexOf('font') !== -1 ? v.fontSel : v.sizeSel;
    } else if (ch.className.indexOf('wide') !== -1) {
      w += v.wideBtn;
    } else {
      w += v.btn;
    }
  });
  return w + Math.max(0, n - 1) * v.gap;
}
function fitGroupWidth(groupEl, v) {
  let widest = 0;
  groupEl.querySelectorAll('.dock-grow').forEach((row) => {
    widest = Math.max(widest, fitRowWidth(row, v));
  });
  // Border-box group: content + padding + border, capped at max-width.
  return Math.min(widest + v.gpad * 2 + 1, v.gmax);
}
function fitGroupByLabel(panelEl, label) {
  const groups = panelEl.querySelectorAll('.dock-group');
  for (const g of groups) {
    const lab = g.querySelector('.dock-glabel');
    if (lab && lab.textContent === label) return g;
  }
  return null;
}
const homePanel = fitContainer.querySelector('.dock-panel[data-panel="home"]');
const clipGroup = fitGroupByLabel(homePanel, 'Papan Klip');
const fontGroup = fitGroupByLabel(homePanel, 'Font');
const fitOk = clipGroup && fontGroup && Object.values(fitVals).every((v) => typeof v === 'number');
let clipW = 0;
let fontW = 0;
if (fitOk) {
  clipW = fitGroupWidth(clipGroup, fitVals);
  fontW = fitGroupWidth(fontGroup, fitVals);
}
check('ribbon 390 fit: Clipboard + Font groups fit the 364px ribbon',
  fitOk && clipW + fontW <= 364,
  'clipboard=' + clipW + 'px font=' + fontW + 'px total=' + (clipW + fontW) + 'px');
// Tabs: conservative text width, 6.5px/char at 12px (real Segoe UI averages
// ~5.5px/char for these labels). File tab carries a 6px right margin;
// the strip has 4px padding each side.
let tabTotal = 0;
if (fitOk) {
  const tabEls = fitTabs.querySelectorAll('.dock-tab');
  tabEls.forEach((tab, i) => {
    tabTotal += Math.ceil(tab.textContent.length * 6.5) + fitVals.tabPad * 2;
    if (i > 0) tabTotal += 1; // strip gap
  });
  tabTotal += 6 + 4 * 2; // File margin + strip padding
}
check('ribbon 390 fit: all tabs fit the 364px strip',
  fitOk && tabTotal <= 364, 'tabs=' + tabTotal + 'px');
// Every other tab is narrower than Home; its first group must be fully
// visible too, and a tab whose whole panel fits must show it all.
let allTabsOk = true;
const tabReport = [];
for (const key of ['file', 'home', 'insert', 'layout', 'review', 'help']) {
  const panel = fitContainer.querySelector('.dock-panel[data-panel="' + key + '"]');
  if (!panel) { allTabsOk = false; tabReport.push(key + ':no-panel'); continue; }
  const groups = panel.querySelectorAll('.dock-group');
  let total = 0;
  let first = 0;
  groups.forEach((g, i) => {
    const w = fitGroupWidth(g, fitVals);
    total += w;
    if (i === 0) first = w;
  });
  if (!(total <= 364 || first <= 364)) allTabsOk = false;
  tabReport.push(key + ':' + total + 'px');
}
check('ribbon 390 fit: every tab shows its first group fully (whole panel when it fits)',
  fitOk && allTabsOk, tabReport.join(' '));
// The scroll cue: a chevron pinned to the ribbon's right edge.
const cueBtn = fitContainer.querySelector('.dock-ribbon-more');
check('ribbon 390 fit: scroll cue button exists in the editor', !!cueBtn);
if (cueBtn) {
  fitRibbon.scrollWidth = 1161;
  fitRibbon.clientWidth = 364;
  fitRibbon.scrollLeft = 0;
  fitRibbon.offsetTop = 86;
  fitRibbon.offsetHeight = 110;
  fitApi.updateRibbonFade();
  check('ribbon 390 fit: cue shows while groups hide off-screen',
    cueBtn.classList.contains('on'), 'on=' + cueBtn.classList.contains('on'));
  check('ribbon 390 fit: cue is centred on the ribbon',
    cueBtn.style.top === '127px', 'top=' + cueBtn.style.top);
  const before = fitRibbon.scrollLeft;
  cueBtn.dispatchEvent({ type: 'click' });
  check('ribbon 390 fit: clicking the cue scrolls the ribbon',
    fitRibbon.scrollLeft > before, 'scrollLeft=' + fitRibbon.scrollLeft);
  fitRibbon.scrollLeft = fitRibbon.scrollWidth - fitRibbon.clientWidth;
  fitApi.updateRibbonFade();
  check('ribbon 390 fit: cue hides at the end of the scroll',
    !cueBtn.classList.contains('on'));
  fitRibbon.clientWidth = 1200;
  fitRibbon.scrollWidth = 1161;
  fitRibbon.scrollLeft = 0;
  fitApi.updateRibbonFade();
  check('ribbon 390 fit: cue stays hidden on a wide ribbon',
    !cueBtn.classList.contains('on'));
}

// --- responsive: 44px touch targets at ≤820px --------------------------------
// Seam: the injected CSS. Buttons and text controls get a 44px minimum in
// the mobile media query; the dense picker grids (colour swatches, table
// cells) get a smaller bump instead — 44px cells would make the 8×8 table
// picker wider than a 390px viewport. Exception: the ribbon itself
// compresses at <=480px (26px buttons, narrower selects) so Clipboard +
// Font fit a 390px viewport — see the "ribbon 390 fit" checks below;
// the 44px rule still governs the titlebar, dialogs and pickers there.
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

// --- fit-to-width: a narrow canvas scales the page down on load ------------
const containerW2 = new El('div');
containerW2.dataset = {};
const apiW2 = Editor.mount(containerW2, { locale: 'en', fileName: 'fit.docx' });
const canvasW2 = containerW2.querySelector('.dock-canvas');
canvasW2.clientWidth = 350; // a phone-width editor: Letter page (816px) cannot fit at 100%
canvasW2.scrollWidth = 855; // layout width of the scaled pages wrapper: (100/0.41)% of 350
apiW2.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Halaman sempit.' }] }));
const pagesW2 = containerW2.querySelector('.dock-pages');
const zoomPctW2 = containerW2.querySelector('.dock-zoom .item');
check('fit-to-width: narrow canvas scales the page down on load',
  /^scale\(0\.4\d*\)$/.test(pagesW2.style.transform || ''),
  pagesW2.style.transform || 'no transform');
check('fit-to-width: canvas is centred on the fitted page (not shifted right)',
  canvasW2.scrollLeft === (canvasW2.scrollWidth - canvasW2.clientWidth) / 2,
  `scrollLeft=${canvasW2.scrollLeft}`);
check('fit-to-width: zoom label shows the fitted percentage',
  zoomPctW2 && zoomPctW2.textContent === '41%',
  zoomPctW2 ? zoomPctW2.textContent : 'no zoom label');
check('fit-to-width: manual zoom is not overridden by a refit',
  (() => { apiW2.setZoom(1); apiW2.fitZoom(); return (pagesW2.style.transform || '') === ''; })(),
  pagesW2.style.transform || 'no transform');

// --- fit-to-width: wide canvas stays 100%, refit follows a resize -----------
const containerW3 = new El('div');
containerW3.dataset = {};
const apiW3 = Editor.mount(containerW3, { locale: 'en', fileName: 'fit3.docx' });
const canvasW3 = containerW3.querySelector('.dock-canvas');
canvasW3.clientWidth = 1200;
apiW3.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Lebar dulu.' }] }));
const pagesW3 = containerW3.querySelector('.dock-pages');
check('fit-to-width: wide canvas keeps zoom 100%',
  (pagesW3.style.transform || '') === '', pagesW3.style.transform || 'no transform');
canvasW3.clientWidth = 350;
canvasW3.scrollWidth = 855;
apiW3.fitZoom();
check('fit-to-width: refit after narrowing re-applies the fit',
  /^scale\(0\.4\d*\)$/.test(pagesW3.style.transform || ''),
  pagesW3.style.transform || 'no transform');
check('fit-to-width: refit centres the canvas on the fitted page',
  canvasW3.scrollLeft === (canvasW3.scrollWidth - canvasW3.clientWidth) / 2,
  `scrollLeft=${canvasW3.scrollLeft}`);

// --- fit-to-width: unmeasurable canvas (no layout) keeps zoom 100% ----------
const container4 = new El('div');
container4.dataset = {};
const api4 = Editor.mount(container4, { locale: 'en', fileName: 'fit4.docx' });
api4.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Tanpa ukuran.' }] }));
const pages4 = container4.querySelector('.dock-pages');
check('fit-to-width: unmeasurable canvas keeps zoom 100%',
  (pages4.style.transform || '') === '', pages4.style.transform || 'no transform');

// --- ribbon scroll fade: clipped ribbon groups advertise the scroll --------
const editorSrcText = fs.readFileSync(path.join(ROOT, 'editor', 'dock-anything.js'), 'utf8');
check('ribbon fade: CSS masks the ribbon right edge when more groups hide off-screen',
  editorSrcText.includes('.dock-ribbon.more') && editorSrcText.includes('mask-image'),
  'mask rule ' + (editorSrcText.includes('.dock-ribbon.more') ? 'present' : 'missing'));
check('ribbon fade: scroll/resize updates the fade class',
  typeof api.updateRibbonFade === 'function', 'typeof updateRibbonFade: ' + typeof api.updateRibbonFade);
if (typeof api.updateRibbonFade === 'function') {
  const container5 = new El('div');
  container5.dataset = {};
  const api5 = Editor.mount(container5, { locale: 'en', fileName: 'fade.docx' });
  const ribbon5 = container5.querySelector('.dock-ribbon');
  ribbon5.scrollWidth = 800; ribbon5.clientWidth = 350; ribbon5.scrollLeft = 0;
  api5.updateRibbonFade();
  check('ribbon fade: fade shows while more groups hide off-screen',
    ribbon5.classList.contains('more'), 'more=' + ribbon5.classList.contains('more'));
  ribbon5.scrollLeft = 450; // scrolled to the end: nothing more to the right
  api5.updateRibbonFade();
  check('ribbon fade: fade clears at the end of the scroll',
    !ribbon5.classList.contains('more'), 'more=' + ribbon5.classList.contains('more'));
}

// --- resize: narrowing the window refits; destroy removes the listener -----
const container6 = new El('div');
container6.dataset = {};
const api6 = Editor.mount(container6, { locale: 'en', fileName: 'resize.docx' });
const canvas6 = container6.querySelector('.dock-canvas');
canvas6.clientWidth = 1200;
api6.loadDoc(BLOCKS.build({ blocks: [{ type: 'paragraph', text: 'Resize.' }] }));
const pages6 = container6.querySelector('.dock-pages');
check('resize: wide canvas keeps zoom 100%',
  (pages6.style.transform || '') === '', pages6.style.transform || 'no transform');
canvas6.clientWidth = 350;
canvas6.scrollWidth = 855;
globalThis.dispatchEvent(new Event('resize'));
check('resize: narrowing the window refits the page without an explicit call',
  /^scale\(0\.4\d*\)$/.test(pages6.style.transform || ''),
  pages6.style.transform || 'no transform');
api6.destroy();
canvas6.clientWidth = 1200;
globalThis.dispatchEvent(new Event('resize'));
check('resize: destroyed editor no longer refits (listener removed)',
  /^scale\(0\.4\d*\)$/.test(pages6.style.transform || ''),
  pages6.style.transform || 'no transform');

const failed = results.filter((r) => !r.ok);
console.log(`=== EDITOR: ${results.length - failed.length}/${results.length} passed ===`);
process.exit(failed.length ? 1 : 0);
