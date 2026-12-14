/*
 * DockAnything — DOCX engine (own implementation, not a wrapper).
 *
 * Parses word/document.xml into an editable block/run model, serializes it back,
 * and implements text operations. Unknown OOXML constructs are preserved as raw
 * XML so round-trips never lose content the model does not understand.
 *
 * Model:
 *   doc   = { blocks, sectPr, page, numbering, entries, rootAttrs }
 *   Block = paragraph | table | raw
 *   paragraph = { type:'paragraph', id, style, numId, ilvl, jc,
 *                 spacing:{before,after,line,lineRule}, ind:{left,right,firstLine,hanging},
 *                 shading, pageBreakBefore, pPrRaw, pAttrs, runs, inlines }
 *   table     = { type:'table', id, rows: [[cell]], tblPrRaw, tblGrid, tblAttrs,
 *                 tblExtra, trPrs, trAttrs }
 *   cell      = { tcPrRaw, tcAttrs, blocks }
 *   Run       = { text, bold, italic, underline, strike, superscript, subscript,
 *                 color, size, font, highlight, link, linkAnchor, linkAttrs,
 *                 rAttrs, sdtStack, insAuthor, insDate, insId, insExtra,
 *                 delAuthor, delDate, delId, delExtra, image,
 *                 footnoteId, commentId, fldChar, instrText }
 *   footnoteId/commentId = the w:id of the footnote / comment the run
 *     references (a marker run: text is '' and the reference is the content).
 *     fldChar/instrText = a Word field run: fldChar is 'begin'|'separate'|'end'
 *     (w:fldChar), instrText is the field instruction (w:instrText, e.g.
 *     ' PAGE ' or ' TOC \o "1-3" \h \z \u '). Fields render through their
 *     cached-result run (the text run between separate and end); Word
 *     recomputes the value on open, so the cached text may be stale.
 *   image     = { relId, target, name, alt, width, height, contentType,
 *                 floating, linked, docPrId, drawingRaw, drawingEdited }
 *               width/height are EMU (914400 per inch); target is the media
 *               part path relative to word/ (embedded) or the external URL
 *               (linked). The image bytes live in doc.entries, never in the
 *               run — undo snapshots copy blocks only, so an undone insert
 *               leaves an orphaned (harmless, unreferenced) media part.
 *   header/footer = { type, relId, part, blocks, rootAttrs, decl }
 *     type is 'default'|'first'|'even' (w:headerReference w:type), part is
 *     the part name relative to word/ (e.g. 'header1.xml'), blocks are the
 *     parsed paragraphs/tables of the w:hdr/w:ftr root. Header/footer parts
 *     are model content: editing their blocks rewrites the part on
 *     serialize; untouched parts keep their exact original bytes.
 *   footnote  = { id, blocks, raw } — id 0/1 are Word's separator and
 *     continuation separator: kept verbatim (raw), never modeled. Other
 *     footnotes are modeled blocks; runs in the body carry footnoteId to
 *     reference them.
 *   comment   = { id, author, date, initials, blocks } — one w:comment in
 *     word/comments.xml; runs in the body carry commentId, and the anchored
 *     range is marked by w:commentRangeStart/End inlines (pass-through,
 *     as before). doc.comments is [] when the document has no comments part.
 *   toc       = null | { field, entryIds } — set when the body contains
 *     table-of-contents paragraphs (style TOC1..TOC9, or a TOC field, or a
 *     content control whose gallery is "Table of Contents"). entryIds are
 *     the block ids of the TOC entry paragraphs, in order. The TOC is
 *     derived content: ops.updateToc rebuilds the entries from the
 *     document's headings; Word recomputes page numbers on open.
 *   page      = { w, h, orient, top, right, bottom, left, header, footer, cols,
 *                 headerRefs, footerRefs, sectPrExtra }
 *     headerRefs/footerRefs = [{type, relId}] from the w:sectPr
 *     headerReference/footerReference elements; sectPrExtra is the raw XML
 *     of any other sectPr children (titlePg, pgNumType, ...) so a rebuilt
 *     sectPr does not drop them.
 *
 * Fidelity rule (pass-through): parts and XML the user did not change are
 * reproduced verbatim — element attributes (w:rsid*, w14:paraId), row
 * properties, hyperlink/sdt wrappers, tracked-change ids, comment ranges,
 * XML comments. Only the edited constructs are rebuilt from the model.
 */
