/*
 * Embed test (ticket #16, Fase 7): the one-line embed packages the existing
 * editor — dist/dock-anything.embed.js + <dock-anything-editor> + iframe
 * mode + `dock embed` — and a one-line embed in an empty page mounts the
 * editor against the live server.
 *
 * Seams under test, highest first:
 *   - CLI `dock embed` (bin/dock.js): snippet + iframe snippet + URL/token,
 *     same helpers the component uses, so the two can never drift.
 *   - Web component (editor/embed.js): mounts an iframe at the editor URL
 *     in a DOM shim (the component needs a browser; the shim stands in for
 *     one — real-browser painting is covered by the #22 screenshots).
 *   - HTTP (server/http.js): the bundle + the editor page + GET /doc?file=
 *     are served live; the iframe src from the component is fetched for real.
 *
 * Run: node tests/embed.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = 4261;
const BASE = `http://127.0.0.1:${PORT}`;
const require = createRequire(import.meta.url);
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/* --- Minimal DOM shim: just enough for the custom element to mount. --- */
class FakeElement {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this._tag = String(tag || 'div').toLowerCase();
    this._attrs = {};
    this.style = {};
    this.shadowRoot = null;
    this._children = [];
  }
  setAttribute(n, v) { this._attrs[n] = String(v); }
  getAttribute(n) { return n in this._attrs ? this._attrs[n] : null; }
  hasAttribute(n) { return n in this._attrs; }
  attachShadow() {
    const root = {
      _children: [],
      appendChild: function (el) { this._children.push(el); return el; },
      querySelector: function (sel) {
        return this._children.find((c) => c._tag === sel) || null;
      },
    };
    this.shadowRoot = root;
    return root;
  }
}

const registry = {};
globalThis.document = {
  currentScript: null,
  createElement: (tag) => new FakeElement(tag),
};
globalThis.location = { origin: BASE };
globalThis.customElements = {
  define: (name, ctor) => { registry[name] = ctor; },
  get: (name) => registry[name] || undefined,
};
globalThis.HTMLElement = FakeElement;

// The embed source registers itself on load (browser) and exports its
// helpers under CJS — require AFTER the shim is installed.
const EMBED = require('../editor/embed.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-embed-'));
fs.copyFileSync(path.join(ROOT, 'demo', 'sample.docx'), path.join(tmp, 'kontrak.docx'));
let srv;

before(async () => {
  srv = spawn(process.execPath, [path.join(ROOT, 'server', 'http.js'), String(PORT)],
    { stdio: 'ignore', cwd: tmp, env: { ...process.env } });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/v1/health'); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('server did not start');
});

after(() => { if (srv) srv.kill(); });

test('build:embed produces the committed bundle', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-embed.cjs')], { encoding: 'utf8' });
  assert.match(out, /dist\/dock-anything\.embed\.js/);
  const bundle = fs.readFileSync(path.join(ROOT, 'dist', 'dock-anything.embed.js'), 'utf8');
  assert.ok(bundle.includes('dock-anything-editor'), 'bundle defines the element');
  assert.ok(bundle.includes('DockAnythingEmbed'), 'bundle exposes the helper');
  assert.ok(bundle.includes("var VERSION = '" + pkg.version + "'"), 'bundle carries the package version');
  assert.ok(bundle.includes("CE.define(TAG, El)"), 'bundle registers the element');
});

test('helpers: editorUrl/snippet/iframeSnippet agree', () => {
  assert.equal(EMBED.editorUrl('http://127.0.0.1:8000/', {}), 'http://127.0.0.1:8000/');
  assert.equal(
    EMBED.editorUrl('http://127.0.0.1:8000', { file: 'kontrak saya.docx', key: 'dk_x' }),
    'http://127.0.0.1:8000/?file=kontrak%20saya.docx&key=dk_x');
  const one = EMBED.snippet({ api: BASE, file: 'kontrak.docx', key: 'dk_x' });
  assert.equal(one.split('\n').length, 1, 'the snippet is one line');
  assert.ok(one.includes('<script src="' + BASE + '/dock-anything.embed.js"></script>'));
  assert.ok(one.includes('<dock-anything-editor api="' + BASE + '" file="kontrak.docx" key="dk_x"></dock-anything-editor>'));
  const frame = EMBED.iframeSnippet({ api: BASE, file: 'kontrak.docx', key: 'dk_x' });
  assert.ok(frame.includes('<iframe src="' + BASE + '/?file=kontrak.docx&amp;key=dk_x"'));
  assert.ok(frame.includes('width="100%" height="600"'));
});

