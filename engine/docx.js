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
 *                 delAuthor, delDate, delId, delExtra }
 *   page      = { w, h, orient, top, right, bottom, left, header, footer, cols }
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
    for (var i = 0; i < r.children.length; i++) {
      var c = r.children[i];
      if (c.type !== 'el') { if (c.type === 'text') text += c.value; continue; }
      if (c.name === W + 'rPr') continue;
      if (c.name === W + 't' || c.name === W + 'delText') { text += X.textOf(c); continue; }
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
      unknown.push(X.serializeXml(c));
    }
    var run = { text: text };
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

  function parseParagraph(p, id) {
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

    var ctx = { track: null, author: null, date: null, id: null, extra: null };
    parseInlineList(p.children, block, ctx, null, function (xml) {
      block.inlines.push({ at: block.runs.length, xml: xml });
    });
    return block;
  }

  function tagSdt(b, sdtStack) {
    if (Array.isArray(sdtStack) && sdtStack.length) b.sdtStack = sdtStack.slice();
  }

  // Parse block-level children of w:body (or of a table cell) into blocks.
  // Block-level content controls (<w:sdt> wrapping paragraphs) are unwrapped
  // so their text is visible to the model, and the wrapper is re-emitted by
  // serializeBlockList; an sdt with no parsable blocks stays verbatim.
  function parseBlockChildren(children, sdtStack, onSectPr) {
    var blocks = [];
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (c.type === 'comment') {
        blocks.push({ type: 'raw', id: nextId(), xml: '<!--' + c.value + '-->' });
        continue;
      }
      if (c.type !== 'el') continue;
      if (c.name === W + 'p') {
        var pb = parseParagraph(c);
        tagSdt(pb, sdtStack);
        blocks.push(pb);
      } else if (c.name === W + 'tbl') {
        var tb = parseTable(c);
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
          var inner = parseBlockChildren(content.children, (sdtStack || []).concat([info]), null);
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

  function parseTable(tbl) {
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
        }), null, null);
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
    };
    if (!sectPr) return page;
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
    parts.push('<w:pgSz w:w="' + page.w + '" w:h="' + page.h + '"' +
      (page.orient === 'landscape' ? ' w:orient="landscape"' : '') + '/>');
    parts.push('<w:pgMar w:top="' + page.top + '" w:right="' + page.right +
      '" w:bottom="' + page.bottom + '" w:left="' + page.left +
      '" w:header="' + (page.header != null ? page.header : 720) +
      '" w:footer="' + (page.footer != null ? page.footer : 720) +
      '" w:gutter="0"/>');
    if (page.cols && page.cols > 1) parts.push('<w:cols w:num="' + page.cols + '"/>');
    return '<w:sectPr>' + parts.join('') + '</w:sectPr>';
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
      var proofEntry = entries.get('dock/proof.json');
      if (proofEntry) {
        try {
          var proof = JSON.parse(new TextDecoder().decode(proofEntry.data));
          if (proof && proof.version === 1 && proof.refs && typeof proof.refs === 'object') {
            doc.proof = proof;
          }
        } catch (e) { /* no proof — verify proceeds without provenance */ }
      }

      doc.blocks = parseBlockChildren(body.children, null, function (c) {
        doc.sectPr = X.serializeXml(c);
        doc.page = parseSectPr(c);
      });
      if (!doc.page) doc.page = parseSectPr(null);
      return doc;
    });
  }

  function serializeParagraph(block) {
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
      out.push(serializeRun(runs[i], !!runs[i].delAuthor));
    }
    emitInlinesUpTo(Infinity);
    for (var c2 = stack.length - 1; c2 >= 0; c2--) out.push(closeWrapper(stack[c2]));
    stack.length = 0;

    var body = out.join('');
    if (!body) body = '<w:r><w:t xml:space="preserve"></w:t></w:r>';
    return '<w:p' + attrsStr(block.pAttrs) + '>' + pPr + body + '</w:p>';
  }

  function serializeRun(run, isDel) {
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
    if (!parts.length) parts.push(isDel ? '<w:delText/>' : '<w:t/>');
    (run.unknownRaw || []).forEach(function (u) { parts.push(u); });
    return '<w:r' + attrsStr(run.rAttrs) + '>' + rPr + parts.join('') + '</w:r>';
  }

  function serializeTable(table) {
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
        else out.push(serializeBlockList(cell.blocks));
        out.push('</w:tc>');
      });
      out.push('</w:tr>');
    });
    out.push('</w:tbl>');
    return out.join('');
  }

  function serializeBlock(block) {
    if (block.type === 'paragraph') return serializeParagraph(block);
    if (block.type === 'table') return serializeTable(block);
    return block.xml || '';
  }

  // Serialize a block list, re-wrapping consecutive blocks that live inside
  // the same block-level content control (<w:sdt>). One wrapper level is
  // peeled per recursion so nested controls nest correctly.
  function serializeBlockList(blocks) {
    var out = '';
    var i = 0;
    while (i < blocks.length) {
      var b = blocks[i];
      var stack = Array.isArray(b.sdtStack) ? b.sdtStack : [];
      if (!stack.length) { out += serializeBlock(b); i++; continue; }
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
        serializeBlockList(inner) + ex + '</w:sdtContent></w:sdt>';
    }
    return out;
  }

  function serializeDocx(doc) {
    var bodyInner = serializeBlockList(doc.blocks);
    if (doc.sectPr || doc.page) {
      bodyInner += serializeSectPr(doc.page || parseSectPr(null));
    }
    var rootAttrs = doc.rootAttrs && doc.rootAttrs.length
      ? doc.rootAttrs
      : [['xmlns:w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main']];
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
    if (doc.proof && doc.proof.version === 1 && doc.proof.refs
        && typeof doc.proof.refs === 'object' && Object.keys(doc.proof.refs).length) {
      entries.set('dock/proof.json', new TextEncoder().encode(JSON.stringify(doc.proof)));
      var ctEntry = entries.get('[Content_Types].xml');
      if (ctEntry) {
        try {
          var ct = new TextDecoder().decode(ctEntry.data);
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
    if (!rels) return;
    var s = new TextDecoder().decode(rels.data);
    if (s.indexOf('numbering.xml') !== -1) return;
    s = s.replace('</Relationships>',
      '<Relationship Id="rIdDockNum1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>');
    doc.entries.set('word/_rels/document.xml.rels', { data: new TextEncoder().encode(s) });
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
    nextId: nextId,
  };
})(globalThis.DockAnything = globalThis.DockAnything || {});