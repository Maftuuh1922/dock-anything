/*
 * DockAnything — browser editor widget (own renderer, own engine).
 *
 * Renders the DOCX model into editable DOM, provides a toolbar, and saves the
 * edited document back to your backend as raw DOCX bytes.
 *
 * Usage:
 *   <div id="editor" data-dock-anything
 *        data-src="/doc" data-save-url="/save" style="height:80vh"></div>
 *   <script src="engine/zip.js"></script>
 *   <script src="engine/xml.js"></script>
 *   <script src="engine/docx.js"></script>
 *   <script src="engine/ops.js"></script>
 *   <script src="editor/dock-anything.js"></script>
 *
 * Events (bubbles): dock:ready, dock:save, dock:error, dock:change
 * Attributes: data-dock-state="loading|ready|error", data-dock-save="idle|saving|saved|error"
 */
(function () {
  'use strict';

  var DK = globalThis.DockAnything;
  if (!DK) throw new Error('DockAnything engine not loaded (engine/*.js first)');

  var i18n = {
    en: { bold: 'Bold', italic: 'Italic', under: 'Underline', strike: 'Strikethrough',
      save: 'Save', download: 'Download', open: 'Open', loading: 'Loading…',
      saved: 'Saved', failed: 'Failed', engineError: 'Failed to load document' },
    id: { bold: 'Tebal', italic: 'Miring', under: 'Garis bawah', strike: 'Coret',
      save: 'Simpan', download: 'Unduh', open: 'Buka', loading: 'Memuat…',
      saved: 'Tersimpan', failed: 'Gagal', engineError: 'Gagal memuat dokumen' },
  };

  var cssInjected = false;
  function injectCss() {
    if (cssInjected) return;
    cssInjected = true;
    var css = [
      '.dock{--dk-bg:#fff;--dk-fg:#1f2328;--dk-muted:#57606a;--dk-border:#d0d7de;--dk-accent:#1f6feb;display:flex;flex-direction:column;border:1px solid var(--dk-border);border-radius:8px;overflow:hidden;background:var(--dk-bg);color:var(--dk-fg);font:14px/1.5 system-ui,sans-serif}',
      '.dock-bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px;border-bottom:1px solid var(--dk-border)}',
      '.dock-btn{border:1px solid var(--dk-border);background:var(--dk-bg);color:var(--dk-fg);border-radius:6px;padding:5px 10px;font:inherit;cursor:pointer}',
      '.dock-btn:hover:not(:disabled){border-color:var(--dk-accent);color:var(--dk-accent)}',
      '.dock-btn:disabled{opacity:.45;cursor:not-allowed}',
      '.dock-btn[aria-pressed="true"]{background:var(--dk-accent);border-color:var(--dk-accent);color:#fff}',
      '.dock-sep{width:1px;height:20px;background:var(--dk-border);margin:0 2px}',
      '.dock-status{font-size:12px;color:var(--dk-muted);margin-left:auto}',
      '.dock-page{flex:1;overflow:auto;padding:32px 40px;background:#f6f8fa}',
      '.dock-sheet{max-width:800px;margin:0 auto;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.12);padding:64px 72px;min-height:1000px}',
      '.dock-p{margin:0 0 10px;min-height:1.2em;white-space:pre-wrap;word-wrap:break-word}',
      '.dock-p[data-style^="Heading"]{font-weight:700;font-size:1.5em;margin-top:.8em}',
      '.dock-p[data-style="Title"]{font-weight:700;font-size:2em}',
      '.dock-p[data-jc="center"]{text-align:center}',
      '.dock-p[data-jc="right"]{text-align:right}',
      '.dock-p[data-jc="both"]{text-align:justify}',
      '.dock-table{border-collapse:collapse;margin:12px 0;width:100%}',
      '.dock-td{border:1px solid #c9ced6;padding:6px 8px;vertical-align:top}',
      '.dock-td .dock-p:last-child{margin-bottom:0}',
      '.dock-ins{background:#d8f5d8;text-decoration:underline;text-decoration-color:#2da44e}',
      '.dock-del{background:#ffe3e3;text-decoration:line-through;text-decoration-color:#cf222e}',
      '.dock-placeholder{color:var(--dk-muted);padding:40px;text-align:center}',
    ].join('');
    var s = document.createElement('style');
    s.id = 'dock-style';
    s.textContent = css;
    document.head.appendChild(s);
  }

  function dispatch(el, name, detail) {
    el.dispatchEvent(new CustomEvent(name, { bubbles: true, detail: detail || {} }));
  }

  // --- rendering -------------------------------------------------------------

  function renderRun(r) {
    var span = document.createElement('span');
    var text = r.text == null ? '' : String(r.text);
    if (r.bold) span.style.fontWeight = '700';
    if (r.italic) span.style.fontStyle = 'italic';
    if (r.underline) span.style.textDecoration = (span.style.textDecoration ? span.style.textDecoration + ' ' : '') + 'underline';
    if (r.strike) span.style.textDecoration = (span.style.textDecoration ? span.style.textDecoration + ' ' : '') + 'line-through';
    if (r.superscript) span.style.verticalAlign = 'super';
    if (r.subscript) span.style.verticalAlign = 'sub';
    if (r.color) span.style.color = '#' + r.color.replace(/^#/, '');
    if (r.size) span.style.fontSize = r.size + 'pt';
    if (r.highlight) span.style.background = highlightColor(r.highlight);

    var host = span;
    if (r.insAuthor) {
      var ins = document.createElement('span');
      ins.className = 'dock-ins';
      ins.title = 'Inserted by ' + r.insAuthor;
      span.appendChild(ins);
      host = ins;
    } else if (r.delAuthor) {
      var del = document.createElement('span');
      del.className = 'dock-del';
      del.title = 'Deleted by ' + r.delAuthor;
      span.appendChild(del);
      host = del;
    }
    // preserve newlines/tabs as rendered whitespace
    text.split('\n').forEach(function (seg, i) {
      if (i > 0) host.appendChild(document.createElement('br'));
      seg.split('\t').forEach(function (t, ti) {
        if (ti > 0) host.appendChild(document.createTextNode('\u00a0\u00a0\u00a0\u00a0'));
        if (t) host.appendChild(document.createTextNode(t));
      });
    });
    return span;
  }

  function highlightColor(name) {
    var map = { yellow: '#fff3cd', green: '#d8f5d8', red: '#ffe3e3', blue: '#d8e9ff',
      cyan: '#d7f5f5', magenta: '#ffd8f0', black: '#d0d7de' };
    return map[name] || (name.startsWith('#') ? name : '#' + name);
  }

  function renderParagraph(block) {
    var p = document.createElement('div');
    p.className = 'dock-p';
    p.contentEditable = 'true';
    p.dataset.blockId = block.id;
    if (block.style) p.dataset.style = block.style;
    if (block.jc) p.dataset.jc = block.jc;
    if (!block.runs.length) p.appendChild(document.createElement('br'));
    block.runs.forEach(function (r) { p.appendChild(renderRun(r)); });
    return p;
  }

  function renderTable(block) {
    var tbl = document.createElement('table');
    tbl.className = 'dock-table';
    tbl.dataset.blockId = block.id;
    block.rows.forEach(function (row) {
      var tr = document.createElement('tr');
      row.forEach(function (cell) {
        var td = document.createElement('td');
        td.className = 'dock-td';
        cell.blocks.forEach(function (b) {
          if (b.type === 'paragraph') td.appendChild(renderParagraph(b));
        });
        tr.appendChild(td);
      });
      tbl.appendChild(tr);
    });
    return tbl;
  }

  // --- DOM -> model (read edits back) ---------------------------------------

  function readParagraph(el) {
    var runs = [];
    function walk(node, fmt) {
      for (var i = 0; i < node.childNodes.length; i++) {
        var n = node.childNodes[i];
        if (n.nodeType === 3) {
          var text = n.nodeValue.replace(/\u00a0/g, ' ');
          if (text) runs.push(Object.assign({ text: text }, fmt));
          continue;
        }
        if (n.nodeType !== 1) continue;
        if (n.tagName === 'BR') { runs.push(Object.assign({ text: '\n' }, fmt)); continue; }
        var f = Object.assign({}, fmt);
        var tag = n.tagName.toLowerCase();
        if (tag === 'b' || tag === 'strong') f.bold = true;
        if (tag === 'i' || tag === 'em') f.italic = true;
        if (tag === 'u') f.underline = true;
        if (tag === 's' || tag === 'strike' || tag === 'del') f.strike = true;
        if (tag === 'sup') f.superscript = true;
        if (tag === 'sub') f.subscript = true;
        if (n.style.fontWeight === '700' || n.style.fontWeight === 'bold') f.bold = true;
        if (n.style.fontStyle === 'italic') f.italic = true;
        if (n.style.textDecoration && n.style.textDecoration.includes('underline')) f.underline = true;
        if (n.style.textDecoration && n.style.textDecoration.includes('line-through')) f.strike = true;
        if (n.style.color) f.color = n.style.color.replace(/^#/, '').toUpperCase();
        if (n.style.fontSize) f.size = parseFloat(n.style.fontSize);
        if (n.className === 'dock-ins') { f.insAuthor = n.title.replace('Inserted by ', ''); f.insDate = new Date().toISOString(); }
        if (n.className === 'dock-del') { f.delAuthor = n.title.replace('Deleted by ', ''); f.delDate = new Date().toISOString(); }
        walk(n, f);
      }
    }
    walk(el, {});
    // merge adjacent runs with identical formatting
    var merged = [];
    runs.forEach(function (r) {
      var last = merged[merged.length - 1];
      if (last && sameFmt(last, r)) last.text += r.text;
      else merged.push(r);
    });
    return merged;
  }

  function sameFmt(a, b) {
    var keys = ['bold', 'italic', 'underline', 'strike', 'superscript', 'subscript',
      'color', 'size', 'highlight', 'link', 'insAuthor', 'delAuthor'];
    return keys.every(function (k) { return (a[k] || null) === (b[k] || null); });
  }

  // --- mount -----------------------------------------------------------------

  function mount(target, options) {
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el || el.nodeType !== 1) throw new Error('DockAnything: target not found: ' + target);
    if (el.__dock) return el.__dock;
    injectCss();

    var d = el.dataset;
    var cfg = Object.assign({
      src: d.src || null,
      saveUrl: d.saveUrl || null,
      locale: d.locale || 'en',
      exportName: d.exportName || 'document',
      fileName: d.fileName || 'document.docx',
      userName: d.userName || 'DockAnything User',
    }, options || {});
    var t = i18n[cfg.locale] || i18n.en;

    el.classList.add('dock');
    el.innerHTML = '';
    el.setAttribute('data-dock-state', 'loading');

    var bar = document.createElement('div');
    bar.className = 'dock-bar';
    var page = document.createElement('div');
    page.className = 'dock-page';
    var sheet = document.createElement('div');
    sheet.className = 'dock-sheet';
    sheet.contentEditable = 'false';
    var placeholder = document.createElement('div');
    placeholder.className = 'dock-placeholder';
    placeholder.textContent = t.loading;
    sheet.appendChild(placeholder);
    page.appendChild(sheet);

    var state = { doc: null, dirty: false };

    function btn(label, title, onPress) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'dock-btn';
      b.textContent = label;
      if (title) b.title = title;
      b.disabled = true;
      // Keep the document selection alive when the toolbar is clicked —
      // otherwise focusing the button collapses the range and formatting
      // has nothing to apply to.
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', onPress);
      bar.appendChild(b);
      return b;
    }

    var status = document.createElement('span');
    status.className = 'dock-status';

    function setStatus(text, kind) {
      status.textContent = text || '';
      status.style.color = kind === 'error' ? '#cf222e' : kind === 'ok' ? '#1a7f37' : '';
    }

    // toolbar: read current selection formatting from the model paragraph
    function currentParagraph() {
      var sel = window.getSelection();
      if (!sel || !sel.anchorNode) return null;
      var node = sel.anchorNode;
      while (node && node !== sheet) {
        if (node.nodeType === 1 && node.dataset && node.dataset.blockId &&
            node.classList.contains('dock-p')) return node;
        node = node.parentNode;
      }
      return null;
    }

    function toggle(fmtKey, value) {
      var p = currentParagraph();
      if (!p) return;
      flush(); // capture pending DOM edits into model first
      var block = findBlock(state.doc, p.dataset.blockId);
      if (!block) return;
      var range = window.getSelection().getRangeAt(0);
      var offsets = offsetsInParagraph(p, range);
      if (!offsets) return;
      var current = block.runs.slice(
        charToRunIndex(block, offsets[0]), charToRunIndex(block, offsets[1]) + 1)
        .some(function (r) { return r[fmtKey]; });
      DK.ops.formatRange(block, offsets[0], offsets[1],
        current ? Object.assign({}, { [fmtKey]: null }) : { [fmtKey]: value === undefined ? true : value });
      rerender();
      dispatch(el, 'dock:change', { reason: 'format' });
    }

    function charToRunIndex(block, charOffset) {
      var acc = 0;
      for (var i = 0; i < block.runs.length; i++) {
        acc += (block.runs[i].text || '').length;
        if (charOffset < acc) return i;
      }
      return Math.max(0, block.runs.length - 1);
    }

    function offsetsInParagraph(pEl, range) {
      var pre = range.cloneRange();
      pre.selectNodeContents(pEl);
      pre.setEnd(range.startContainer, range.startOffset);
      var start = pre.toString().length;
      var end = start + range.toString().length;
      if (start === end) return null;
      return [start, end];
    }

    function findBlock(doc, id) {
      var found = null;
      function walk(blocks) {
        for (var i = 0; i < blocks.length; i++) {
          var b = blocks[i];
          if (b.id === id) { found = b; return; }
          if (b.type === 'table') {
            for (var r = 0; r < b.rows.length; r++) {
              for (var c = 0; c < b.rows[r].length; c++) walk(b.rows[r][c].blocks);
            }
          }
        }
      }
      walk(doc.blocks);
      return found;
    }

    function rerender() {
      sheet.innerHTML = '';
      state.doc.blocks.forEach(function (b) {
        sheet.appendChild(b.type === 'table' ? renderTable(b) : renderParagraph(b));
      });
      sheet.contentEditable = 'false';
      // re-enable editing on paragraphs only
      sheet.querySelectorAll('.dock-p').forEach(function (p) { p.contentEditable = 'true'; });
    }

    function flush() {
      if (!state.doc) return;
      sheet.querySelectorAll('.dock-p').forEach(function (p) {
        var block = findBlock(state.doc, p.dataset.blockId);
        if (block) block.runs = readParagraph(p);
      });
    }

    // toolbar buttons
    btn('B', t.bold, function () { toggle('bold'); }).addEventListener('click', function (e) {
      e.currentTarget.setAttribute('aria-pressed', String(!e.currentTarget.getAttribute('aria-pressed') || e.currentTarget.getAttribute('aria-pressed') === 'false'));
    });
    btn('I', t.italic, function () { toggle('italic'); });
    btn('U', t.under, function () { toggle('underline'); });
    btn('S', t.strike, function () { toggle('strike'); });
    var sep = document.createElement('span');
    sep.className = 'dock-sep';
    bar.appendChild(sep);

    var openInput = document.createElement('input');
    openInput.type = 'file';
    openInput.accept = '.docx';
    openInput.hidden = true;
    var openBtn = btn(t.open, t.open, function () { openInput.click(); });
    openInput.addEventListener('change', function () {
      if (openInput.files && openInput.files[0]) {
        var f = openInput.files[0];
        f.arrayBuffer().then(function (buf) { return DK.docx.parseDocx(new Uint8Array(buf)); })
          .then(function (doc) { state.doc = doc; state.dirty = false; rerender(); dispatch(el, 'dock:open', { name: f.name }); })
          .catch(function (err) { setStatus(t.failed + ': ' + err.message, 'error'); dispatch(el, 'dock:error', { phase: 'open', error: err }); });
      }
      openInput.value = '';
    });
    bar.appendChild(openInput);

    var saveBtn = btn(t.save, t.save, function () {
      if (!state.doc || !cfg.saveUrl) return;
      flush();
      setStatus('…');
      el.setAttribute('data-dock-save', 'saving');
      saveBtn.disabled = true;
      DK.docx.serializeDocx(state.doc).then(function (bytes) {
        return fetch(cfg.saveUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'X-Filename': cfg.fileName,
          },
          credentials: 'same-origin',
          body: bytes,
        });
      }).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json().catch(function () { return {}; });
      }).then(function (json) {
        state.dirty = false;
        el.setAttribute('data-dock-save', 'saved');
        setStatus(t.saved, 'ok');
        dispatch(el, 'dock:save', { response: json });
      }).catch(function (err) {
        el.setAttribute('data-dock-save', 'error');
        setStatus(t.failed + ': ' + err.message, 'error');
        dispatch(el, 'dock:error', { phase: 'save', error: err });
      }).finally(function () { saveBtn.disabled = false; });
    });

    var dlBtn = btn(t.download, t.download, function () {
      if (!state.doc) return;
      flush();
      setStatus('…');
      DK.docx.serializeDocx(state.doc).then(function (bytes) {
        var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = cfg.fileName.replace(/\.docx$/i, '') + '.docx';
        a.click();
        URL.revokeObjectURL(a.href);
        setStatus(t.saved, 'ok');
        dispatch(el, 'dock:download', {});
      }).catch(function (err) {
        setStatus(t.failed + ': ' + err.message, 'error');
        dispatch(el, 'dock:error', { phase: 'download', error: err });
      });
    });

    bar.appendChild(status);
    el.appendChild(bar);
    el.appendChild(page);

    // mark dirty on edits
    sheet.addEventListener('input', function () {
      state.dirty = true;
      el.setAttribute('data-dock-dirty', 'true');
      dispatch(el, 'dock:change', { reason: 'input' });
    });

    var api = {
      config: cfg,
      get document() { return state.doc; },
      get dirty() { return state.dirty; },
      save: function () { saveBtn.click(); },
      download: function () { dlBtn.click(); },
      reload: function () { return load(); },
      destroy: function () {
        delete el.__dock;
        el.innerHTML = '';
        el.removeAttribute('data-dock-state');
      },
    };
    el.__dock = api;

    function load() {
      el.setAttribute('data-dock-state', 'loading');
      if (!cfg.src) {
        // blank document
        state.doc = { blocks: [{ type: 'paragraph', id: 'p0', runs: [], inlines: [] }], sectPr: null, rootAttrs: null, entries: new Map() };
        rerender();
        el.setAttribute('data-dock-state', 'ready');
        dispatch(el, 'dock:ready', { dock: api });
        return Promise.resolve();
      }
      return fetch(cfg.src, { credentials: 'same-origin' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status + ' loading ' + cfg.src);
          return res.arrayBuffer();
        })
        .then(function (buf) { return DK.docx.parseDocx(new Uint8Array(buf)); })
        .then(function (doc) {
          state.doc = doc;
          state.dirty = false;
          if (placeholder.parentNode) placeholder.parentNode.removeChild(placeholder);
          sheet.contentEditable = 'false';
          rerender();
          bar.querySelectorAll('.dock-btn').forEach(function (b) { b.disabled = false; });
          el.setAttribute('data-dock-state', 'ready');
          setStatus('');
          dispatch(el, 'dock:ready', { dock: api });
        })
        .catch(function (err) {
          el.setAttribute('data-dock-state', 'error');
          placeholder.textContent = t.engineError + ' (' + err.message + ')';
          dispatch(el, 'dock:error', { phase: 'load', error: err });
        });
    }

    load();
    return api;
  }

  function scan(root) {
    var nodes = (root || document).querySelectorAll('[data-dock-anything]');
    var mounted = [];
    nodes.forEach(function (n) {
      try { mounted.push(mount(n)); } catch (e) { console.error(e); }
    });
    return mounted;
  }

  globalThis.DockAnythingEditor = { mount: mount, scan: scan, i18n: i18n };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { scan(); });
  } else {
    scan();
  }
})();