test('component: mounts an isolated iframe at the editor URL', () => {
  const Ctor = registry['dock-anything-editor'];
  assert.ok(Ctor, 'element registered');
  const el = new Ctor();
  el.setAttribute('api', BASE);
  el.setAttribute('file', 'kontrak.docx');
  el.setAttribute('key', 'dk_x');
  el.connectedCallback();
  assert.equal(el.getAttribute('data-dock-embed'), 'mounted');
  const frame = el.shadowRoot.querySelector('iframe');
  assert.ok(frame, 'an iframe is mounted in the shadow DOM');
  assert.equal(frame.getAttribute('src'), BASE + '/?file=kontrak.docx&key=dk_x');
  assert.equal(frame.style.width, '100%');
  assert.equal(frame.style.height, '600px');
  // Changing an attribute re-points the iframe (no second mount).
  el.setAttribute('file', 'lain.docx');
  el.attributeChangedCallback('file', 'kontrak.docx', 'lain.docx');
  assert.equal(el.shadowRoot.querySelector('iframe').getAttribute('src'), BASE + '/?file=lain.docx&key=dk_x');
  assert.equal(el.shadowRoot._children.length, 1, 'still one iframe');
});

test('component: defaults to the page origin when no api is given', () => {
  const Ctor = registry['dock-anything-editor'];
  const el = new Ctor();
  el.connectedCallback();
  assert.equal(el.shadowRoot.querySelector('iframe').getAttribute('src'), BASE + '/');
});

test('http: bundle + editor page + /doc?file= are served live', async () => {
  const bundle = await fetch(BASE + '/dock-anything.embed.js');
  assert.equal(bundle.status, 200);
  assert.match(await bundle.text(), /dock-anything-editor/);
  const page = await fetch(BASE + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /data-dock-anything/);
  const doc = await fetch(BASE + '/doc?file=kontrak.docx');
  assert.equal(doc.status, 200);
  assert.equal(doc.headers.get('content-type').split(';')[0],
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const bytes = Buffer.from(await doc.arrayBuffer());
  assert.ok(bytes.equals(fs.readFileSync(path.join(tmp, 'kontrak.docx'))), 'the named document is served');
  const escape = await fetch(BASE + '/doc?file=../secret.docx');
  assert.equal(escape.status, 400);
  const missing = await fetch(BASE + '/doc?file=tidak-ada.docx');
  assert.equal(missing.status, 404);
});

test('one-line embed in an empty page mounts the editor (live)', async () => {
  // The empty host page: nothing but the snippet `dock embed` generates.
  const snippet = EMBED.snippet({ api: BASE, file: 'kontrak.docx' });
  const page = '<!doctype html><html><head><meta charset="utf-8"></head><body>' + snippet + '</body></html>';
  fs.writeFileSync(path.join(tmp, 'host.html'), page);
  assert.equal(snippet.split('\n').length, 1);
  // Mount exactly what the snippet declares, then fetch the iframe src.
  const Ctor = registry['dock-anything-editor'];
  const el = new Ctor();
  el.setAttribute('api', BASE);
  el.setAttribute('file', 'kontrak.docx');
  el.connectedCallback();
  const src = el.shadowRoot.querySelector('iframe').getAttribute('src');
  assert.equal(src, BASE + '/?file=kontrak.docx');
  const res = await fetch(src);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /data-dock-anything/);
  // The editor page is static HTML: ?file=/?key= are honoured by its
  // inline script, which runs in the browser before the editor scans
  // [data-dock-anything]. Run that exact script against a fake document
  // and location to prove the rewrite logic works.
  const inline = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(inline, 'the editor page carries the ?file= inline script');
  const attrs = {};
  const fakeEl = { setAttribute: (n, v) => { attrs[n] = v; } };
  const runInline = new Function('document', 'location', inline[1]);
  runInline({ getElementById: () => fakeEl }, { search: '?file=kontrak.docx&key=dk_x' });
  assert.equal(attrs['data-src'], '/doc?file=kontrak.docx');
  assert.equal(attrs['data-file-name'], 'kontrak.docx');
  assert.equal(attrs['data-api-key'], 'dk_x');
});

test('cli: dock embed prints snippet + iframe + URL', () => {
  const run = (...args) => execFileSync(process.execPath,
    [path.join(ROOT, 'bin', 'dock.js'), 'embed', ...args], { encoding: 'utf8' });
  const out = run('--api', BASE, '--file', 'kontrak.docx', '--key', 'dk_x');
  assert.ok(out.includes('<script src="' + BASE + '/dock-anything.embed.js"></script>'));
  assert.ok(out.includes('<dock-anything-editor api="' + BASE + '" file="kontrak.docx" key="dk_x">'));
  assert.ok(out.includes('<iframe src="' + BASE + '/?file=kontrak.docx&amp;key=dk_x"'));
  assert.ok(out.includes('editor URL: ' + BASE + '/?file=kontrak.docx&key=dk_x'));
  const json = JSON.parse(run('--api', BASE, '--file', 'kontrak.docx', '--json'));
  assert.equal(json.snippet, EMBED.snippet({ api: BASE, file: 'kontrak.docx' }));
  assert.equal(json.iframe, EMBED.iframeSnippet({ api: BASE, file: 'kontrak.docx' }));
  assert.equal(json.url, BASE + '/?file=kontrak.docx');
  const outFile = path.join(tmp, 'snippet.html');
  run('--api', BASE, '--out', outFile);
  const written = fs.readFileSync(outFile, 'utf8');
  assert.ok(written.includes('<dock-anything-editor api="' + BASE + '">'));
  assert.ok(written.includes('<iframe src="' + BASE + '/"'));
});
