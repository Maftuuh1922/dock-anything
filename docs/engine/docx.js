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
 *                 shading, pageBreakBefore, pPrRaw, runs, inlines }
 *   table     = { type:'table', id, rows: [[cell]], tblPrRaw, tblGrid }
 *   cell      = { tcPrRaw, blocks }
 *   Run       = { text, bold, italic, underline, strike, superscript, subscript,
 *                 color, size, font, highlight, link, insAuthor, insDate, delAuthor, delDate }
 *   page      = { w, h, orient, top, right, bottom, left, header, footer, cols }
 */
(function (ns) {
  'use strict';

  var X = ns.xml;
  var W = 'w:';

  var uid = 0;
  function nextId() { return 'dk' + (++uid); }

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

  function parseRun(r, ctx) {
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
        text += X.attr(c, W + 'type') === 'page' ? '\n\u000c' : '\n';
        continue;
      }
      if (c.name === W + 'tab') { text += '\t'; continue; }
      if (c.name === W + 'noBreakHyphen') { text += '-'; continue; }
      unknown.push(X.serializeXml(c));
    }
    var run = { text: text };
    for (var k in fmt) if (k !== 'rPrRaw' && fmt[k]) run[k] = fmt[k];
    run.rPrRaw = fmt.rPrRaw || null;
    if (unknown.length) run.unknownRaw = unknown;
    if (ctx.track === 'ins') { run.insAuthor = ctx.author; run.insDate = ctx.date; }
    if (ctx.track === 'del') { run.delAuthor = ctx.author; run.delDate = ctx.date; }
    return run;
  }

  function twips(el, attr) {
    if (!el) return null;
    var v = X.attr(el, W + (attr || 'val'));
    if (v === null || v === undefined || v === '') return null;
    var n = parseInt(v, 10);
    return Number.isFinite(n) ? n : null;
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
      runs: [],
      inlines: [], // raw XML for unmodeled inline children, {at, xml}
    };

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

    var ctx = { track: null, author: null, date: null };
    var runIndex = 0;
    for (var i = 0; i < p.children.length; i++) {
      var c = p.children[i];
      if (c.type !== 'el') continue;
      if (c.name === W + 'pPr') continue;

      if (c.name === W + 'r') {
        block.runs.push(parseRun(c, ctx));
        runIndex++;
      } else if (c.name === W + 'ins' || c.name === W + 'del') {
        var prev = { track: ctx.track, author: ctx.author, date: ctx.date };
        ctx.track = c.name === W + 'ins' ? 'ins' : 'del';
        ctx.author = X.attr(c, W + 'author') || 'unknown';
        ctx.date = X.attr(c, W + 'date') || '';
        for (var j = 0; j < c.children.length; j++) {
          if (c.children[j].type === 'el' && c.children[j].name === W + 'r') {
            block.runs.push(parseRun(c.children[j], ctx));
            runIndex++;
          }
        }
        ctx = prev;
      } else if (c.name === W + 'hyperlink') {
        for (var h = 0; h < c.children.length; h++) {
          if (c.children[h].type === 'el' && c.children[h].name === W + 'r') {
            var hr = parseRun(c.children[h], ctx);
            hr.link = X.attr(c, 'r:id') || X.attr(c, W + 'anchor') || '';
            block.runs.push(hr);
            runIndex++;
          }
        }
      } else if (c.name === W + 'bookmarkStart' || c.name === W + 'bookmarkEnd' ||
                 c.name === W + 'proofErr') {
        // Structural markers: drop them (harmless; Word re-creates as needed).
        continue;
      } else {
        block.inlines.push({ at: runIndex, xml: X.serializeXml(c) });
      }
    }
    return block;
  }

  // --- table parsing ---------------------------------------------------------

  function parseTable(tbl) {
    var table = { type: 'table', id: nextId(), tblPrRaw: null, tblGrid: null, rows: [] };
    var tblPr = X.firstNamed(tbl, W + 'tblPr');
    if (tblPr) table.tblPrRaw = X.serializeXml(tblPr);
    var grid = X.firstNamed(tbl, W + 'tblGrid');
    if (grid) table.tblGrid = X.serializeXml(grid);

    for (var i = 0; i < tbl.children.length; i++) {
      var tr = tbl.children[i];
      if (tr.type !== 'el' || tr.name !== W + 'tr') continue;
      var row = [];
      for (var j = 0; j < tr.children.length; j++) {
        var tc = tr.children[j];
        if (tc.type !== 'el' || tc.name !== W + 'tc') continue;
        var cell = { tcPrRaw: null, blocks: [] };
        var tcPr = X.firstNamed(tc, W + 'tcPr');
        if (tcPr) cell.tcPrRaw = X.serializeXml(tcPr);
        for (var k = 0; k < tc.children.length; k++) {
          var cc = tc.children[k];
          if (cc.type !== 'el') continue;
          if (cc.name === W + 'p') cell.blocks.push(parseParagraph(cc));
          else if (cc.name === W + 'tbl') cell.blocks.push(parseTable(cc));
          else cell.blocks.push({ type: 'raw', id: nextId(), xml: X.serializeXml(cc) });
        }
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

      for (var i = 0; i < body.children.length; i++) {
        var c = body.children[i];
        if (c.type !== 'el') continue;
        if (c.name === W + 'p') doc.blocks.push(parseParagraph(c));
        else if (c.name === W + 'tbl') doc.blocks.push(parseTable(c));
        else if (c.name === W + 'sectPr') {
          doc.sectPr = X.serializeXml(c);
          doc.page = parseSectPr(c);
        } else doc.blocks.push({ type: 'raw', id: nextId(), xml: X.serializeXml(c) });
      }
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
    var i = 0;
    var runs = block.runs;
    while (i < runs.length) {
      var r = runs[i];

      if (r.insAuthor) {
        var author = r.insAuthor, date = r.insDate || '';
        var group = [];
        while (i < runs.length && runs[i].insAuthor === author) { group.push(runs[i]); i++; }
        out.push('<w:ins w:id="' + (uid + 1000) + '" w:author="' + X.escapeAttr(author) +
          '" w:date="' + X.escapeAttr(date) + '">');
        group.forEach(function (g) { out.push(serializeRun(g)); });
        out.push('</w:ins>');
        continue;
      }
      if (r.delAuthor) {
        var dAuthor = r.delAuthor, dDate = r.delDate || '';
        var dGroup = [];
        while (i < runs.length && runs[i].delAuthor === dAuthor) { dGroup.push(runs[i]); i++; }
        out.push('<w:del w:id="' + (uid + 2000) + '" w:author="' + X.escapeAttr(dAuthor) +
          '" w:date="' + X.escapeAttr(dDate) + '">');
        dGroup.forEach(function (g) { out.push(serializeRun(g, true)); });
        out.push('</w:del>');
        continue;
      }
      out.push(serializeRun(r));
      i++;
    }

    // raw inlines anchored after the last run
    (block.inlines || []).forEach(function (inl) {
      if (inl.at >= runs.length) out.push(inl.xml);
    });

    var body = out.join('');
    if (!body) body = '<w:r><w:t xml:space="preserve"></w:t></w:r>';
    return '<w:p>' + pPr + body + '</w:p>';
  }

  function serializeRun(run, isDel) {
    var rPr = '';
    if (run.rPrRaw && !run.rPrEdited) rPr = run.rPrRaw;
    else rPr = serializeRPr(run);
    var parts = [];
    var text = run.text == null ? '' : String(run.text);
    var segments = text.split('\n');
    segments.forEach(function (seg, idx) {
      if (idx > 0) parts.push('<w:br/>');
      var tabs = seg.split('\t');
      tabs.forEach(function (t, ti) {
        if (ti > 0) parts.push('<w:tab/>');
        if (t !== '') {
          var tag = isDel ? 'w:delText' : 'w:t';
          var preserve = /^\s|\s$/.test(t) ? ' xml:space="preserve"' : '';
          parts.push('<' + tag + preserve + '>' + X.escapeText(t) + '</' + tag + '>');
        }
      });
    });
    if (!parts.length) parts.push(isDel ? '<w:delText/>' : '<w:t/>');
    (run.unknownRaw || []).forEach(function (u) { parts.push(u); });
    return '<w:r>' + rPr + parts.join('') + '</w:r>';
  }

  function serializeTable(table) {
    var out = ['<w:tbl>'];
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
    table.rows.forEach(function (row) {
      out.push('<w:tr>');
      row.forEach(function (cell) {
        out.push('<w:tc>');
        out.push(cell.tcPrRaw || '<w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>');
        if (!cell.blocks.length) out.push('<w:p/>');
        else cell.blocks.forEach(function (b) { out.push(serializeBlock(b)); });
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


var DEFAULT_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:docDefaults><w:rPrDefault><w:rPr>' +
  '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/>' +
  '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>' +
  '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
  '</w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>' +
  '<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="0" w:after="240"/><w:contextualSpacing/></w:pPr>' +
  '<w:rPr><w:b/><w:sz w:val="56"/><w:szCs w:val="56"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/>' +
  '<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="0" w:after="200"/></w:pPr>' +
  '<w:rPr><w:color w:val="595959"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>' +
  '<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="60"/><w:outlineLvl w:val="0"/></w:pPr>' +
  '<w:rPr><w:b/><w:color w:val="2F5496"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>' +
  '<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="40"/><w:outlineLvl w:val="1"/></w:pPr>' +
  '<w:rPr><w:b/><w:color w:val="2F5496"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/>' +
  '<w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="40"/><w:outlineLvl w:val="2"/></w:pPr>' +
  '<w:rPr><w:b/><w:color w:val="1F3864"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/>' +
  '<w:qFormat/><w:pPr><w:ind w:left="720"/><w:spacing w:before="120" w:after="120"/></w:pPr>' +
  '<w:rPr><w:i/><w:color w:val="404040"/></w:rPr></w:style>' +
  '<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/>' +
  '<w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>' +
  '<w:tblPr><w:tblBorders>' +
  '<w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '<w:left w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '<w:right w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
  '</w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/>' +
  '<w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>' +
  '</w:styles>';

var REL_TYPES = {
  styles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
  numbering: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering',
};
var CT_TYPES = {
  styles: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml',
  numbering: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml',
};

/** Add a package part override to [Content_Types].xml when it is missing. */
function ensureContentType(entries, part, type) {
  var ct = entries.get('[Content_Types].xml');
  if (!ct) return;
  var s = new TextDecoder().decode(ct);
  if (s.indexOf('PartName="/' + part + '"') !== -1) return;
  s = s.replace('</Types>', '<Override PartName="/' + part + '" ContentType="' + type + '"/></Types>');
  entries.set('[Content_Types].xml', new TextEncoder().encode(s));
}

/** Ensure word/_rels/document.xml.rels points at styles (and numbering). */
function ensureRels(entries, wantNumbering) {
  var key = 'word/_rels/document.xml.rels';
  var s = entries.has(key)
    ? new TextDecoder().decode(entries.get(key))
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  var ids = [];
  var m;
  var re = /Id="([^"]+)"/g;
  while ((m = re.exec(s))) ids.push(m[1]);
  function nextId() { var i = 1; while (ids.indexOf('rId' + i) !== -1) i++; ids.push('rId' + i); return 'rId' + i; }
  function add(type, target) {
    if (s.indexOf('Target="' + target + '"') !== -1) return;
    s = s.replace('</Relationships>',
      '<Relationship Id="' + nextId() + '" Type="' + type + '" Target="' + target + '"/></Relationships>');
  }
  add(REL_TYPES.styles, 'styles.xml');
  if (wantNumbering) add(REL_TYPES.numbering, 'numbering.xml');
  entries.set(key, new TextEncoder().encode(s));
}

  function serializeDocx(doc) {
    var bodyInner = doc.blocks.map(serializeBlock).join('');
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

    // Copy every original part, replacing only document.xml.
    var entries = new Map();
    doc.entries.forEach(function (v, k) { if (k !== 'word/document.xml') entries.set(k, v.data); });
    entries.set('word/document.xml', new TextEncoder().encode(xmlStr));

    // A document without styles.xml renders every heading as Normal in Word, and
    // without the rels/content-type overrides Word may ignore numbering entirely.
    if (!entries.has('word/styles.xml')) entries.set('word/styles.xml', new TextEncoder().encode(DEFAULT_STYLES));
    ensureContentType(entries, 'word/styles.xml', CT_TYPES.styles);
    if (entries.has('word/numbering.xml')) ensureContentType(entries, 'word/numbering.xml', CT_TYPES.numbering);
    ensureRels(entries, entries.has('word/numbering.xml'));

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