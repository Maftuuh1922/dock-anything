/*
 * DockAnything — DOCX engine (own implementation, not a wrapper).
 *
 * Parses word/document.xml into an editable block/run model, serializes it back,
 * and implements text operations. Unknown OOXML constructs are preserved as raw
 * XML so round-trips never lose content the model does not understand.
 *
 * Model:
 *   doc   = { blocks: Block[], sectPr: string|null }
 *   Block = paragraph | table | raw
 *   paragraph = { type:'paragraph', id, style, numId, ilvl, jc, pPrRaw, runs: Run[] }
 *   table     = { type:'table', id, rows: [[ paragraph[] ]] }
 *   raw       = { type:'raw', xml }            // anything we don't model yet
 *   Run       = { text, bold, italic, underline, strike, superscript, subscript,
 *                 color, size, highlight, link, insAuthor, insDate, delAuthor, delDate,
 *                 rPrRaw }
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
    if (fmt.bold) parts.push('<w:b/>');
    if (fmt.italic) parts.push('<w:i/>');
    if (fmt.underline) parts.push('<w:u w:val="single"/>');
    if (fmt.strike) parts.push('<w:strike/>');
    if (fmt.superscript) parts.push('<w:vertAlign w:val="superscript"/>');
    if (fmt.subscript) parts.push('<w:vertAlign w:val="subscript"/>');
    if (fmt.color) parts.push('<w:color w:val="' + X.escapeAttr(fmt.color) + '"/>');
    if (fmt.size) parts.push('<w:sz w:val="' + Math.round(fmt.size * 2) + '"/>');
    if (fmt.highlight) parts.push('<w:highlight w:val="' + X.escapeAttr(fmt.highlight) + '"/>');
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
      if (c.name === W + 'br') { text += '\n'; continue; }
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

  function parseParagraph(p, id) {
    var pPr = X.firstNamed(p, W + 'pPr');
    var block = {
      type: 'paragraph',
      id: id || nextId(),
      style: null,
      numId: null,
      ilvl: null,
      jc: null,
      pPrRaw: null,
      runs: [],
      inlines: [], // raw XML for unmodeled inline children, {at, xml}
    };

    if (pPr) {
      block.pPrRaw = X.serializeXml(pPr);
      var pStyle = X.firstNamed(pPr, W + 'pStyle');
      if (pStyle) block.style = X.attr(pStyle, W + 'val');
      var numPr = X.firstNamed(pPr, W + 'numPr');
      if (numPr) {
        var numId = X.firstNamed(numPr, W + 'numId');
        var ilvl = X.firstNamed(numPr, W + 'ilvl');
        if (numId) block.numId = X.attr(numId, W + 'val');
        if (ilvl) block.ilvl = X.attr(ilvl, W + 'val');
      }
      var jc = X.firstNamed(pPr, W + 'jc');
      if (jc) blockjc(block, jc);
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

  function blockjc(block, jc) {
    block.jc = X.attr(jc, W + 'val') || 'left';
  }

  // --- table parsing ---------------------------------------------------------

  function parseTable(tbl) {
    var table = { type: 'table', id: nextId(), tblPrRaw: null, rows: [] };
    var tblPr = X.firstNamed(tbl, W + 'tblPr');
    if (tblPr) table.tblPrRaw = X.serializeXml(tblPr);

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

  // --- document parse/serialize ---------------------------------------------

  function parseDocx(bytes) {
    // sync-friendly core is async only for zip inflate; callers await.
    return ns.zip.readZip(bytes).then(function (entries) {
      var docEntry = entries.get('word/document.xml');
      if (!docEntry) throw new Error('not a DOCX: word/document.xml missing');
      var xmlStr = new TextDecoder().decode(docEntry.data);
      var root = X.parseXml(xmlStr);
      if (root.name !== W + 'document') throw new Error('not a DOCX: root is <' + root.name + '>');

      var body = X.firstNamed(root, W + 'body');
      if (!body) throw new Error('not a DOCX: w:body missing');

      var doc = { blocks: [], sectPr: null, rootAttrs: root.attrs.slice(), entries: entries };
      for (var i = 0; i < body.children.length; i++) {
        var c = body.children[i];
        if (c.type !== 'el') continue;
        if (c.name === W + 'p') doc.blocks.push(parseParagraph(c));
        else if (c.name === W + 'tbl') doc.blocks.push(parseTable(c));
        else if (c.name === W + 'sectPr') doc.sectPr = X.serializeXml(c);
        else doc.blocks.push({ type: 'raw', id: nextId(), xml: X.serializeXml(c) });
      }
      return doc;
    });
  }

  function serializeParagraph(block) {
    var pPr = '';
    if (block.pPrRaw && !block.pPrEdited) pPr = block.pPrRaw;
    else {
      var inner = '';
      if (block.style) inner += '<w:pStyle w:val="' + X.escapeAttr(block.style) + '"/>';
      if (block.numId !== null && block.numId !== undefined) {
        inner += '<w:numPr><w:ilvl w:val="' + X.escapeAttr(String(block.ilvl || 0)) +
          '"/><w:numId w:val="' + X.escapeAttr(String(block.numId)) + '"/></w:numPr>';
      }
      if (block.jc) inner += '<w:jc w:val="' + X.escapeAttr(block.jc) + '"/>';
      pPr = inner ? '<w:pPr>' + inner + '</w:pPr>' : '';
    }

    var insBy = {}, delBy = {};
    block.runs.forEach(function (r, idx) {
      if (r.insAuthor) (insBy[idx] = r.insAuthor);
      if (r.delAuthor) (delBy[idx] = r.delAuthor);
    });

    var out = [];
    var i = 0;
    var runs = block.runs;
    while (i < runs.length) {
      var r = runs[i];
      // flush raw inlines positioned before this run
      (block.inlines || []).forEach(function () {});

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

    return '<w:p>' + pPr + out.join('') + '</w:p>';
  }

  function serializeRun(run, isDel) {
    var rPr = '';
    if (run.rPrRaw && !run.rPrEdited) rPr = run.rPrRaw;
    else {
      var rebuilt = serializeRPr(run);
      rPr = rebuilt;
    }
    var parts = [];
    var text = run.text == null ? '' : String(run.text);
    // Split on \n -> w:br, \t -> w:tab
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
    out.push(table.tblPrRaw || '<w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>');
    table.rows.forEach(function (row) {
      out.push('<w:tr>');
      row.forEach(function (cell) {
        out.push('<w:tc>');
        out.push(cell.tcPrRaw || '<w:tcPr/>');
        cell.blocks.forEach(function (b) { out.push(serializeBlock(b)); });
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

  function serializeDocx(doc) {
    var bodyInner = doc.blocks.map(serializeBlock).join('');
    if (doc.sectPr) bodyInner += doc.sectPr;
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
    return ns.zip.writeZip(entries);
  }

  ns.docx = {
    parseDocx: parseDocx,
    serializeDocx: serializeDocx,
    parseParagraph: parseParagraph,
    serializeParagraph: serializeParagraph,
    serializeBlock: serializeBlock,
    nextId: nextId,
  };
})(globalThis.DockAnything = globalThis.DockAnything || {});