(function (ns) {
  'use strict';

  var X = ns.xml;
  var W = 'w:';

  var uid = 0;
  function nextId() { return 'dk' + (++uid); }

  // --- stable block identity for proof (ticket #23, ADR 0008) --------------
  //
  // dock/proof.json locks block ids at build time (dk2, dk3/r1c2), but a
  // .docx carries no block ids — on parse, fresh ids come from the counter
  // above, so PROOF.refsForBlock never matched after save/load. The anchor
  // is w14:paraId, which the fidelity work already preserves across
  // round-trips: serialize stamps one on every top-level paragraph (its
  // <w:p> attributes) and on the first row of every top-level table (its
  // <w:tr> attributes — rows carry w14:paraId in Word too), and
  // dock/proof.json carries the map anchors: { paraId: blockId }. Parse
  // restores the build-time ids from that map, so proof refs, verify
  // evidence, docToSpec and every other id-keyed lookup keep working on a
  // loaded file. The map — not the paraId value — is the source of truth:
  // a paragraph that already has a Word paraId keeps it and is recorded
  // under that value, so an anchor follows its block through a Word edit
  // (a deleted earlier paragraph shifts counter ids, never paraIds).
  // Only documents that carry proof get anchors: proof-less documents
  // serialize byte-identically to before.
  var W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';

  /** Deterministic w14:paraId value for a block id: dkN -> N as 8 hex
   *  digits ("00000002"); any other id hashes (djb2) to the same shape.
   *  Stable per id, so a re-save stamps the same value again. */
  function anchorParaId(blockId) {
    var m = /^dk(\d+)$/.exec(String(blockId || ''));
    var n;
    if (m) {
      n = parseInt(m[1], 10) % 0x100000000;
    } else {
      var s = String(blockId || ''), h = 5381;
      for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
      n = h;
    }
    return ('0000000' + n.toString(16)).slice(-8);
  }

  /** The w14:paraId value in an attribute list ([name, value] pairs), or null. */
  function paraIdOfAttrs(attrs) {
    if (!attrs) return null;
    for (var i = 0; i < attrs.length; i++) {
      if (attrs[i][0] === 'w14:paraId') return attrs[i][1];
    }
    return null;
  }

  /** An attribute list with one attribute set (replaced or appended). */
  function setAttr(attrs, name, value) {
    var out = (attrs || []).slice();
    for (var i = 0; i < out.length; i++) {
      if (out[i][0] === name) { out[i] = [name, value]; return out; }
    }
    out.push([name, value]);
    return out;
  }

  /**
   * Stamp w14:paraId anchors on the doc's top-level paragraphs and tables
   * and (re)build doc.proof.anchors = { paraId: blockId }. A paragraph
   * that already has a paraId (parsed from Word, or stamped by an earlier
   * save) keeps it. No-op for documents without proof refs — their XML
   * must not change.
   */
  function ensureAnchors(doc) {
    if (!doc.proof || !doc.proof.refs || typeof doc.proof.refs !== 'object' ||
        !Object.keys(doc.proof.refs).length) return;
    var anchors = {};
    doc.blocks.forEach(function (b) {
      if (b.type === 'paragraph') {
        var pid = paraIdOfAttrs(b.pAttrs) || anchorParaId(b.id);
        b.pAttrs = setAttr(b.pAttrs, 'w14:paraId', pid);
        anchors[pid] = b.id;
      } else if (b.type === 'table') {
        // A table has no paragraph of its own: its first row carries the
        // anchor. A rowless table cannot be anchored (nothing to attach
        // the paraId to) and keeps a fresh id on load.
        if (!b.rows || !b.rows.length) return;
        if (!b.trAttrs) b.trAttrs = [];
        while (b.trAttrs.length < b.rows.length) b.trAttrs.push(null);
        var tid = paraIdOfAttrs(b.trAttrs[0]) || anchorParaId(b.id);
        b.trAttrs[0] = setAttr(b.trAttrs[0], 'w14:paraId', tid);
        anchors[tid] = b.id;
      }
    });
    doc.proof.anchors = anchors;
  }

  /**
   * Restore build-time block ids from doc.proof.anchors. An anchored
   * block always wins its id: an unanchored block that happens to hold
   * the same counter id (an earlier paragraph was deleted in Word,
   * shifting every counter id) gets a fresh one. The global counter is
   * advanced past every restored numeric id so a block created later in
   * this process never reuses one.
   */
  function restoreBlockIds(doc) {
    var anchors = doc.proof.anchors;
    if (!anchors || typeof anchors !== 'object' || Array.isArray(anchors)) return;
    function anchorOf(b) {
      if (b.type === 'paragraph') return paraIdOfAttrs(b.pAttrs);
      if (b.type === 'table') return paraIdOfAttrs(b.trAttrs && b.trAttrs[0]);
      return null;
    }
    var claimed = {}; // id -> the anchored block that owns it
    doc.blocks.forEach(function (b) {
      var a = anchorOf(b);
      if (a != null && typeof anchors[a] === 'string' && anchors[a]) {
        b.id = anchors[a];
        claimed[b.id] = b;
        var m = /^dk(\d+)$/.exec(b.id);
        if (m) {
          var n = parseInt(m[1], 10);
          if (n > uid) uid = n;
        }
      }
    });
    var anchoredIds = {};
    doc.blocks.forEach(function (b) { if (claimed[b.id] === b) anchoredIds[b.id] = true; });
    var seen = {};
    doc.blocks.forEach(function (b) {
      if (claimed[b.id] === b) { seen[b.id] = true; return; }
      while (anchoredIds[b.id] || seen[b.id]) b.id = nextId();
      seen[b.id] = true;
    });
  }

  // Fresh ids for tracked-change groups created by an edit (no original id
  // to preserve). Monotonic per process so two groups never collide — the
  // old code reused one id (uid+1000) for every <w:ins> in a document.
  var trackSeq = 100000;
  function nextTrackId() { return String(++trackSeq); }

  /** ' a="v" b="v"' for a stored attribute list ([name, value] pairs). */
  function attrsStr(attrs) {
    if (!attrs || !attrs.length) return '';
    var s = '';
    for (var i = 0; i < attrs.length; i++) s += ' ' + attrs[i][0] + '="' + X.escapeAttr(attrs[i][1]) + '"';
    return s;
  }

  /** Grouping key for a run/block sdt wrapper stack (value-based: survives JSON). */
  function sdtKey(stack) {
    if (!Array.isArray(stack) || !stack.length) return '';
    return stack.map(function (info) {
      return (info.pr || '') + '\u0001' + (info.extra || []).join('');
    }).join('\u0002');
  }

  /** Attributes of a w:ins/w:del element other than id/author/date. */
  function trackExtras(el) {
    var out = [];
    (el.attrs || []).forEach(function (a) {
      if (a[0] === W + 'id' || a[0] === W + 'author' || a[0] === W + 'date') return;
      out.push(a);
    });
    return out;
  }

  // --- run formatting --------------------------------------------------------

  function parseRPr(rPr) {
    if (!rPr) return {};
    var f = {};
    function flag(name) {
      var el = X.firstNamed(rPr, W + name);
      if (!el) return false;
      var v = X.attr(el, W + 'val');
      return v === null || (v !== '0' && v !== 'false' && v !== 'none');
    }
    if (flag('b')) f.bold = true;
    if (flag('i')) f.italic = true;
    var u = X.firstNamed(rPr, W + 'u');
    if (u) {
      var uv = X.attr(u, W + 'val');
      if (uv !== 'none') f.underline = true;
    }
    if (flag('strike') || flag('dstrike')) f.strike = true;
    var va = X.firstNamed(rPr, W + 'vertAlign');
    if (va) {
      var vav = X.attr(va, W + 'val');
      if (vav === 'superscript') f.superscript = true;
      if (vav === 'subscript') f.subscript = true;
    }
    var color = X.firstNamed(rPr, W + 'color');
    if (color) {
      var cv = X.attr(color, W + 'val');
      if (cv && cv !== 'auto') f.color = cv;
    }
    var sz = X.firstNamed(rPr, W + 'sz');
    if (sz) {
      var sv = parseInt(X.attr(sz, W + 'val'), 10);
      if (Number.isFinite(sv)) f.size = sv / 2; // half-points -> points
    }
    var fonts = X.firstNamed(rPr, W + 'rFonts');
    if (fonts) {
      var ff = X.attr(fonts, W + 'ascii') || X.attr(fonts, W + 'hAnsi') || X.attr(fonts, W + 'cs');
      if (ff) f.font = ff;
    }
    var hl = X.firstNamed(rPr, W + 'highlight');
    if (hl) {
      var hv = X.attr(hl, W + 'val');
      if (hv && hv !== 'none') f.highlight = hv;
    }
    // Keep the original rPr XML for exact round-trip of attributes we don't model.
    f.rPrRaw = X.serializeXml(rPr);
    return f;
  }

  function serializeRPr(fmt) {
    // When formatting was edited through DockAnything, rebuild from the model;
    // when untouched, rPrRaw reproduces the original exactly.
    var parts = [];
    if (fmt.font) {
      parts.push('<w:rFonts w:ascii="' + X.escapeAttr(fmt.font) +
        '" w:hAnsi="' + X.escapeAttr(fmt.font) +
        '" w:cs="' + X.escapeAttr(fmt.font) + '"/>');
    }
    if (fmt.bold) parts.push('<w:b/>');
    if (fmt.italic) parts.push('<w:i/>');
    if (fmt.strike) parts.push('<w:strike/>');
    if (fmt.color) parts.push('<w:color w:val="' + X.escapeAttr(fmt.color) + '"/>');
    if (fmt.size) parts.push('<w:sz w:val="' + Math.round(fmt.size * 2) + '"/>');
    if (fmt.highlight) parts.push('<w:highlight w:val="' + X.escapeAttr(fmt.highlight) + '"/>');
    if (fmt.underline) parts.push('<w:u w:val="single"/>');
    if (fmt.superscript) parts.push('<w:vertAlign w:val="superscript"/>');
    if (fmt.subscript) parts.push('<w:vertAlign w:val="subscript"/>');
    if (!parts.length) return '';
    return '<w:rPr>' + parts.join('') + '</w:rPr>';
  }

  // --- paragraph parsing -----------------------------------------------------

  function parseRun(r, ctx, sdtStack) {
    var rPr = X.firstNamed(r, W + 'rPr');
    var fmt = parseRPr(rPr);
    if (!fmt.rPrRaw) fmt.rPrRaw = rPr ? X.serializeXml(rPr) : null;

    var text = '';
    var unknown = [];
    var image = null;
    var footnoteId = null, commentId = null, fldChar = null, instrText = null;
    for (var i = 0; i < r.children.length; i++) {
      var c = r.children[i];
      if (c.type !== 'el') { if (c.type === 'text') text += c.value; continue; }
      if (c.name === W + 'rPr') continue;
      if (c.name === W + 't' || c.name === W + 'delText') { text += X.textOf(c); continue; }
      // Footnote / comment markers and Word fields are model content, not
      // raw XML: a marker run's whole meaning is its reference, and a field
      // run's is its fldChar/instrText. (w:separator /
      // w:continuationSeparator inside footnote separators stay raw.)
      if (c.name === W + 'footnoteReference') {
        var fid = parseInt(X.attr(c, W + 'id') || '', 10);
        if (Number.isFinite(fid)) footnoteId = fid;
        continue;
      }
      if (c.name === W + 'footnoteRef' && ctx.doc && ctx.doc.footnoteId !== null && ctx.doc.footnoteId !== undefined) {
        // The marker inside a footnote paragraph in word/footnotes.xml:
        // <w:footnoteRef/> carries no id, so the enclosing footnote's id
        // rides in ctx.doc.footnoteId (set by parseFootnotesPart). Without
        // it the element falls through to raw XML below — never dropped.
        footnoteId = ctx.doc.footnoteId;
        continue;
      }
      if (c.name === W + 'commentReference') {
        var cid = parseInt(X.attr(c, W + 'id') || '', 10);
        if (Number.isFinite(cid)) commentId = cid;
        continue;
      }
      if (c.name === W + 'fldChar') {
        var ft = X.attr(c, W + 'fldCharType');
        if (ft === 'begin' || ft === 'separate' || ft === 'end') fldChar = ft;
        continue;
      }
      if (c.name === W + 'instrText') { instrText = X.textOf(c); continue; }
      if (c.name === W + 'br') {
        // Keep the break kind in the model text: '\n\u000c' = page break,
        // '\n\u000b' = column break. Serializing a bare \u000c inside <w:t>
        // would emit invalid XML (control chars are illegal in XML 1.0).
        var bt = X.attr(c, W + 'type');
        text += bt === 'page' ? '\n\u000c' : bt === 'column' ? '\n\u000b' : '\n';
        continue;
      }
      if (c.name === W + 'tab') { text += '\t'; continue; }
      if (c.name === W + 'noBreakHyphen') { text += '-'; continue; }
      if (c.name === W + 'drawing') {
        // A picture becomes a run with an `image` model (first-class content);
        // anything else drawn (chart, diagram) stays raw XML, as before.
        var img = ctx.doc ? parseDrawing(c, ctx.doc) : null;
        if (img) { image = img; continue; }
        unknown.push(X.serializeXml(c));
        continue;
      }
      unknown.push(X.serializeXml(c));
    }
    var run = { text: text };
    if (image) run.image = image;
    if (footnoteId !== null) run.footnoteId = footnoteId;
    if (commentId !== null) run.commentId = commentId;
    if (fldChar) run.fldChar = fldChar;
    if (instrText !== null) run.instrText = instrText;
    for (var k in fmt) if (k !== 'rPrRaw' && fmt[k]) run[k] = fmt[k];
    run.rPrRaw = fmt.rPrRaw || null;
    // Element attributes (w:rsidRPr, ...) — pass-through, else every run
    // loses its revision ids on round-trip.
    if (r.attrs && r.attrs.length) run.rAttrs = r.attrs.slice();
    if (unknown.length) run.unknownRaw = unknown;
    if (Array.isArray(sdtStack) && sdtStack.length) run.sdtStack = sdtStack.slice();
    if (ctx.track === 'ins') {
      run.insAuthor = ctx.author; run.insDate = ctx.date;
      run.insId = ctx.id || null;
      if (ctx.extra && ctx.extra.length) run.insExtra = ctx.extra.slice();
    }
    if (ctx.track === 'del') {
      run.delAuthor = ctx.author; run.delDate = ctx.date;
      run.delId = ctx.id || null;
      if (ctx.extra && ctx.extra.length) run.delExtra = ctx.extra.slice();
    }
    return run;
  }

  function twips(el, attr) {
    if (!el) return null;
    var v = X.attr(el, W + (attr || 'val'));
    if (v === null || v === undefined || v === '') return null;
    var n = parseInt(v, 10);
    return Number.isFinite(n) ? n : null;
  }

  // Parse the inline-level children of a paragraph (or of an <w:sdtContent>)
  // into block.runs / block.inlines. `pushUnknown` receives raw XML for
  // children the model cannot represent; they are kept verbatim, in place.
  // `sdtStack` tags runs living inside nested content controls so serialize
  // can re-wrap them — without this, sdt text is invisible to the model
  // (search, word count, editor preview) and its runs are dropped.
  function parseInlineList(children, block, ctx, sdtStack, pushUnknown) {
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (c.type === 'comment') { pushUnknown('<!--' + c.value + '-->'); continue; }
      if (c.type !== 'el') continue;
      if (c.name === W + 'pPr') continue;

      if (c.name === W + 'r') {
        block.runs.push(parseRun(c, ctx, sdtStack));
      } else if (c.name === W + 'ins' || c.name === W + 'del') {
        var prev = { track: ctx.track, author: ctx.author, date: ctx.date, id: ctx.id, extra: ctx.extra };
        ctx.track = c.name === W + 'ins' ? 'ins' : 'del';
        ctx.author = X.attr(c, W + 'author') || 'unknown';
        ctx.date = X.attr(c, W + 'date') || '';
        ctx.id = X.attr(c, W + 'id') || null;
        ctx.extra = trackExtras(c);
        parseInlineList(c.children, block, ctx, sdtStack, pushUnknown);
        ctx.track = prev.track; ctx.author = prev.author; ctx.date = prev.date;
        ctx.id = prev.id; ctx.extra = prev.extra;
      } else if (c.name === W + 'hyperlink') {
        var link = X.attr(c, 'r:id') || '';
        var anchor = X.attr(c, W + 'anchor') || null;
        var linkAttrs = c.attrs && c.attrs.length ? c.attrs.slice() : null;
        for (var h = 0; h < c.children.length; h++) {
          var hc = c.children[h];
          if (hc.type === 'comment') { pushUnknown('<!--' + hc.value + '-->'); continue; }
          if (hc.type !== 'el') continue;
          if (hc.name === W + 'r') {
            var hr = parseRun(hc, ctx, sdtStack);
            hr.link = link; hr.linkAnchor = anchor;
            if (linkAttrs) hr.linkAttrs = linkAttrs.slice();
            block.runs.push(hr);
          } else if (hc.name === W + 'ins' || hc.name === W + 'del') {
            // Tracked change nested in a hyperlink: recurse, then tag the
            // runs it produced with the hyperlink (stack order: ins > link).
            var before = block.runs.length;
            parseInlineList([hc], block, ctx, sdtStack, pushUnknown);
            for (var q = before; q < block.runs.length; q++) {
              block.runs[q].link = link; block.runs[q].linkAnchor = anchor;
              if (linkAttrs) block.runs[q].linkAttrs = linkAttrs.slice();
            }
          } else {
            pushUnknown(X.serializeXml(hc));
          }
        }
      } else if (c.name === W + 'sdt') {
        var sdtPr = X.firstNamed(c, W + 'sdtPr');
        var content = X.firstNamed(c, W + 'sdtContent');
        var info = { pr: sdtPr ? X.serializeXml(sdtPr) : '', extra: [] };
        var runsBefore = block.runs.length;
        if (content) {
          parseInlineList(content.children, block, ctx,
            (sdtStack || []).concat([info]),
            function (xml) { info.extra.push(xml); });
        }
        if (block.runs.length === runsBefore) {
          // No runs inside (empty control, or only block-level content):
          // keep the whole element verbatim instead of losing it.
          pushUnknown(X.serializeXml(c));
        }
      } else if (c.name === W + 'bookmarkStart' || c.name === W + 'bookmarkEnd' ||
                 c.name === W + 'proofErr') {
        // Structural markers: keep verbatim, in place. Dropping them broke
        // comment/bookmark pairing (commentRangeStart/End) on round-trip.
        pushUnknown(X.serializeXml(c));
      } else {
        pushUnknown(X.serializeXml(c));
      }
    }
  }

  function parseParagraph(p, id, doc) {
    var pPr = X.firstNamed(p, W + 'pPr');
    var block = {
      type: 'paragraph',
      id: id || nextId(),
      style: null,
      numId: null,
      ilvl: null,
      jc: null,
      spacing: null,
      ind: null,
      shading: null,
      pageBreakBefore: false,
      pPrRaw: null,
      pAttrs: null,
      runs: [],
      inlines: [], // raw XML for unmodeled inline children, {at, xml}
    };
    if (p.attrs && p.attrs.length) block.pAttrs = p.attrs.slice();

    if (pPr) {
      block.pPrRaw = X.serializeXml(pPr);
      var pStyle = X.firstNamed(pPr, W + 'pStyle');
      if (pStyle) block.style = X.attr(pStyle, W + 'val');
      if (X.firstNamed(pPr, W + 'pageBreakBefore')) block.pageBreakBefore = true;
      var numPr = X.firstNamed(pPr, W + 'numPr');
      if (numPr) {
        var numId = X.firstNamed(numPr, W + 'numId');
        var ilvl = X.firstNamed(numPr, W + 'ilvl');
        if (numId) block.numId = X.attr(numId, W + 'val');
        if (ilvl) block.ilvl = X.attr(ilvl, W + 'val');
      }
      var sp = X.firstNamed(pPr, W + 'spacing');
      if (sp) {
        var before = twips(sp, 'before'), after = twips(sp, 'after');
        var line = twips(sp, 'line');
        var rule = X.attr(sp, W + 'lineRule');
        if (before !== null || after !== null || line !== null) {
          block.spacing = { before: before, after: after, line: line, lineRule: rule || null };
        }
      }
      var ind = X.firstNamed(pPr, W + 'ind');
      if (ind) {
        var l = twips(ind, 'left'), r2 = twips(ind, 'right');
        var fl = twips(ind, 'firstLine'), hg = twips(ind, 'hanging');
        if (l !== null || r2 !== null || fl !== null || hg !== null) {
          block.ind = { left: l, right: r2, firstLine: fl, hanging: hg };
        }
      }
      var shd = X.firstNamed(pPr, W + 'shd');
      if (shd) {
        var fill = X.attr(shd, W + 'fill');
        if (fill && fill !== 'auto') block.shading = fill;
      }
      var jc = X.firstNamed(pPr, W + 'jc');
      if (jc) block.jc = X.attr(jc, W + 'val') || 'left';
    }

    var ctx = { track: null, author: null, date: null, id: null, extra: null, doc: doc || null };
    parseInlineList(p.children, block, ctx, null, function (xml) {
      block.inlines.push({ at: block.runs.length, xml: xml });
    });
    return block;
  }

  function tagSdt(b, sdtStack) {
    if (Array.isArray(sdtStack) && sdtStack.length) b.sdtStack = sdtStack.slice();
  }

  // Text boxes (w:txbxContent) hold real text, but they live inside drawings
  // (w:drawing / w:pict), which the paragraph parser does not read — so a
  // document whose text is all boxes parses as (almost) empty. LibreOffice's
  // PDF import (writer_pdf_import) does exactly this: every line of the PDF
  // becomes a positioned text box. When a paragraph has no text or image of
  // its own, surface the box paragraphs instead, in document order. Choice
  // and Fallback of an mc:AlternateContent carry the same text — take the
  // Choice when it holds a box, the Fallback otherwise, never both. The
  // absolute position is lost (the boxes become plain paragraphs); the
  // text is not.
  function textboxContents(p) {
    function collect(node) {
      var found = [];
      if (!node || !node.children) return found;
      for (var i = 0; i < node.children.length; i++) {
        var ch = node.children[i];
        if (ch.type !== 'el') continue;
        if (ch.name === 'mc:AlternateContent') {
          var choice = null, fallback = null;
          for (var j = 0; j < ch.children.length; j++) {
            var sub = ch.children[j];
            if (sub.type === 'el' && sub.name === 'mc:Choice') choice = sub;
            if (sub.type === 'el' && sub.name === 'mc:Fallback') fallback = sub;
          }
          var choiceBoxes = choice ? collect(choice) : [];
          var boxes = choiceBoxes.length ? choiceBoxes : (fallback ? collect(fallback) : []);
          found.push.apply(found, boxes);
          continue;
        }
        if (ch.name === W + 'txbxContent') {
          found.push(ch);
          continue;
        }
        found.push.apply(found, collect(ch));
      }
      return found;
    }
    return collect(p);
  }

  function extractTextboxParagraphs(p, doc, sdtStack) {
    var blocks = [];
    textboxContents(p).forEach(function (tx) {
      // parseBlockChildren, not just the direct w:p children: a text box
      // can hold a table too, and a box nested inside one recurses through
      // the same paragraph rule.
      blocks.push.apply(blocks, parseBlockChildren(tx.children, sdtStack, null, doc));
    });
    return blocks;
  }

  // Parse block-level children of w:body (or of a table cell) into blocks.
  // Block-level content controls (<w:sdt> wrapping paragraphs) are unwrapped
  // so their text is visible to the model, and the wrapper is re-emitted by
  // serializeBlockList; an sdt with no parsable blocks stays verbatim.
  // `doc` is threaded through so image runs can resolve their relationships.
  function parseBlockChildren(children, sdtStack, onSectPr, doc) {
    var blocks = [];
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (c.type === 'comment') {
        blocks.push({ type: 'raw', id: nextId(), xml: '<!--' + c.value + '-->' });
        continue;
      }
      if (c.type !== 'el') continue;
      if (c.name === W + 'p') {
        var pb = parseParagraph(c, undefined, doc);
        // parseInlineList creates an empty run for a w:r whose children are
        // all unmodelled (e.g. a drawing), and a whitespace-only run is no
        // content either — so "has runs" does not mean "has content": only
        // real text or an image counts.
        var hasContent = pb.runs.some(function (r) { return (r.text && r.text.trim().length) || r.image; });
        if (hasContent) {
          tagSdt(pb, sdtStack);
          blocks.push(pb);
        } else {
          // No content of its own: the paragraph may be a wrapper around a
          // text box (PDF import). Surface the box paragraphs; if there
          // are none, keep the empty paragraph as before.
          var txbx = extractTextboxParagraphs(c, doc, sdtStack);
          if (txbx.length) {
            txbx.forEach(function (b) { tagSdt(b, sdtStack); blocks.push(b); });
          } else {
            tagSdt(pb, sdtStack);
            blocks.push(pb);
          }
        }
      } else if (c.name === W + 'tbl') {
        var tb = parseTable(c, doc);
        tagSdt(tb, sdtStack);
        blocks.push(tb);
      } else if (c.name === W + 'sectPr') {
        if (onSectPr) onSectPr(c);
        else blocks.push({ type: 'raw', id: nextId(), xml: X.serializeXml(c) });
      } else if (c.name === W + 'sdt') {
        var sdtPr = X.firstNamed(c, W + 'sdtPr');
        var content = X.firstNamed(c, W + 'sdtContent');
        var info = { pr: sdtPr ? X.serializeXml(sdtPr) : '', extra: [] };
        if (content) {
          var inner = parseBlockChildren(content.children, (sdtStack || []).concat([info]), null, doc);
          if (inner.length) blocks.push.apply(blocks, inner);
          else blocks.push({ type: 'raw', id: nextId(), xml: X.serializeXml(c) });
        } else {
          blocks.push({ type: 'raw', id: nextId(), xml: X.serializeXml(c) });
        }
      } else {
        var rb = { type: 'raw', id: nextId(), xml: X.serializeXml(c) };
        tagSdt(rb, sdtStack);
        blocks.push(rb);
      }
    }
    return blocks;
  }

  // --- table parsing ---------------------------------------------------------

  function parseTable(tbl, doc) {
    var table = {
      type: 'table', id: nextId(), tblPrRaw: null, tblGrid: null, tblAttrs: null,
      tblExtra: [], trPrs: [], trAttrs: [], rows: [],
    };
    if (tbl.attrs && tbl.attrs.length) table.tblAttrs = tbl.attrs.slice();
    var tblPr = X.firstNamed(tbl, W + 'tblPr');
    if (tblPr) table.tblPrRaw = X.serializeXml(tblPr);
    var grid = X.firstNamed(tbl, W + 'tblGrid');
    if (grid) table.tblGrid = X.serializeXml(grid);

    for (var i = 0; i < tbl.children.length; i++) {
      var tr = tbl.children[i];
      if (tr.type !== 'el') continue;
      if (tr.name === W + 'tblPr' || tr.name === W + 'tblGrid') continue;
      if (tr.name !== W + 'tr') {
        // Unknown table-level child (e.g. w:tblPrEx): keep verbatim.
        table.tblExtra.push(X.serializeXml(tr));
        continue;
      }
      // Row properties (w:trPr: banding, height, header repeat) and row
      // attributes (w:rsidTr, w14:paraId) — both were silently dropped.
      var trPr = X.firstNamed(tr, W + 'trPr');
      table.trPrs.push(trPr ? X.serializeXml(trPr) : null);
      table.trAttrs.push(tr.attrs && tr.attrs.length ? tr.attrs.slice() : null);
      var row = [];
      for (var j = 0; j < tr.children.length; j++) {
        var tc = tr.children[j];
        if (tc.type !== 'el' || tc.name !== W + 'tc') continue;
        var cell = { tcPrRaw: null, tcAttrs: null, blocks: [] };
        if (tc.attrs && tc.attrs.length) cell.tcAttrs = tc.attrs.slice();
        var tcPr = X.firstNamed(tc, W + 'tcPr');
        if (tcPr) cell.tcPrRaw = X.serializeXml(tcPr);
        cell.blocks = parseBlockChildren(tc.children.filter(function (ch) {
          return !(ch.type === 'el' && ch.name === W + 'tcPr');
        }), null, null, doc);
        row.push(cell);
      }
      table.rows.push(row);
    }
    return table;
  }

  // --- numbering part --------------------------------------------------------

  function parseNumbering(xmlStr) {
    var out = { abstract: [], nums: {} };
    if (!xmlStr) return out;
    var root = X.parseXml(xmlStr);
    for (var i = 0; i < root.children.length; i++) {
      var el = root.children[i];
      if (el.type !== 'el') continue;
      if (el.name === W + 'abstractNum') {
        var an = { id: X.attr(el, W + 'abstractNumId'), levels: [] };
        for (var j = 0; j < el.children.length; j++) {
          var lvl = el.children[j];
          if (lvl.type !== 'el' || lvl.name !== W + 'lvl') continue;
          var numFmtEl = X.firstNamed(lvl, W + 'numFmt');
          var lvlTextEl = X.firstNamed(lvl, W + 'lvlText');
          var startEl = X.firstNamed(lvl, W + 'start');
          var pPrEl = X.firstNamed(lvl, W + 'pPr');
          var indEl = pPrEl ? X.firstNamed(pPrEl, W + 'ind') : null;
          an.levels.push({
            ilvl: parseInt(X.attr(lvl, W + 'ilvl') || '0', 10),
            numFmt: numFmtEl ? X.attr(numFmtEl, W + 'val') : 'decimal',
            lvlText: lvlTextEl ? X.attr(lvlTextEl, W + 'val') : '',
            start: startEl ? parseInt(X.attr(startEl, W + 'val'), 10) : 1,
            left: indEl ? twips(indEl, 'left') : null,
            hanging: indEl ? twips(indEl, 'hanging') : null,
          });
        }
        out.abstract.push(an);
      } else if (el.name === W + 'num') {
        var absEl = X.firstNamed(el, W + 'abstractNumId');
        out.nums[X.attr(el, W + 'numId')] = absEl ? X.attr(absEl, W + 'val') : null;
      }
    }
    return out;
  }

  function abstractFor(numbering, numId) {
    if (!numbering) return null;
    var absId = numbering.nums[String(numId)];
    if (absId === undefined || absId === null) return null;
    for (var i = 0; i < numbering.abstract.length; i++) {
      if (String(numbering.abstract[i].id) === String(absId)) return numbering.abstract[i];
    }
    return null;
  }

  function levelFor(numbering, numId, ilvl) {
    var abs = abstractFor(numbering, numId);
    if (!abs) return null;
    var lv = ilvl || 0;
    for (var i = 0; i < abs.levels.length; i++) {
      if (abs.levels[i].ilvl === lv) return abs.levels[i];
    }
    return abs.levels[0] || null;
  }

  // --- page setup ------------------------------------------------------------

  function parseSectPr(sectPr) {
    var page = {
      w: 12240, h: 15840, orient: 'portrait',
      top: 1440, right: 1440, bottom: 1440, left: 1440,
      header: 720, footer: 720, cols: 1,
      headerRefs: [], footerRefs: [], sectPrExtra: [],
    };
    if (!sectPr) return page;
    // Header/footer references are model data (they name the header/footer
    // parts), and any other sectPr child (titlePg, pgNumType, ...) is kept
    // verbatim so a rebuilt sectPr — after a page-setup edit or a header
    // change — does not silently drop it.
    sectPr.children.forEach(function (ch) {
      if (ch.type !== 'el') return;
      if (ch.name === W + 'headerReference') {
        page.headerRefs.push({ type: X.attr(ch, W + 'type') || 'default', relId: X.attr(ch, 'r:id') || '' });
      } else if (ch.name === W + 'footerReference') {
        page.footerRefs.push({ type: X.attr(ch, W + 'type') || 'default', relId: X.attr(ch, 'r:id') || '' });
      } else if (ch.name !== W + 'pgSz' && ch.name !== W + 'pgMar' && ch.name !== W + 'cols') {
        page.sectPrExtra.push(X.serializeXml(ch));
      }
    });
    var pgSz = X.firstNamed(sectPr, W + 'pgSz');
    if (pgSz) {
      var w = twips(pgSz, 'w'), h = twips(pgSz, 'h');
      if (w) page.w = w;
      if (h) page.h = h;
      var orient = X.attr(pgSz, W + 'orient');
      if (orient) page.orient = orient;
    }
    var pgMar = X.firstNamed(sectPr, W + 'pgMar');
    if (pgMar) {
      ['top', 'right', 'bottom', 'left', 'header', 'footer'].forEach(function (k) {
        var v = twips(pgMar, k);
        if (v !== null) page[k] = v;
      });
    }
    var cols = X.firstNamed(sectPr, W + 'cols');
    if (cols) {
      var num = parseInt(X.attr(cols, W + 'num') || '1', 10);
      if (Number.isFinite(num) && num > 0) page.cols = num;
    }
    page.raw = X.serializeXml(sectPr);
    return page;
  }

  function serializeSectPr(page) {
    if (page.raw && !page.edited) return page.raw;
    var parts = [];
    // Schema order: header/footer references come before pgSz.
    (page.headerRefs || []).forEach(function (ref) {
      if (ref.relId) parts.push('<w:headerReference w:type="' + X.escapeAttr(ref.type || 'default') +
        '" r:id="' + X.escapeAttr(ref.relId) + '"/>');
    });
    (page.footerRefs || []).forEach(function (ref) {
      if (ref.relId) parts.push('<w:footerReference w:type="' + X.escapeAttr(ref.type || 'default') +
        '" r:id="' + X.escapeAttr(ref.relId) + '"/>');
    });
    parts.push('<w:pgSz w:w="' + page.w + '" w:h="' + page.h + '"' +
      (page.orient === 'landscape' ? ' w:orient="landscape"' : '') + '/>');
    parts.push('<w:pgMar w:top="' + page.top + '" w:right="' + page.right +
      '" w:bottom="' + page.bottom + '" w:left="' + page.left +
      '" w:header="' + (page.header != null ? page.header : 720) +
      '" w:footer="' + (page.footer != null ? page.footer : 720) +
      '" w:gutter="0"/>');
    if (page.cols && page.cols > 1) parts.push('<w:cols w:num="' + page.cols + '"/>');
    // Other sectPr children, kept verbatim. They land after cols, which is
    // the schema position for most of them (titlePg, docGrid); a pgNumType
    // or type element would ideally sit before pgSz — such a document keeps
    // its raw sectPr until a page edit forces a rebuild, and the element
    // itself is never dropped.
    (page.sectPrExtra || []).forEach(function (x) { parts.push(x); });
    return '<w:sectPr>' + parts.join('') + '</w:sectPr>';
  }

  // --- images ----------------------------------------------------------------

  var EMU_PER_PX = 9525; // 914400 EMU per inch / 96 px per inch
  var PIC_URI = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
  var RELS_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

  var IMAGE_CONTENT_TYPES = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    bmp: 'image/bmp',
    tif: 'image/tiff',
    tiff: 'image/tiff',
    webp: 'image/webp',
    emf: 'image/x-emf',
    wmf: 'image/x-wmf',
    svg: 'image/svg+xml',
  };

  function extOf(name) {
    var m = /\.([A-Za-z0-9]+)$/.exec(String(name || ''));
    return m ? m[1].toLowerCase() : '';
  }

  /** Content type of a package part, from [Content_Types].xml (Override wins). */
  function contentTypeForPart(doc, part) {
    var entry = doc.entries && doc.entries.get('[Content_Types].xml');
    if (!entry) return '';
    try {
      var root = X.parseXml(new TextDecoder().decode(entry.data));
      var ext = extOf(part);
      var fallback = '';
      for (var i = 0; i < root.children.length; i++) {
        var el = root.children[i];
        if (el.type !== 'el') continue;
        if (el.name === 'Override' && X.attr(el, 'PartName') === '/word/' + part) {
          return X.attr(el, 'ContentType') || '';
        }
        if (el.name === 'Default' && X.attr(el, 'Extension') === ext) {
          fallback = X.attr(el, 'ContentType') || '';
        }
      }
      return fallback;
    } catch (e) { return ''; }
  }

  /**
   * Relationships of word/document.xml: rId -> {type, target, targetMode}.
   * Parsed once per document and kept on doc.rels; image insert keeps it
   * in sync with the rels part in doc.entries.
   */
  function parseRels(doc) {
    if (doc.rels) return doc.rels;
    var map = new Map();
    var entry = doc.entries && doc.entries.get('word/_rels/document.xml.rels');
    if (entry) {
      try {
        var root = X.parseXml(new TextDecoder().decode(entry.data));
        root.children.forEach(function (el) {
          if (el.type !== 'el' || el.name !== 'Relationship') return;
          var id = X.attr(el, 'Id');
          if (!id) return;
          map.set(id, {
            type: X.attr(el, 'Type') || '',
            target: X.attr(el, 'Target') || '',
            targetMode: X.attr(el, 'TargetMode') || null,
          });
        });
      } catch (e) { /* malformed rels: drawings fall back to raw XML */ }
    }
    doc.rels = map;
    return map;
  }

  /** Relationship targets are relative to word/; tolerate an absolute form. */
  function relTargetPath(target) {
    var t = String(target || '');
    if (t.charAt(0) === '/') t = t.slice(1);
    if (t.indexOf('word/') === 0) t = t.slice(5);
    return t;
  }

  /**
   * Parse a <w:drawing> element into an image model, or null when it is not
   * an embedded/linked picture (chart, diagram, ...): those stay raw XML in
   * run.unknownRaw, exactly as before — never lost, just not modeled.
   * A picture whose relationship cannot be resolved also stays raw rather
   * than being modeled with a dangling reference.
   */
  function parseDrawing(el, doc) {
    var wrap = null, floating = false;
    for (var i = 0; i < el.children.length; i++) {
      var c = el.children[i];
      if (c.type !== 'el') continue;
      if (c.name === 'wp:inline') { wrap = c; floating = false; break; }
      if (c.name === 'wp:anchor') { wrap = c; floating = true; break; }
    }
    if (!wrap) return null;
    var extent = X.firstNamed(wrap, 'wp:extent');
    var docPr = X.firstNamed(wrap, 'wp:docPr');
    var graphic = X.firstNamed(wrap, 'a:graphic');
    if (!extent || !graphic) return null;
    var graphicData = X.firstNamed(graphic, 'a:graphicData');
    if (!graphicData || X.attr(graphicData, 'uri') !== PIC_URI) return null;
    var pic = X.firstNamed(graphicData, 'pic:pic');
    if (!pic) return null;
    var blipFill = X.firstNamed(pic, 'pic:blipFill');
    var blip = blipFill ? X.firstNamed(blipFill, 'a:blip') : null;
    if (!blip) return null;
    var embed = X.attr(blip, 'r:embed');
    var link = X.attr(blip, 'r:link');
    if (!embed && !link) return null;
    var relId = embed || link;
    var rel = doc ? parseRels(doc).get(relId) : null;
    if (!rel) return null;
    var cx = parseInt(X.attr(extent, 'cx') || '0', 10);
    var cy = parseInt(X.attr(extent, 'cy') || '0', 10);
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) return null;
    var img = {
      relId: relId,
      target: embed ? relTargetPath(rel.target) : rel.target,
      name: (docPr && X.attr(docPr, 'name')) || '',
      alt: (docPr && X.attr(docPr, 'descr')) || '',
      width: cx,
      height: cy,
      contentType: '',
      floating: floating,
      linked: !embed,
      docPrId: docPr ? parseInt(X.attr(docPr, 'id') || '0', 10) || 0 : 0,
      drawingRaw: X.serializeXml(el),
    };
    if (embed && doc) {
      img.contentType = contentTypeForPart(doc, img.target) ||
        IMAGE_CONTENT_TYPES[extOf(img.target)] || '';
    }
    return img;
  }

  /**
   * Serialize an image model to <w:drawing>. Untouched pictures round-trip
   * verbatim (the fidelity rule); a rebuilt drawing is only produced for
   * new or edited images. Floating (wp:anchor) pictures are never rebuilt —
   * their positioning XML has no model home yet — so they always keep
   * drawingRaw.
   */
  function serializeDrawing(img) {
    if (img.drawingRaw && !img.drawingEdited) return img.drawingRaw;
    if (img.floating) return img.drawingRaw || '';
    var relAttr = img.linked
      ? ' r:link="' + X.escapeAttr(img.relId) + '"'
      : ' r:embed="' + X.escapeAttr(img.relId) + '"';
    var name = img.name || 'Picture';
    var id = img.docPrId || 1;
    return '<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" ' +
      'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
      '<wp:extent cx="' + img.width + '" cy="' + img.height + '"/>' +
      '<wp:effectExtent l="0" t="0" r="0" b="0"/>' +
      '<wp:docPr id="' + id + '" name="' + X.escapeAttr(name) + '"' +
      (img.alt ? ' descr="' + X.escapeAttr(img.alt) + '"' : '') + '/>' +
      '<wp:cNvGraphicFramePr/>' +
      '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      '<a:graphicData uri="' + PIC_URI + '">' +
      '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:nvPicPr><pic:cNvPr id="' + id + '" name="' + X.escapeAttr(name) + '"/>' +
      '<pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill><a:blip' + relAttr +
      ' xmlns:r="' + RELS_NS + '"/>' +
      '<a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + img.width +
      '" cy="' + img.height + '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
  }

  // --- image media (package bookkeeping) ------------------------------------

  /** Sniff an image's format + pixel size from its bytes (PNG/JPEG/GIF/BMP). */
  function sniffImage(bytes) {
    if (!bytes || bytes.length < 10) return null;
    // PNG: 8-byte signature, IHDR width/height as big-endian u32 at 16/20.
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      if (bytes.length < 24) return null;
      var w = bytes[16] * 16777216 + bytes[17] * 65536 + bytes[18] * 256 + bytes[19];
      var h = bytes[20] * 16777216 + bytes[21] * 65536 + bytes[22] * 256 + bytes[23];
      return w > 0 && h > 0 ? { ext: 'png', contentType: 'image/png', width: w, height: h } : null;
    }
    // GIF: 'GIF87a'/'GIF89a', width/height little-endian u16 at 6/8.
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      var gw = bytes[6] | (bytes[7] << 8);
      var gh = bytes[8] | (bytes[9] << 8);
      return gw > 0 && gh > 0 ? { ext: 'gif', contentType: 'image/gif', width: gw, height: gh } : null;
    }
    // BMP: 'BM', width/height little-endian i32 at 18/22 (DIB header).
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
      if (bytes.length < 26) return null;
      var bw = bytes[18] | (bytes[19] << 8) | (bytes[20] << 16) | (bytes[21] << 24);
      var bh = bytes[22] | (bytes[23] << 8) | (bytes[24] << 16) | (bytes[25] << 24);
      if (bh < 0) bh = -bh; // top-down BMP stores a negative height
      return bw > 0 && bh > 0 ? { ext: 'bmp', contentType: 'image/bmp', width: bw, height: bh } : null;
    }
    // JPEG: SOI, then scan segments for a Start-Of-Frame (baseline/progressive).
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      var i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) { i++; continue; }
        var marker = bytes[i + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        if (marker === 0xda) return null; // SOS: image data, SOF would precede it
        var len = (bytes[i + 2] << 8) | bytes[i + 3];
        if (len < 2) return null;
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          var jh = (bytes[i + 5] << 8) | bytes[i + 6];
          var jw = (bytes[i + 7] << 8) | bytes[i + 8];
          return jw > 0 && jh > 0 ? { ext: 'jpg', contentType: 'image/jpeg', width: jw, height: jh } : null;
        }
        i += 2 + len;
      }
    }
    return null;
  }

  /** Write doc.rels back to word/_rels/document.xml.rels in doc.entries. */
  function writeRels(doc) {
    var rels = parseRels(doc);
    var s = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
    rels.forEach(function (rel, id) {
      s += '<Relationship Id="' + X.escapeAttr(id) + '" Type="' + X.escapeAttr(rel.type) +
        '" Target="' + X.escapeAttr(rel.target) + '"' +
        (rel.targetMode ? ' TargetMode="' + X.escapeAttr(rel.targetMode) + '"' : '') + '/>';
    });
    s += '</Relationships>';
    doc.entries.set('word/_rels/document.xml.rels', { data: new TextEncoder().encode(s) });
  }

  /**
   * Add a document relationship (header, footer, footnotes, comments, ...)
   * and write the rels part back. Returns the new relId ('rIdN', next free).
   * The same helper backs every part-creating op so they never overwrite
   * each other's relationships (cf. the image/numbering rels guard).
   */
  function addRelationship(doc, type, target, targetMode) {
    var rels = parseRels(doc);
    var maxId = 0;
    rels.forEach(function (rel, id) {
      var m = /^rId(\d+)$/.exec(id);
      if (m) maxId = Math.max(maxId, parseInt(m[1], 10));
    });
    var relId = 'rId' + (maxId + 1);
    while (rels.has(relId)) { maxId++; relId = 'rId' + (maxId + 1); }
    rels.set(relId, { type: type, target: target, targetMode: targetMode || null });
    writeRels(doc);
    return relId;
  }

  /** Ensure [Content_Types].xml declares an Override for a part. */
  function ensurePartContentType(doc, part, contentType) {
    var entry = doc.entries.get('[Content_Types].xml');
    if (!entry) return;
    var s = new TextDecoder().decode(entry.data);
    if (s.indexOf('PartName="/word/' + part + '"') !== -1) return;
    s = s.replace('</Types>',
      '<Override PartName="/word/' + part + '" ContentType="' + contentType + '"/></Types>');
    doc.entries.set('[Content_Types].xml', { data: new TextEncoder().encode(s) });
  }

  /** Next free part name word/<prefix><n>.xml (header1, header2, ...). */
  function nextPartName(doc, prefix) {
    var n = 1;
    while (doc.entries.has('word/' + prefix + n + '.xml')) n++;
    return prefix + n + '.xml';
  }

  /** Ensure [Content_Types].xml declares a Default for an image extension. */
  function ensureImageContentType(doc, ext, contentType) {
    var entry = doc.entries.get('[Content_Types].xml');
    var s = entry ? new TextDecoder().decode(entry.data) : null;
    if (!s) {
      s = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>';
    }
    if (s.indexOf('Extension="' + ext + '"') !== -1) return;
    s = s.replace('</Types>',
      '<Default Extension="' + ext + '" ContentType="' + contentType + '"/></Types>');
    doc.entries.set('[Content_Types].xml', { data: new TextEncoder().encode(s) });
  }

  /** Next free wp:docPr id across the document's image runs (Word wants unique ids). */
  function nextDocPrId(doc) {
    var max = 0;
    function walk(blocks) {
      (blocks || []).forEach(function (b) {
        if (b.type === 'paragraph') {
          (b.runs || []).forEach(function (r) {
            if (r.image && r.image.docPrId) max = Math.max(max, r.image.docPrId);
          });
        } else if (b.type === 'table') {
          b.rows.forEach(function (row) {
            row.forEach(function (cell) { walk(cell.blocks); });
          });
        }
      });
    }
    walk(doc.blocks);
    return max + 1;
  }

  /**
   * Store image bytes in the package and wire the relationship + content type.
   * Returns the image model fields (relId, target, name, alt, width, height
   * in EMU, contentType, docPrId). One function owns all package bookkeeping
   * so the CLI, the MCP tool, the spec build and the editor get identical
   * results from the same op. opts: {alt, width, height} in pixels — a single
   * dimension keeps the sniffed aspect ratio; with no dimensions the native
   * size is used. Throws on an unsupported type or an unknowable size.
   */
  function addImageMedia(doc, bytes, name, opts) {
    var o = opts || {};
    if (!bytes || !bytes.length) throw new Error('addImageMedia: image bytes are empty');
    var sniffed = sniffImage(bytes);
    var ext = extOf(name);
    if (!sniffed && !IMAGE_CONTENT_TYPES[ext]) {
      throw new Error('addImageMedia: unsupported image type for "' + name +
        '" (png, jpg, gif, bmp)');
    }
    // Trust the bytes over the file name when they disagree (a .png that is
    // really a JPEG still needs the JPEG content type).
    if (sniffed) ext = sniffed.ext;
    var contentType = (sniffed && sniffed.contentType) || IMAGE_CONTENT_TYPES[ext];
    var pxW = o.width, pxH = o.height;
    if (pxW != null && (typeof pxW !== 'number' || !Number.isFinite(pxW) || pxW <= 0)) {
      throw new Error('addImageMedia: width must be a positive number of pixels');
    }
    if (pxH != null && (typeof pxH !== 'number' || !Number.isFinite(pxH) || pxH <= 0)) {
      throw new Error('addImageMedia: height must be a positive number of pixels');
    }
    if (pxW && !pxH) {
      if (!sniffed) throw new Error('addImageMedia: pass both width and height for "' + name + '" (size cannot be sniffed)');
      pxH = Math.max(1, Math.round(pxW * sniffed.height / sniffed.width));
    }
    if (pxH && !pxW) {
      if (!sniffed) throw new Error('addImageMedia: pass both width and height for "' + name + '" (size cannot be sniffed)');
      pxW = Math.max(1, Math.round(pxH * sniffed.width / sniffed.height));
    }
    if (!pxW || !pxH) {
      if (!sniffed) throw new Error('addImageMedia: pass width and height for "' + name + '" (size cannot be sniffed)');
      pxW = sniffed.width; pxH = sniffed.height;
    }

    var n = 1, target;
    while (true) {
      target = 'media/image' + n + '.' + ext;
      if (!doc.entries.has('word/' + target)) break;
      n++;
    }
    var data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    doc.entries.set('word/' + target, { data: data });

    var rels = parseRels(doc);
    var maxId = 0;
    rels.forEach(function (rel, id) {
      var m = /^rId(\d+)$/.exec(id);
      if (m) maxId = Math.max(maxId, parseInt(m[1], 10));
    });
    var relId = 'rId' + (maxId + 1);
    rels.set(relId, { type: RELS_NS + '/image', target: target, targetMode: null });
    writeRels(doc);
    ensureImageContentType(doc, ext, contentType);

    var base = String(name || 'Picture').split(/[\\/]/).pop() || 'Picture';
    return {
      relId: relId,
      target: target,
      name: base,
      alt: o.alt || '',
      width: Math.round(pxW * EMU_PER_PX),
      height: Math.round(pxH * EMU_PER_PX),
      contentType: contentType,
      floating: false,
      linked: false,
      docPrId: nextDocPrId(doc),
      drawingRaw: null,
    };
  }

  /** Portable base64 (Buffer in Node, btoa in browsers) — no dependencies. */
  function base64Encode(bytes) {
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    var bin = '';
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  /** data: URL for an embedded image run (editor <img> src, HTML render). */
  function imageDataUrl(doc, img) {
    if (!img || img.linked) return null;
    var entry = doc.entries && doc.entries.get('word/' + img.target);
    var bytes = entry && entry.data;
    if (!bytes || !bytes.length) return null;
    return 'data:' + (img.contentType || 'image/png') + ';base64,' + base64Encode(bytes);
  }

  // --- headers, footers, footnotes, comments, TOC ---------------------------

  /**
   * Relationships of an arbitrary part (word/_rels/<part>.rels) as a Map.
   * parseRels(doc) is the document.xml specialisation of this.
   */
  function parseRelsPart(doc, partName) {
    var map = new Map();
    var entry = doc.entries && doc.entries.get(partName);
    if (!entry) return map;
    try {
      var root = X.parseXml(new TextDecoder().decode(entry.data));
      root.children.forEach(function (el) {
        if (el.type !== 'el' || el.name !== 'Relationship') return;
        var id = X.attr(el, 'Id');
        if (!id) return;
        map.set(id, {
          type: X.attr(el, 'Type') || '',
          target: X.attr(el, 'Target') || '',
          targetMode: X.attr(el, 'TargetMode') || null,
        });
      });
    } catch (e) { /* malformed rels: pictures in this part stay raw XML */ }
    return map;
  }

  /** A doc-like object for parsing one part's blocks: shared package entries,
   *  but that part's own relationships (a picture in a header resolves
   *  against the header's rels, not the document's). */
  function subDocForPart(doc, part) {
    return { entries: doc.entries, rels: parseRelsPart(doc, 'word/_rels/' + part + '.rels') };
  }

  var XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

  /** The exact XML declaration prefix of a part (declaration + the newline
   *  after it, when the original has one) — '' when the part has none.
   *  Preserving it keeps untouched parts byte-identical. */
  function xmlDeclPrefix(xmlStr) {
    var m = /^(<\?xml[^?]*\?>\r?\n?)/.exec(String(xmlStr || ''));
    return m ? m[1] : '';
  }

  /** One header/footer part, resolved through a sectPr reference. */
  function parseHeaderFooterPart(doc, ref, kind) {
    var rel = doc ? parseRels(doc).get(ref.relId) : null;
    if (!rel) return null;
    var part = relTargetPath(rel.target);
    var entry = doc.entries && doc.entries.get('word/' + part);
    if (!entry) return null;
    try {
      var xmlStr = new TextDecoder().decode(entry.data);
      var root = X.parseXml(xmlStr);
      if (root.name !== W + 'hdr' && root.name !== W + 'ftr') return null;
      return {
        type: ref.type || 'default',
        relId: ref.relId,
        part: part,
        blocks: parseBlockChildren(root.children, null, null, subDocForPart(doc, part)),
        rootAttrs: root.attrs.slice(),
        decl: xmlDeclPrefix(xmlStr),
      };
    } catch (e) { return null; }
  }

  /**
   * Root attributes for a part, with xmlns:r added when the serialized body
   * uses the r: prefix (sectPr header/footer refs, hyperlink r:id). Real
   * Word documents already declare it; a minimal template (newDoc) does
   * not — and without the declaration the part is not well-formed XML, so
   * Word/LibreOffice reject it. Only adds the declaration when needed, so
   * untouched parts keep their exact original root.
   */
  function withRns(rootAttrs, inner) {
    var attrs = (rootAttrs && rootAttrs.length ? rootAttrs.slice() :
      [['xmlns:w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main']]);
    if (inner.indexOf(' r:') !== -1 &&
      !attrs.some(function (a) { return a[0] === 'xmlns:r'; })) {
      attrs.push(['xmlns:r', RELS_NS]);
    }
    // Proof anchors (ticket #23) stamp w14:paraId on paragraphs and first
    // table rows; a built document's root declares no w14 namespace, so
    // declare it when the body uses the prefix — otherwise the part is
    // not well-formed XML and Word/LibreOffice reject it.
    if (inner.indexOf('w14:') !== -1 &&
      !attrs.some(function (a) { return a[0] === 'xmlns:w14'; })) {
      attrs.push(['xmlns:w14', W14_NS]);
    }
    return attrs;
  }

  function serializeHeaderFooterPart(hf, kind) {
    var inner = serializeBlockList(hf.blocks || []);
    var rootAttrs = withRns(hf.rootAttrs, inner);
    var openTag = '<w:' + kind;
    rootAttrs.forEach(function (a) { openTag += ' ' + a[0] + '="' + X.escapeAttr(a[1]) + '"'; });
    openTag += '>';
    var xml = openTag + inner + '</w:' + kind + '>';
    return (hf.decl !== undefined ? hf.decl : XML_DECL) + xml;
  }

  /**
   * Create or update the default header/footer of a document. Adds the part,
   * its relationship and content-type override when missing, so the result is
   * a real Word header/footer (with an optional PAGE field), not a lookalike.
   */
  function setHeaderFooter(doc, kind, text, opts) {
    var isH = kind !== 'footer';
    var parts = isH ? (doc.headers = doc.headers || []) : (doc.footers = doc.footers || []);
    var refs = isH ? (doc.page.headerRefs = doc.page.headerRefs || []) : (doc.page.footerRefs = doc.page.footerRefs || []);
    var relType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/' + (isH ? 'header' : 'footer');
    var ct = 'application/vnd.openxmlformats-officedocument.wordprocessingml.' + (isH ? 'header' : 'footer') + '+xml';
    var runs = [{ text: String(text == null ? '' : text) }];
    if (opts && opts.pageNumber) {
      runs = runs.concat([
        { text: '   ' },
        { fldChar: 'begin' }, { instrText: ' PAGE ' }, { fldChar: 'separate' }, { text: '1' }, { fldChar: 'end' },
      ]);
    }
    var blocks = [{ type: 'paragraph', runs: runs, jc: 'center' }];
    var hf = parts.filter(function (x) { return x.type === 'default'; })[0];
    if (!hf) {
      var part = nextPartName(doc, isH ? 'header' : 'footer');
      var relId = addRelationship(doc, relType, part, null);
      ensurePartContentType(doc, part, ct);
      hf = { type: 'default', relId: relId, part: part, blocks: blocks, rootAttrs: [], decl: undefined };
      parts.push(hf);
      refs.push({ type: 'default', relId: relId });
    } else {
      hf.blocks = blocks;
    }
    doc.page.edited = true;
    var xml = serializeHeaderFooterPart(hf, isH ? 'hdr' : 'ftr');
    doc.entries.set('word/' + hf.part, { data: new TextEncoder().encode(xml) });
    return hf;
  }

  /** word/footnotes.xml: ids 0/1 are Word's separator / continuation
   *  separator — kept verbatim, never modeled. */
  function parseFootnotesPart(doc) {
    var entry = doc.entries && doc.entries.get('word/footnotes.xml');
    if (!entry) return [];
    try {
      var xmlStr = new TextDecoder().decode(entry.data);
      var root = X.parseXml(xmlStr);
      if (root.name !== W + 'footnotes') return [];
      doc.footnotesMeta = { rootAttrs: root.attrs.slice(), decl: xmlDeclPrefix(xmlStr) };
      var out = [];
      root.children.forEach(function (el) {
        if (el.type !== 'el' || el.name !== W + 'footnote') return;
        var id = parseInt(X.attr(el, W + 'id') || '', 10);
        if (!Number.isFinite(id)) return;
        if (id === 0 || id === 1) { out.push({ id: id, special: true, raw: X.serializeXml(el) }); return; }
        var sd = subDocForPart(doc, 'footnotes.xml');
        sd.footnoteId = id;
        out.push({
          id: id,
          blocks: parseBlockChildren(el.children, null, null, sd),
          attrs: el.attrs.slice(),
        });
      });
      return out;
    } catch (e) { return []; }
  }

  function serializeFootnotesPart(doc) {
    var meta = doc.footnotesMeta || {};
    var inner = (doc.footnotes || []).map(function (fn) {
      if (fn.special) return fn.raw || '';
      return '<w:footnote' + attrsStr(fn.attrs) + '>' +
        serializeBlockList(fn.blocks || [], { footnoteRef: true }) + '</w:footnote>';
    }).join('');
    var rootAttrs = withRns(meta.rootAttrs, inner);
    var openTag = '<w:footnotes';
    rootAttrs.forEach(function (a) { openTag += ' ' + a[0] + '="' + X.escapeAttr(a[1]) + '"'; });
    openTag += '>';
    return (meta.decl !== undefined ? meta.decl : XML_DECL) +
      openTag + inner + '</w:footnotes>';
  }

  /** word/comments.xml: one entry per w:comment. */
  function parseCommentsPart(doc) {
    var entry = doc.entries && doc.entries.get('word/comments.xml');
    if (!entry) return [];
    try {
      var xmlStr = new TextDecoder().decode(entry.data);
      var root = X.parseXml(xmlStr);
      if (root.name !== W + 'comments') return [];
      doc.commentsMeta = { rootAttrs: root.attrs.slice(), decl: xmlDeclPrefix(xmlStr) };
      var out = [];
      root.children.forEach(function (el) {
        if (el.type !== 'el' || el.name !== W + 'comment') return;
        var id = parseInt(X.attr(el, W + 'id') || '', 10);
        if (!Number.isFinite(id)) return;
        out.push({
          id: id,
          author: X.attr(el, W + 'author') || '',
          date: X.attr(el, W + 'date') || '',
          initials: X.attr(el, W + 'initials') || '',
          blocks: parseBlockChildren(el.children, null, null, subDocForPart(doc, 'comments.xml')),
          attrs: el.attrs.slice(),
        });
      });
      return out;
    } catch (e) { return []; }
  }

  function serializeCommentsPart(doc) {
    var meta = doc.commentsMeta || {};
    var inner = (doc.comments || []).map(function (c) {
      // Keep the original attribute list verbatim when the model fields
      // still match it (untouched comments keep byte-identical XML);
      // rebuild only when author/date/initials were edited in the model.
      var orig = c.attrs || [];
      function origVal(name) {
        for (var i = 0; i < orig.length; i++) if (orig[i][0] === name) return orig[i][1];
        return null;
      }
      var attrs;
      if (orig.length && String(origVal(W + 'id')) === String(c.id) &&
        (origVal(W + 'author') || '') === (c.author || '') &&
        (origVal(W + 'date') || '') === (c.date || '') &&
        (origVal(W + 'initials') || '') === (c.initials || '')) {
        attrs = orig;
      } else {
        var extra = orig.filter(function (a) {
          return a[0] !== W + 'id' && a[0] !== W + 'author' &&
            a[0] !== W + 'date' && a[0] !== W + 'initials';
        });
        attrs = [[W + 'id', String(c.id)]];
        if (c.author) attrs.push([W + 'author', c.author]);
        if (c.date) attrs.push([W + 'date', c.date]);
        if (c.initials) attrs.push([W + 'initials', c.initials]);
        attrs = attrs.concat(extra);
      }
      return '<w:comment' + attrsStr(attrs) + '>' +
        serializeBlockList(c.blocks || []) + '</w:comment>';
    }).join('');
    var rootAttrs = withRns(meta.rootAttrs, inner);
    var openTag = '<w:comments';
    rootAttrs.forEach(function (a) { openTag += ' ' + a[0] + '="' + X.escapeAttr(a[1]) + '"'; });
    openTag += '>';
    return (meta.decl !== undefined ? meta.decl : XML_DECL) +
      openTag + inner + '</w:comments>';
  }

  /**
   * Detect a table of contents in the body: entry paragraphs carry style
   * TOC1..TOC9; a Word field TOC also has a run whose instrText starts
   * with TOC, inside a content control whose gallery is "Table of Contents".
   */
  function detectToc(doc) {
    var entryIds = [];
    var field = false;
    (doc.blocks || []).forEach(function (b) {
      if (b.type !== 'paragraph') return;
      if (/^TOC[1-9]$/.test(b.style || '')) entryIds.push(b.id);
      (b.runs || []).forEach(function (r) {
        if (r.instrText && /^\s*TOC[\s\\]/.test(r.instrText)) field = true;
      });
      (b.sdtStack || []).forEach(function (info) {
        if ((info.pr || '').indexOf('Table of Contents') !== -1) field = true;
      });
    });
    if (!entryIds.length && !field) return null;
    return { field: field, entryIds: entryIds };
  }

  /**
   * Write a part back only when the model disagrees with the stored bytes:
   * untouched parts keep their exact original bytes (the fidelity rule),
   * edited or new parts are rewritten from the model.
   */
  function syncPart(doc, partPath, xmlStr) {
    var entry = doc.entries.get(partPath);
    var data = entry ? (entry.data ? entry.data : entry) : null;
    var next = new TextEncoder().encode(xmlStr);
    if (data && data.length === next.length) {
      var same = true;
      for (var i = 0; i < data.length; i++) {
        if (data[i] !== next[i]) { same = false; break; }
      }
      if (same) return;
    }
    doc.entries.set(partPath, { data: next });
  }

  // --- document parse/serialize ---------------------------------------------

  function parseDocx(bytes) {
    return ns.zip.readZip(bytes).then(function (entries) {
      var docEntry = entries.get('word/document.xml');
      if (!docEntry) throw new Error('not a DOCX: word/document.xml missing');
      var xmlStr = new TextDecoder().decode(docEntry.data);
      var root = X.parseXml(xmlStr);
      if (root.name !== W + 'document') throw new Error('not a DOCX: root is <' + root.name + '>');

      var body = X.firstNamed(root, W + 'body');
      if (!body) throw new Error('not a DOCX: w:body missing');

      var doc = {
        blocks: [],
        sectPr: null,
        page: null,
        numbering: { abstract: [], nums: {} },
        rootAttrs: root.attrs.slice(),
        entries: entries,
        rels: null, // parsed lazily by parseRels (image relationships)
        headers: [],
        footers: [],
        footnotes: [],
        comments: [],
        toc: null,
      };

      var numEntry = entries.get('word/numbering.xml');
      if (numEntry) {
        try { doc.numbering = parseNumbering(new TextDecoder().decode(numEntry.data)); }
        catch (e) { doc.numbering = { abstract: [], nums: {} }; }
      }

      // Proof chain (Fase 2): the provenance store rides in the package as
      // its own part, `dock/proof.json` — data, not prose. A missing or
      // malformed part means "no proof", never a parse failure. The shape
      // itself is owned by lib/proof.js; the engine only guards the version.
      // Since ticket #23 the store may also carry `anchors` (a
      // { paraId: blockId } map, see restoreBlockIds): it is read here,
      // after the blocks are parsed, to restore the build-time ids.
      var proofEntry = entries.get('dock/proof.json');
      if (proofEntry) {
        try {
          var proof = JSON.parse(new TextDecoder().decode(proofEntry.data));
          if (proof && proof.version === 1 && proof.refs && typeof proof.refs === 'object') {
            doc.proof = proof;
          }
        } catch (e) { /* no proof — verify proceeds without provenance */ }
      }
      var cmetaEntry = entries.get('dock/comments-meta.json');
      if (cmetaEntry) {
        try {
          var cm = JSON.parse(new TextDecoder().decode(cmetaEntry.data));
          if (cm && typeof cm === 'object') doc.commentThreads = cm;
        } catch (e) { /* ignore malformed comment metadata */ }
      }
      var sealEntry = entries.get('dock/audit-seal.json');
      if (sealEntry) {
        try {
          var sealObj = JSON.parse(new TextDecoder().decode(sealEntry.data));
          if (sealObj && sealObj.digest) doc.auditSeal = sealObj;
        } catch (e) { /* ignore malformed seal */ }
      }
      var sigEntry = entries.get('dock/signatures.json');
      if (sigEntry) {
        try {
          var sigs = JSON.parse(new TextDecoder().decode(sigEntry.data));
          if (sigs && typeof sigs === 'object') doc.signatures = sigs;
        } catch (e) { /* ignore malformed signatures metadata */ }
      }
      var wmEntry = entries.get('dock/watermark.json');
      if (wmEntry) {
        try {
          var wm = JSON.parse(new TextDecoder().decode(wmEntry.data));
          if (wm && wm.text) doc.watermark = wm;
        } catch (e) { /* ignore malformed watermark metadata */ }
      }

      doc.blocks = parseBlockChildren(body.children, null, function (c) {
        doc.sectPr = X.serializeXml(c);
        doc.page = parseSectPr(c);
      }, doc);
      if (!doc.page) doc.page = parseSectPr(null);
      // Stable block identity (ticket #23): when the proof store carries
      // an anchor map, restore the build-time ids before anything else
      // reads the blocks — proof refs, verify evidence and docToSpec all
      // key off those ids. A proof store without anchors (saved before
      // anchors existed) simply keeps fresh counter ids.
      if (doc.proof) restoreBlockIds(doc);
      // Headers/footers, footnotes, comments and the table of contents are
      // model content (Fase 6, ticket #14): their parts are parsed into
      // blocks here and written back by serializeDocx only when the model
      // changed — otherwise the stored bytes survive untouched.
      (doc.page.headerRefs || []).forEach(function (ref) {
        var hf = parseHeaderFooterPart(doc, ref, 'header');
        if (hf) doc.headers.push(hf);
      });
      (doc.page.footerRefs || []).forEach(function (ref) {
        var hf = parseHeaderFooterPart(doc, ref, 'footer');
        if (hf) doc.footers.push(hf);
      });
      doc.footnotes = parseFootnotesPart(doc);
      doc.comments = parseCommentsPart(doc);
      doc.toc = detectToc(doc);
      return doc;
    });
  }

  function serializeParagraph(block, opts) {
    var pPr = '';
    if (block.pPrRaw && !block.pPrEdited) pPr = block.pPrRaw;
    else {
      var inner = '';
      if (block.style) inner += '<w:pStyle w:val="' + X.escapeAttr(block.style) + '"/>';
      if (block.pageBreakBefore) inner += '<w:pageBreakBefore/>';
      if (block.numId !== null && block.numId !== undefined) {
        inner += '<w:numPr><w:ilvl w:val="' + X.escapeAttr(String(block.ilvl || 0)) +
          '"/><w:numId w:val="' + X.escapeAttr(String(block.numId)) + '"/></w:numPr>';
      }
      if (block.spacing) {
        var sp = block.spacing;
        var attrs = '';
        if (sp.before != null) attrs += ' w:before="' + sp.before + '"';
        if (sp.after != null) attrs += ' w:after="' + sp.after + '"';
        if (sp.line != null) attrs += ' w:line="' + sp.line + '"';
        if (sp.lineRule) attrs += ' w:lineRule="' + X.escapeAttr(sp.lineRule) + '"';
        if (attrs) inner += '<w:spacing' + attrs + '/>';
      }
      if (block.ind) {
        var ind = block.ind;
        var ia = '';
        if (ind.left != null) ia += ' w:left="' + ind.left + '"';
        if (ind.right != null) ia += ' w:right="' + ind.right + '"';
        if (ind.firstLine != null) ia += ' w:firstLine="' + ind.firstLine + '"';
        if (ind.hanging != null) ia += ' w:hanging="' + ind.hanging + '"';
        if (ia) inner += '<w:ind' + ia + '/>';
      }
      if (block.jc && block.jc !== 'left') inner += '<w:jc w:val="' + X.escapeAttr(block.jc) + '"/>';
      if (block.shading) inner += '<w:shd w:val="clear" w:color="auto" w:fill="' +
        X.escapeAttr(block.shading) + '"/>';
      pPr = inner ? '<w:pPr>' + inner + '</w:pPr>' : '';
    }

    var out = [];
    var stack = []; // open wrappers, outermost first: sdt* > ins/del > link
    var inlines = (block.inlines || []).slice().sort(function (a, b) { return a.at - b.at; });
    var inlineIdx = 0;
    var runs = block.runs;

    function emitInlinesUpTo(pos) {
      while (inlineIdx < inlines.length && inlines[inlineIdx].at <= pos) {
        out.push(inlines[inlineIdx].xml);
        inlineIdx++;
      }
    }
    // Wrapper stack a run needs, outermost first. Fixed order reproduces
    // the common original nestings (sdt > ins > run, hyperlink inside sdt)
    // and both orders are schema-valid where they differ.
    function runStack(r) {
      var s = [];
      (Array.isArray(r.sdtStack) ? r.sdtStack : []).forEach(function (info) {
        s.push({ kind: 'sdt', key: 'sdt\u0000' + sdtKey([info]), info: info });
      });
      if (r.insAuthor) {
        s.push({ kind: 'ins', key: 'ins\u0000' + r.insAuthor + '\u0000' + (r.insDate || '') + '\u0000' + (r.insId || ''), run: r });
      } else if (r.delAuthor) {
        s.push({ kind: 'del', key: 'del\u0000' + r.delAuthor + '\u0000' + (r.delDate || '') + '\u0000' + (r.delId || ''), run: r });
      }
      if (r.link || r.linkAnchor) {
        s.push({ kind: 'link', key: 'link\u0000' + (r.link || '') + '\u0000' + (r.linkAnchor || '') + '\u0000' + JSON.stringify(r.linkAttrs || null), run: r });
      }
      return s;
    }
    function openWrapper(e) {
      if (e.kind === 'sdt') return '<w:sdt>' + (e.info.pr || '') + '<w:sdtContent>';
      if (e.kind === 'ins' || e.kind === 'del') {
        var r = e.run;
        var id = (e.kind === 'ins' ? r.insId : r.delId) || nextTrackId();
        var author = e.kind === 'ins' ? r.insAuthor : r.delAuthor;
        var date = e.kind === 'ins' ? (r.insDate || '') : (r.delDate || '');
        var extra = e.kind === 'ins' ? r.insExtra : r.delExtra;
        return '<w:' + e.kind + ' w:id="' + X.escapeAttr(id) +
          '" w:author="' + X.escapeAttr(author) +
          '" w:date="' + X.escapeAttr(date) + '"' + attrsStr(extra) + '>';
      }
      var lr = e.run;
      if (lr.linkAttrs && lr.linkAttrs.length) return '<w:hyperlink' + attrsStr(lr.linkAttrs) + '>';
      var a = '';
      if (lr.link) a += ' r:id="' + X.escapeAttr(lr.link) + '"';
      if (lr.linkAnchor) a += ' w:anchor="' + X.escapeAttr(lr.linkAnchor) + '"';
      return '<w:hyperlink' + a + '>';
    }
    function closeWrapper(e) {
      if (e.kind === 'sdt') {
        var ex = '';
        (e.info.extra || []).forEach(function (x) { ex += x; });
        return ex + '</w:sdtContent></w:sdt>';
      }
      if (e.kind === 'ins') return '</w:ins>';
      if (e.kind === 'del') return '</w:del>';
      return '</w:hyperlink>';
    }

    for (var i = 0; i < runs.length; i++) {
      // Raw inlines are emitted at their anchor run position — the old code
      // only emitted them after the last run, dropping every mid-paragraph
      // inline (comment ranges, sdt wrappers, fldSimple, ...).
      emitInlinesUpTo(i);
      var want = runStack(runs[i]);
      var common = 0;
      while (common < stack.length && common < want.length && stack[common].key === want[common].key) common++;
      for (var c = stack.length - 1; c >= common; c--) out.push(closeWrapper(stack[c]));
      stack.length = common;
      for (var o = common; o < want.length; o++) { out.push(openWrapper(want[o])); stack.push(want[o]); }
      out.push(serializeRun(runs[i], !!runs[i].delAuthor, opts));
    }
    emitInlinesUpTo(Infinity);
    for (var c2 = stack.length - 1; c2 >= 0; c2--) out.push(closeWrapper(stack[c2]));
    stack.length = 0;

    var body = out.join('');
    if (!body) body = '<w:r><w:t xml:space="preserve"></w:t></w:r>';
    return '<w:p' + attrsStr(block.pAttrs) + '>' + pPr + body + '</w:p>';
  }

  function serializeRun(run, isDel, opts) {
    var rPr = '';
    if (run.rPrRaw && !run.rPrEdited) rPr = run.rPrRaw;
    else rPr = serializeRPr(run);
    var parts = [];
    var text = run.text == null ? '' : String(run.text);
    // Segment the text on breaks/tabs. '\n\u000c' is a page break and
    // '\n\u000b' a column break (see parseRun); emitting the bare control
    // characters inside <w:t> would produce invalid XML.
    var seg = '';
    function flushSeg() {
      if (seg !== '') {
        var tag = isDel ? 'w:delText' : 'w:t';
        var preserve = /^\s|\s$/.test(seg) ? ' xml:space="preserve"' : '';
        parts.push('<' + tag + preserve + '>' + X.escapeText(seg) + '</' + tag + '>');
        seg = '';
      }
    }
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (ch === '\n') {
        flushSeg();
        var nx = text[i + 1];
        if (nx === '\u000c') { parts.push('<w:br w:type="page"/>'); i++; }
        else if (nx === '\u000b') { parts.push('<w:br w:type="column"/>'); i++; }
        else parts.push('<w:br/>');
      } else if (ch === '\t') {
        flushSeg();
        parts.push('<w:tab/>');
      } else if (ch === '\u000c') {
        flushSeg();
        parts.push('<w:br w:type="page"/>');
      } else if (ch === '\u000b') {
        flushSeg();
        parts.push('<w:br w:type="column"/>');
      } else {
        seg += ch;
      }
    }
    flushSeg();
    // Modeled markers / field scaffolding (see parseRun). A marker run has
    // no text, so these must be emitted before the empty-run <w:t/> fallback.
    if (run.fldChar) {
      parts.push('<w:fldChar w:fldCharType="' + run.fldChar + '"/>');
    }
    if (run.instrText !== null && run.instrText !== undefined) {
      parts.push('<w:instrText xml:space="preserve">' + X.escapeText(run.instrText) + '</w:instrText>');
    }
    if (run.footnoteId !== null && run.footnoteId !== undefined) {
      // Inside a footnote paragraph (word/footnotes.xml) Word/LibreOffice
      // expect <w:footnoteRef/>; <w:footnoteReference w:id="N"/> there
      // makes LibreOffice refuse the file (ticket #24). Body runs keep
      // footnoteReference. The flag rides down from serializeFootnotesPart.
      parts.push(opts && opts.footnoteRef
        ? '<w:footnoteRef/>'
        : '<w:footnoteReference w:id="' + run.footnoteId + '"/>');
    }
    if (run.commentId !== null && run.commentId !== undefined) {
      parts.push('<w:commentReference w:id="' + run.commentId + '"/>');
    }
    if (run.image) {
      // Text (if any) comes first, then the drawing — image-only runs are
      // the common case and serialize exactly.
      var drawing = serializeDrawing(run.image);
      if (drawing) parts.push(drawing);
    }
    // An empty run with only unmodeled children (e.g. <w:annotationRef/> in
    // a comment) needs no <w:t/>: emitting one invents text the original
    // never had. The fallback fires only for a genuinely empty run.
    if (!parts.length && !(run.unknownRaw || []).length) {
      parts.push(isDel ? '<w:delText/>' : '<w:t/>');
    }
    (run.unknownRaw || []).forEach(function (u) { parts.push(u); });
    return '<w:r' + attrsStr(run.rAttrs) + '>' + rPr + parts.join('') + '</w:r>';
  }

  function serializeTable(table, opts) {
    var out = ['<w:tbl' + attrsStr(table.tblAttrs) + '>'];
    out.push(table.tblPrRaw ||
      '<w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
      '<w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
      '<w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
      '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
      '<w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
      '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
      '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
      '</w:tblBorders></w:tblPr>');
    if (table.tblGrid) out.push(table.tblGrid);
    else {
      var cols = table.rows[0] ? table.rows[0].length : 0;
      if (cols) {
        var wpt = Math.floor(9360 / cols);
        out.push('<w:tblGrid>' + Array.from({ length: cols }, function () {
          return '<w:gridCol w:w="' + wpt + '"/>';
        }).join('') + '</w:tblGrid>');
      }
    }
    (table.tblExtra || []).forEach(function (x) { out.push(x); });
    table.rows.forEach(function (row, ri) {
      out.push('<w:tr' + attrsStr(table.trAttrs && table.trAttrs[ri]) + '>');
      if (table.trPrs && table.trPrs[ri]) out.push(table.trPrs[ri]);
      row.forEach(function (cell) {
        out.push('<w:tc' + attrsStr(cell.tcAttrs) + '>');
        out.push(cell.tcPrRaw || '<w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>');
        if (!cell.blocks.length) out.push('<w:p/>');
        else out.push(serializeBlockList(cell.blocks, opts));
        out.push('</w:tc>');
      });
      out.push('</w:tr>');
    });
    out.push('</w:tbl>');
    return out.join('');
  }

  function serializeBlock(block, opts) {
    if (block.type === 'paragraph') return serializeParagraph(block, opts);
    if (block.type === 'table') return serializeTable(block, opts);
    return block.xml || '';
  }

  // Serialize a block list, re-wrapping consecutive blocks that live inside
  // the same block-level content control (<w:sdt>). One wrapper level is
  // peeled per recursion so nested controls nest correctly.
  function serializeBlockList(blocks, opts) {
    var out = '';
    var i = 0;
    while (i < blocks.length) {
      var b = blocks[i];
      var stack = Array.isArray(b.sdtStack) ? b.sdtStack : [];
      if (!stack.length) { out += serializeBlock(b, opts); i++; continue; }
      var outerKey = sdtKey([stack[0]]);
      var group = [];
      while (i < blocks.length) {
        var s2 = Array.isArray(blocks[i].sdtStack) ? blocks[i].sdtStack : [];
        if (!s2.length || sdtKey([s2[0]]) !== outerKey) break;
        group.push(blocks[i]);
        i++;
      }
      var inner = group.map(function (g) {
        var copy = Object.assign({}, g, { sdtStack: (g.sdtStack || []).slice(1) });
        return copy;
      });
      var ex = '';
      (stack[0].extra || []).forEach(function (x) { ex += x; });
      out += '<w:sdt>' + (stack[0].pr || '') + '<w:sdtContent>' +
        serializeBlockList(inner, opts) + ex + '</w:sdtContent></w:sdt>';
    }
    return out;
  }

  function serializeDocx(doc) {
    // Proof anchors (ticket #23): stamp w14:paraId on the top-level
    // blocks and rebuild the anchor map before the body is serialized,
    // so the stamped attributes are in the emitted XML. Proof-less
    // documents are untouched by ensureAnchors.
    ensureAnchors(doc);
    var bodyInner = serializeBlockList(doc.blocks);
    if (doc.sectPr || doc.page) {
      bodyInner += serializeSectPr(doc.page || parseSectPr(null));
    }
    // Header/footer, footnote and comment parts: rewritten from the model
    // only when the model disagrees with the stored bytes (syncPart), so
    // untouched parts stay byte-identical and edited ones round-trip.
    (doc.headers || []).forEach(function (hf) {
      syncPart(doc, 'word/' + hf.part, serializeHeaderFooterPart(hf, 'hdr'));
    });
    (doc.footers || []).forEach(function (hf) {
      syncPart(doc, 'word/' + hf.part, serializeHeaderFooterPart(hf, 'ftr'));
    });
    if ((doc.footnotes || []).length) syncPart(doc, 'word/footnotes.xml', serializeFootnotesPart(doc));
    if ((doc.comments || []).length) syncPart(doc, 'word/comments.xml', serializeCommentsPart(doc));
    var rootAttrs = withRns(doc.rootAttrs, bodyInner);
    var openTag = '<w:document';
    rootAttrs.forEach(function (a) { openTag += ' ' + a[0] + '="' + X.escapeAttr(a[1]) + '"'; });
    openTag += '>';
    var xmlStr = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      openTag + '<w:body>' + bodyInner + '</w:body></w:document>';

    // Replace document.xml in place: every other part keeps its bytes and
    // its position in the package (the old code rebuilt the map with
    // document.xml moved last).
    var entries = new Map();
    doc.entries.forEach(function (v, k) {
      var data = v && v.data ? v.data : v;
      entries.set(k, k === 'word/document.xml' ? new TextEncoder().encode(xmlStr) : data);
    });
    if (!entries.has('word/document.xml')) entries.set('word/document.xml', new TextEncoder().encode(xmlStr));
    // Proof chain (Fase 2): persist the provenance store as its own part,
    // but only when the document actually carries proof — documents without
    // it serialize byte-identically to before. The part needs a content
    // type, so register the .json default when it is missing.
    var needJsonCt = false;
    if (doc.proof && doc.proof.version === 1 && doc.proof.refs
        && typeof doc.proof.refs === 'object' && Object.keys(doc.proof.refs).length) {
      entries.set('dock/proof.json', new TextEncoder().encode(JSON.stringify(doc.proof)));
      needJsonCt = true;
    }
    if (doc.commentThreads && typeof doc.commentThreads === 'object' && Object.keys(doc.commentThreads).length) {
      entries.set('dock/comments-meta.json', new TextEncoder().encode(JSON.stringify(doc.commentThreads)));
      needJsonCt = true;
    } else {
      entries.delete('dock/comments-meta.json');
    }
    if (doc.watermark && doc.watermark.text) {
      entries.set('dock/watermark.json', new TextEncoder().encode(JSON.stringify(doc.watermark)));
      needJsonCt = true;
    } else {
      entries.delete('dock/watermark.json');
    }
    if (doc.auditSeal && doc.auditSeal.digest) {
      entries.set('dock/audit-seal.json', new TextEncoder().encode(JSON.stringify(doc.auditSeal)));
      needJsonCt = true;
    } else {
      entries.delete('dock/audit-seal.json');
    }
    if (doc.signatures && Object.keys(doc.signatures).length) {
      entries.set('dock/signatures.json', new TextEncoder().encode(JSON.stringify(doc.signatures)));
      needJsonCt = true;
    } else {
      entries.delete('dock/signatures.json');
    }
    if (needJsonCt) {
      var ctEntry = entries.get('[Content_Types].xml');
      if (ctEntry) {
        try {
          var ct = new TextDecoder().decode(ctEntry.data || ctEntry);
          if (ct.indexOf('Extension="json"') === -1 && ct.indexOf('</Types>') !== -1) {
            ct = ct.replace('</Types>',
              '<Default Extension="json" ContentType="application/json"/></Types>');
            entries.set('[Content_Types].xml', new TextEncoder().encode(ct));
          }
        } catch (e) { /* keep the part even if the content types cannot be updated */ }
      }
    }
    return ns.zip.writeZip(entries);
  }

  // --- numbering injection ---------------------------------------------------

  var BULLET_ABSTRACT = '<w:abstractNum w:abstractNumId="__ID__">' +
    '<w:multiLevelType w:val="hybridMultilevel"/>' +
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/>' +
    '<w:lvlText w:val="\u2022"/><w:lvlJc w:val="left"/>' +
    '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>' +
    '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/>' +
    '<w:lvlText w:val="o"/><w:lvlJc w:val="left"/>' +
    '<w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl>' +
    '<w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="bullet"/>' +
    '<w:lvlText w:val="\u25aa"/><w:lvlJc w:val="left"/>' +
    '<w:pPr><w:ind w:left="2160" w:hanging="360"/></w:pPr></w:lvl>' +
    '</w:abstractNum>';

  var DECIMAL_ABSTRACT = '<w:abstractNum w:abstractNumId="__ID__">' +
    '<w:multiLevelType w:val="hybridMultilevel"/>' +
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/>' +
    '<w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>' +
    '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>' +
    '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/>' +
    '<w:lvlText w:val="%2)"/><w:lvlJc w:val="left"/>' +
    '<w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl>' +
    '<w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="lowerRoman"/>' +
    '<w:lvlText w:val="%3."/><w:lvlJc w:val="left"/>' +
    '<w:pPr><w:ind w:left="2160" w:hanging="360"/></w:pPr></w:lvl>' +
    '</w:abstractNum>';

  // --- styles part ---------------------------------------------------------
  // The styles the model references (Title, Heading1-3) must be defined in
  // word/styles.xml, or other applications treat those paragraphs as Normal:
  // LibreOffice's docx import maps an undefined pStyle to Standard, so the
  // heading structure is silently lost on any round-trip through it (proven
  // by the universal-import ODT fixture: every heading came back Standard).
  // The definitions below are Word's built-in defaults (no colour, so the
  // rendered look does not change) — just enough for the styles to exist
  // and be recognised. Only documents that lack the part gain it; a parsed
  // document keeps its own styles.xml byte-identical (fidelity).
  var STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:docDefaults>' +
    '<w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/>' +
    '<w:sz w:val="22"/><w:szCs w:val="22"/>' +
    '<w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>' +
    '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
    '</w:docDefaults>' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal">' +
    '<w:name w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Title">' +
    '<w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:spacing w:before="240" w:after="240"/></w:pPr>' +
    '<w:rPr><w:b/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading1">' +
    '<w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="480" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>' +
    '<w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading2">' +
    '<w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="200" w:after="120"/><w:outlineLvl w:val="1"/></w:pPr>' +
    '<w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading3">' +
    '<w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
    '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="200" w:after="120"/><w:outlineLvl w:val="2"/></w:pPr>' +
    '<w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>' +
    '</w:styles>';

  /**
   * Ensure the document carries word/styles.xml (with the content-type
   * override and the document.xml.rels link). Returns true when the part
   * was added. Called from the document-creation path (blocks.newDoc) so
   * engine-built documents are interoperable; serializeDocx deliberately
   * does NOT call it — a parsed document keeps its package shape.
   */
  function ensureStyles(doc) {
    if (!doc.entries) return false;
    if (doc.entries.get('word/styles.xml')) return false;
    doc.entries.set('word/styles.xml', { data: new TextEncoder().encode(STYLES_XML) });
    ensurePartContentType(doc, 'styles.xml',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml');
    var rels = parseRels(doc);
    var hasStyles = false;
    rels.forEach(function (rel) {
      if (rel.type && rel.type.indexOf('/styles') !== -1) hasStyles = true;
    });
    if (!hasStyles) {
      // Stable, non-numeric id: the styles part is document infrastructure
      // added at creation, and it must not renumber the content
      // relationships (images, headers, ...) that take rId1, rId2, ...
      // after it — those ids are observed by existing tests and tooling.
      rels.set('rIdStyles', {
        type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
        target: 'styles.xml',
        targetMode: null,
      });
      writeRels(doc);
    }
    return true;
  }

  /**
   * Ensure the document has numbering definitions for bullets and decimal lists.
   * Returns { bullet: numId, decimal: numId }. Existing numbering definitions are
   * preserved; new parts are added to the package only when needed.
   */
  function ensureNumbering(doc) {
    if (doc._numberingIds) return doc._numberingIds;

    var existing = doc.entries.get('word/numbering.xml');
    var xmlStr = existing ? new TextDecoder().decode(existing.data) : null;
    var nextAbstract = 0;
    var nextNum = 1;

    if (xmlStr) {
      var ids = [], m;
      var re = /w:abstractNumId="(\d+)"/g;
      while ((m = re.exec(xmlStr))) ids.push(parseInt(m[1], 10));
      nextAbstract = ids.length ? Math.max.apply(null, ids) + 1 : 0;
      var numIds = [];
      var re2 = /<w:num w:numId="(\d+)"/g;
      while ((m = re2.exec(xmlStr))) numIds.push(parseInt(m[1], 10));
      nextNum = numIds.length ? Math.max.apply(null, numIds) + 1 : 1;
    }

    var absBullet = nextAbstract, absDecimal = nextAbstract + 1;
    var numBullet = nextNum, numDecimal = nextNum + 1;

    var abstractChunk =
      BULLET_ABSTRACT.replace('__ID__', String(absBullet)) +
      DECIMAL_ABSTRACT.replace('__ID__', String(absDecimal));
    var numChunk =
      '<w:num w:numId="' + numBullet + '"><w:abstractNumId w:val="' + absBullet + '"/></w:num>' +
      '<w:num w:numId="' + numDecimal + '"><w:abstractNumId w:val="' + absDecimal + '"/></w:num>';

    var newXml;
    if (xmlStr) {
      // <w:num> elements must follow every <w:abstractNum>; insert abstract
      // definitions before the first <w:num and nums before </w:numbering>.
      var firstNum = xmlStr.indexOf('<w:num ');
      if (firstNum === -1) {
        newXml = xmlStr.replace('</w:numbering>', abstractChunk + numChunk + '</w:numbering>');
      } else {
        newXml = xmlStr.slice(0, firstNum) + abstractChunk + xmlStr.slice(firstNum)
          .replace('</w:numbering>', numChunk + '</w:numbering>');
      }
    } else {
      newXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        abstractChunk + numChunk + '</w:numbering>';
    }

    doc.entries.set('word/numbering.xml', { data: new TextEncoder().encode(newXml) });
    patchContentTypes(doc);
    patchRels(doc);

    doc.numbering = parseNumbering(newXml);
    doc._numberingIds = { bullet: numBullet, decimal: numDecimal };
    return doc._numberingIds;
  }

  function patchContentTypes(doc) {
    var ct = doc.entries.get('[Content_Types].xml');
    if (!ct) return;
    var s = new TextDecoder().decode(ct.data);
    if (s.indexOf('/word/numbering.xml') !== -1) return;
    s = s.replace('</Types>',
      '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>');
    doc.entries.set('[Content_Types].xml', { data: new TextEncoder().encode(s) });
  }

  function patchRels(doc) {
    var rels = doc.entries.get('word/_rels/document.xml.rels');
    if (!rels) {
      // A fresh document has no rels part yet: create it with the numbering
      // relationship instead of leaving numbering.xml unreferenced (Word
      // reads numbering through this relationship; without it lists may not
      // render). The image insert creates the same part the same way, so
      // either operation order ends with both relationships present.
      var created = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rIdDockNum1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
        '</Relationships>';
      doc.entries.set('word/_rels/document.xml.rels', { data: new TextEncoder().encode(created) });
      doc.rels = null;
      return;
    }
    var s = new TextDecoder().decode(rels.data);
    if (s.indexOf('numbering.xml') !== -1) return;
    s = s.replace('</Relationships>',
      '<Relationship Id="rIdDockNum1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>');
    doc.entries.set('word/_rels/document.xml.rels', { data: new TextEncoder().encode(s) });
    // The rels part changed under the parseRels cache: drop the cache so a
    // later image insert re-reads the part instead of overwriting this rel.
    doc.rels = null;
  }

  ns.docx = {
    parseDocx: parseDocx,
    serializeDocx: serializeDocx,
    parseParagraph: parseParagraph,
    serializeParagraph: serializeParagraph,
    serializeBlock: serializeBlock,
    parseSectPr: parseSectPr,
    serializeSectPr: serializeSectPr,
    levelFor: levelFor,
    abstractFor: abstractFor,
    ensureNumbering: ensureNumbering,
    ensureStyles: ensureStyles,
    nextId: nextId,
    EMU_PER_PX: EMU_PER_PX,
    parseDrawing: parseDrawing,
    serializeDrawing: serializeDrawing,
    parseRels: parseRels,
    parseRelsPart: parseRelsPart,
    addRelationship: addRelationship,
    ensurePartContentType: ensurePartContentType,
    nextPartName: nextPartName,
    detectToc: detectToc,
    sniffImage: sniffImage,
    addImageMedia: addImageMedia,
    imageDataUrl: imageDataUrl,
    setHeaderFooter: setHeaderFooter,
    createBlankDoc: function (opts) {
      opts = opts || {};
      var enc = new TextEncoder();
      var ctXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>';
      var rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>';
      var docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
      var blocks = [];
      if (opts.title) {
        blocks.push({ type: 'paragraph', id: nextId(), style: 'Title', runs: [{ text: String(opts.title) }], inlines: [] });
      }
      if (Array.isArray(opts.paragraphs) && opts.paragraphs.length) {
        opts.paragraphs.forEach(function (text) {
          blocks.push({ type: 'paragraph', id: nextId(), style: null, runs: [{ text: String(text) }], inlines: [] });
        });
      } else {
        blocks.push({ type: 'paragraph', id: nextId(), style: null, runs: [{ text: '' }], inlines: [] });
      }
      var entries = new Map([
        ['[Content_Types].xml', { data: enc.encode(ctXml) }],
        ['_rels/.rels', { data: enc.encode(rootRels) }],
        ['word/_rels/document.xml.rels', { data: enc.encode(docRels) }],
        ['word/document.xml', { data: enc.encode('') }],
      ]);
      var doc = {
        blocks: blocks,
        sectPr: null,
        page: parseSectPr(null),
        numbering: { abstract: [], nums: {} },
        rootAttrs: [
          ['xmlns:w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'],
          ['xmlns:r', RELS_NS],
        ],
        entries: entries,
        rels: null,
        headers: [],
        footers: [],
        footnotes: [],
        comments: [],
        toc: null,
      };
      if (opts.page === 'A4' || opts.page === 'a4') {
        doc.page.width = 11906; doc.page.height = 16838; doc.page.edited = true;
      }
      ensureStyles(doc);
      return doc;
    },
  };
})(globalThis.DockAnything = globalThis.DockAnything || {});