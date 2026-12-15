/*! DockAnything embed v2.1.1 — one-line editor for your SaaS.
 *  <script src="<your-server>/dock-anything.embed.js"></script>
 *  <dock-anything-editor api="<your-server>" file="kontrak.docx"></dock-anything-editor>
 *  Docs: docs/embed.md — built by scripts/build-embed.cjs from editor/embed.js.
 */
/*
 * DockAnything embed — one-line editor for other people's SaaS (ticket #16, Fase 7).
 *
 * This file IS the bundle: `node scripts/build-embed.cjs` copies it to
 * dist/dock-anything.embed.js with a banner. Zero dependencies, no imports.
 *
 * Two modes, both packaging the EXISTING editor (demo/index.html served by
 * server/http.js) — never a second editor:
 *
 *   1. Web component (declarative mount):
 *        <script src="https://your-dock-server/dock-anything.embed.js"></script>
 *        <dock-anything-editor api="https://your-dock-server" file="kontrak.docx"></dock-anything-editor>
 *
 *   2. Iframe mode (raw HTML, no component — same isolation):
 *        <iframe src="https://your-dock-server/?file=kontrak.docx" width="100%" height="600" frameborder="0"></iframe>
 *
 * The component mounts the editor inside a same-origin iframe in its shadow
 * DOM. That is deliberate: the iframe is what isolates the editor from the
 * host page's CSS/JS, and the editor itself assumes a full document context
 * (it scans [data-dock-anything] on DOMContentLoaded), so inline mounting
 * would be a second, fragile editor. The component is a declarative wrapper
 * around the isolated iframe — one line in the host page, same editor inside.
 *
 * Attributes: api (server base URL; default: the origin this bundle was
 * loaded from, else the page origin, else http://127.0.0.1:8000), file
 * (workspace-relative document, forwarded as ?file= — the demo page loads
 * it via GET /doc?file=), key (tenant API key, forwarded as ?key=; enforced
 * by the server once tenant keys exist — ticket #17), width, height.
 *
 * `dock embed` (bin/dock.js) generates both snippets; the helpers below are
 * the same code the CLI uses, so the snippet can never drift from the
 * component: snippet() and iframeSnippet() build exactly what the element
 * renders.
 */
(function (global) {
  'use strict';

  var VERSION = '2.1.1';
  var DEFAULT_API = 'http://127.0.0.1:8000';
  var TAG = 'dock-anything-editor';

  function trimSlash(s) { return String(s || '').replace(/\/+$/, ''); }

  function defaultApi() {
    try {
      var cs = global.document && global.document.currentScript;
      if (cs && cs.src) {
        var u = new URL(cs.src);
        return u.origin;
      }
    } catch (e) { /* fall through */ }
    try {
      if (global.location && global.location.origin && global.location.origin !== 'null') {
        return global.location.origin;
      }
    } catch (e) { /* fall through */ }
    return DEFAULT_API;
  }

  function editorUrl(api, opts) {
    var o = opts || {};
    var base = trimSlash(api || defaultApi());
    var q = [];
    if (o.file) q.push('file=' + encodeURIComponent(o.file));
    if (o.key) q.push('key=' + encodeURIComponent(o.key));
    return base + '/' + (q.length ? '?' + q.join('&') : '');
  }

  function escAttr(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
      .replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function snippet(opts) {
    var o = opts || {};
    var api = trimSlash(o.api || defaultApi());
    var attrs = ' api="' + escAttr(api) + '"';
    if (o.file) attrs += ' file="' + escAttr(o.file) + '"';
    if (o.key) attrs += ' key="' + escAttr(o.key) + '"';
    if (o.width) attrs += ' width="' + escAttr(o.width) + '"';
    if (o.height) attrs += ' height="' + escAttr(o.height) + '"';
    return '<script src="' + escAttr(api) + '/dock-anything.embed.js"></script>' +
      '<' + TAG + attrs + '></' + TAG + '>';
  }

  function iframeSnippet(opts) {
    var o = opts || {};
    var w = o.width || '100%';
    var h = o.height || '600';
    return '<iframe src="' + escAttr(editorUrl(o.api, o)) + '" width="' + escAttr(w) +
      '" height="' + escAttr(h) + '" frameborder="0" allowfullscreen></iframe>';
  }

  var api = {
    version: VERSION,
    tag: TAG,
    defaultApi: defaultApi,
    editorUrl: editorUrl,
    snippet: snippet,
    iframeSnippet: iframeSnippet,
  };

  function cssSize(v, fallback) {
    if (v === undefined || v === null || v === '') return fallback;
    var s = String(v);
    return /^\d+$/.test(s) ? s + 'px' : s;
  }

  // Web component: a declarative wrapper around an isolated iframe.
  // A real ES class is required: calling HTMLElement.call(this) from an
  // ES5-style constructor throws "Illegal constructor" in browsers.
  function register() {
    var CE = global.customElements;
    var HE = global.HTMLElement;
    if (!CE || !HE || typeof CE.define !== 'function') return false;
    if (CE.get && CE.get(TAG)) return true;
    var El = class extends HE {
      static get observedAttributes() { return ['api', 'file', 'key', 'width', 'height', 'standalone', 'theme', 'mode', 'locale', 'src']; }

      _readOpts() {
        var self = this;
        var g = function (n) {
          var v = self.getAttribute(n);
          return v === null || v === undefined ? undefined : v;
        };
        return { api: g('api'), file: g('file'), key: g('key'), width: g('width'), height: g('height'), standalone: self.hasAttribute('standalone'), theme: g('theme'), mode: g('mode'), locale: g('locale'), src: g('src') };
      }

      _render() {
        var opts = this._readOpts();
        if (opts.standalone && global.DockAnythingEditor && typeof global.DockAnythingEditor.mount === 'function') {
          this.style.display = 'block';
          this.style.width = cssSize(opts.width, '100%');
          this.style.height = cssSize(opts.height, '640px');
          if (!this._mountedStandalone) {
            this._mountedStandalone = true;
            this._editor = global.DockAnythingEditor.mount(this, {
              standalone: true,
              src: opts.src || null,
              theme: opts.theme || 'modern',
              documentMode: opts.mode || 'editing',
              locale: opts.locale || 'en',
            });
            this.setAttribute('data-dock-embed', 'standalone');
          } else if (this._editor) {
            if (opts.theme && this._editor.setTheme) this._editor.setTheme(opts.theme);
            if (opts.mode && this._editor.setMode) this._editor.setMode(opts.mode);
          }
          return;
        }
        var src = editorUrl(opts.api, opts);
        var root = this.shadowRoot || this.attachShadow({ mode: 'open' });
        var frame = root.querySelector ? root.querySelector('iframe') : null;
        if (!frame) {
          frame = global.document.createElement('iframe');
          frame.setAttribute('frameborder', '0');
          frame.setAttribute('allowfullscreen', '');
          root.appendChild(frame);
        }
        frame.setAttribute('src', src);
        frame.setAttribute('width', opts.width || '100%');
        frame.setAttribute('height', opts.height || '600');
        frame.style.border = '0';
        frame.style.width = cssSize(opts.width, '100%');
        frame.style.height = cssSize(opts.height, '600px');
        this.setAttribute('data-dock-embed', 'mounted');
        this._frame = frame;
      }

      get editor() { return this._editor || null; }
    connectedCallback() { this._render(); }
      attributeChangedCallback() {
        if (this.shadowRoot || this._frame) this._render();
      }
    };
    CE.define(TAG, El);
    api.Element = El;
    return true;
  }

  api.register = register;
  register();

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.DockAnythingEmbed = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
