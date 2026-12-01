/*
 * DockAnything — text operations over the document model.
 * All ops are pure mutations on the model; serialize when done.
 */
(function (ns) {
  'use strict';

  function forEachBlock(doc, fn, parent) {
    (doc.blocks || []).forEach(function (b, i) { fn(b, i, parent || doc); });
  }

  function paragraphText(p) {
    return (p.runs || []).map(function (r) { return r.text || ''; }).join('');
  }

  function docText(doc) {
    var out = [];
    function walk(blocks) {
      blocks.forEach(function (b) {
        if (b.type === 'paragraph') out.push(paragraphText(b));
        else if (b.type === 'table') {
          b.rows.forEach(function (row) {
            row.forEach(function (cell) { walk(cell.blocks); });
          });
        }
      });
    }
    walk(doc.blocks);
    return out.join('\n');
  }

  /** Flat list of all paragraphs, with a path back to their container. */
  function allParagraphs(doc) {
    var list = [];
    function walk(blocks, container) {
      blocks.forEach(function (b) {
        if (b.type === 'paragraph') list.push({ block: b, container: container });
        else if (b.type === 'table') {
          b.rows.forEach(function (row) {
            row.forEach(function (cell) { walk(cell.blocks, cell); });
          });
        }
      });
    }
    walk(doc.blocks, doc);
    return list;
  }

  /**
   * Replace text inside a paragraph, splitting runs so formatting is preserved.
   * Returns number of replacements made.
   */
  function replaceInParagraph(p, find, replace, opts) {
    opts = opts || {};
    if (!find) return 0;
    var count = 0;
    var needle = opts.caseSensitive ? find : find.toLowerCase();

    function matches(hay) {
      return opts.caseSensitive ? hay.indexOf(needle) !== -1 : hay.toLowerCase().indexOf(needle) !== -1;
    }

    var guard = 0;
    while (guard++ < 1000) {
      // Build flattened text with run offsets. Tracked runs are skipped:
      // a w:del run still carries the old text and a w:ins run the new text,
      // so searching them would re-find text that was already replaced
      // (with trackDelete + all:true this looped until the guard).
      var flat = '';
      var map = []; // for each char: {run, idx}
      p.runs.forEach(function (r, ri) {
        if (r.delAuthor || r.insAuthor) return;
        var t = r.text || '';
        for (var i = 0; i < t.length; i++) { flat += t[i]; map.push({ ri: ri, i: i }); }
      });
      var pos = matches(flat) ? (opts.caseSensitive ? flat.indexOf(needle) : flat.toLowerCase().indexOf(needle)) : -1;
      if (pos === -1) break;

      var end = pos + find.length;
      var startRun = map[pos].ri, startIdx = map[pos].i;
      var endRef = map[end - 1], endRun = endRef.ri, endIdx = endRef.i;

      // Split the tail of the end run, the head of the start run, then splice.
      var runs = p.runs;
      var tail = null;
      var endRunObj = runs[endRun];
      if (endIdx + 1 < (endRunObj.text || '').length) {
        tail = Object.assign({}, endRunObj, { text: endRunObj.text.slice(endIdx + 1) });
      }
      var headText = runs[startRun].text.slice(0, startIdx);
      runs[startRun].text = headText;

      var inserted;
      if (replace === '') {
        inserted = [];
      } else {
        // Carry formatting of the first replaced run.
        var proto = runs[startRun];
        inserted = [Object.assign({}, proto, { text: replace })];
        delete inserted[0].insAuthor; delete inserted[0].delAuthor;
        if (opts.trackInsert) {
          inserted[0].insAuthor = opts.author || 'DockAnything';
          inserted[0].insDate = opts.date || new Date().toISOString();
        }
      }

      // Runs strictly between startRun..endRun get emptied.
      for (var ri = startRun + 1; ri < endRun; ri++) runs[ri].text = '';

      var newRuns = [];
      for (var k = 0; k < runs.length; k++) {
        if (k === startRun) {
          newRuns.push(runs[k]);
          inserted.forEach(function (r) { newRuns.push(r); });
          if (opts.trackDelete && find !== '') {
            var delRun = Object.assign({}, protoOf(runs, startRun, find), { text: find });
            delRun.insAuthor = null;
            delRun.delAuthor = opts.author || 'DockAnything';
            delRun.delDate = opts.date || new Date().toISOString();
            // place deletion before insertion for review flow readability
            newRuns.splice(newRuns.length - inserted.length, 0, delRun);
          }
          // Match inside a single run: the end-run branch below never runs
          // for k === startRun, so the tail after the match must go here
          // (otherwise the rest of the paragraph was silently dropped).
          if (k === endRun && tail) newRuns.push(tail);
          continue;
        }
        if (k === endRun) {
          if (tail) newRuns.push(tail);
          continue;
        }
        if (k > startRun && k < endRun) {
          // An image run holds no matched text, so a match spanning it must
          // not consume it (it sits between the two text runs in the model).
          if (runs[k].image) newRuns.push(runs[k]);
          continue; // consumed
        }
        newRuns.push(runs[k]);
      }
      p.runs = newRuns.filter(function (r) { return r.text !== '' || r.image || r.insAuthor || r.delAuthor; });
      count++;
      if (!opts.all) break;
    }
    return count;

    function protoOf(runs, idx, sample) {
      void sample;
      return Object.assign({}, runs[idx]);
    }
  }

  function replaceInDoc(doc, find, replace, opts) {
    opts = opts || {};
    var total = 0;
    var entries = allParagraphs(doc);
    for (var i = 0; i < entries.length; i++) {
      total += replaceInParagraph(entries[i].block, find, replace, opts);
      if (!opts.all && total > 0) break; // first hit only
    }
    return total;
  }

  /** Accept tracked insertions, drop tracked deletions (review flow). */
  function acceptChanges(doc) {
    allParagraphs(doc).forEach(function (entry) {
      var p = entry.block;
      p.runs = p.runs.filter(function (r) { return !r.delAuthor; })
        .map(function (r) {
          var c = Object.assign({}, r);
          delete c.insAuthor; delete c.insDate;
          return c;
        });
    });
  }

  /** Reject tracked insertions, restore tracked deletions as plain runs. */
  function rejectChanges(doc) {
    allParagraphs(doc).forEach(function (entry) {
      var p = entry.block;
      p.runs = p.runs.filter(function (r) { return !r.insAuthor; })
        .map(function (r) {
          var c = Object.assign({}, r);
          delete c.delAuthor; delete c.delDate;
          return c;
        });
    });
  }

  /** Insert a new paragraph after the paragraph with the given id (or at top). */
  function insertParagraph(doc, afterId, text, style) {
    var p = {
      type: 'paragraph',
      id: 'dk' + Math.random().toString(36).slice(2, 9),
      style: style || null,
      numId: null, ilvl: null, jc: null, pPrRaw: null,
      runs: text ? [{ text: text }] : [],
      inlines: [],
    };
    if (!afterId) { doc.blocks.unshift(p); return p; }
    var idx = doc.blocks.findIndex(function (b) { return b.id === afterId; });
    if (idx === -1) throw new Error('insertParagraph: block ' + afterId + ' not found');
    doc.blocks.splice(idx + 1, 0, p);
    return p;
  }

  function deleteBlock(doc, id) {
    var idx = doc.blocks.findIndex(function (b) { return b.id === id; });
    if (idx === -1) throw new Error('deleteBlock: block ' + id + ' not found');
    doc.blocks.splice(idx, 1);
  }

  /** Set run formatting on a character range of a paragraph. */
  function formatRange(p, start, end, attrs) {
    var flat = paragraphText(p);
    if (start < 0 || end > flat.length || start >= end) throw new Error('formatRange: bad range');
    // Walk runs with offsets, split runs at boundaries, apply attrs.
    var offset = 0;
    var out = [];
    p.runs.forEach(function (r) {
      if (r.image) { out.push(r); return; } // an image has no characters to format
      var len = (r.text || '').length;
      var rStart = offset, rEnd = offset + len;
      offset = rEnd;
      if (rEnd <= start || rStart >= end) { out.push(r); return; }

      var localStart = Math.max(0, start - rStart);
      var localEnd = Math.min(len, end - rStart);
      if (localStart > 0) out.push(Object.assign({}, r, { text: r.text.slice(0, localStart) }));
      var mid = Object.assign({}, r, { text: r.text.slice(localStart, localEnd) });
      Object.keys(attrs).forEach(function (k) {
        if (attrs[k] === null || attrs[k] === false) delete mid[k];
        else mid[k] = attrs[k];
      });
      mid.rPrEdited = true;
      delete mid.rPrRaw;
      out.push(mid);
      if (localEnd < len) out.push(Object.assign({}, r, { text: r.text.slice(localEnd) }));
    });
    p.runs = out;
    return true;
  }

  // --- Word-level operations -------------------------------------------------

  /** Find a block anywhere in the document (top level or inside table cells). */
  function findBlockDeep(doc, id) {
    var found = null;
    function walk(blocks) {
      for (var i = 0; i < blocks.length && !found; i++) {
        var b = blocks[i];
        if (b.id === id) { found = b; return; }
        if (b.type === 'table') {
          b.rows.forEach(function (row) {
            row.forEach(function (cell) { walk(cell.blocks); });
          });
        }
      }
    }
    walk(doc.blocks);
    return found;
  }

  function newParagraph(text, style) {
    return {
      type: 'paragraph',
      id: ns.docx.nextId(),
      style: style || null,
      numId: null, ilvl: null, jc: null,
      spacing: null, ind: null, shading: null, pageBreakBefore: false,
      pPrRaw: null,
      runs: text ? [{ text: text }] : [],
      inlines: [],
    };
  }

  /** Read the list label for a paragraph ("•", "1.", "a)" ...) or null. */
  function listLabel(doc, p) {
    if (p.numId === null || p.numId === undefined) return null;
    var level = ns.docx.levelFor(doc.numbering, p.numId, parseInt(p.ilvl || '0', 10));
    if (!level) return null;
    if (level.numFmt === 'bullet') return level.lvlText || '\u2022';
    return null; // numbered labels need sibling position; computed in listLabels()
  }

  /**
   * Compute list labels for a whole block sequence: { blockId: label }.
   * Numbered lists count preceding siblings sharing the same numId + ilvl.
   */
  function listLabels(doc) {
    var out = {};
    function walk(blocks) {
      var counters = {};
      blocks.forEach(function (b) {
        if (b.type !== 'paragraph') return;
        if (b.numId === null || b.numId === undefined) return;
        var ilvl = parseInt(b.ilvl || '0', 10);
        var level = ns.docx.levelFor(doc.numbering, b.numId, ilvl);
        if (!level) return;
        if (level.numFmt === 'bullet') { out[b.id] = level.lvlText || '\u2022'; return; }
        var key = String(b.numId) + ':' + ilvl;
        counters[key] = (counters[key] === undefined) ? (level.start || 1) : counters[key] + 1;
        out[b.id] = formatNum(counters[key], level.numFmt, level.lvlText);
      });
    }
    walk(doc.blocks);
    doc.blocks.forEach(function (b) {
      if (b.type === 'table') b.rows.forEach(function (row) {
        row.forEach(function (cell) { walk(cell.blocks); });
      });
    });
    return out;
  }

  function formatNum(n, fmt, lvlText) {
    var num = String(n);
    if (fmt === 'lowerLetter') num = String.fromCharCode(96 + ((n - 1) % 26) + 1);
    else if (fmt === 'upperLetter') num = String.fromCharCode(64 + ((n - 1) % 26) + 1);
    else if (fmt === 'lowerRoman') num = roman(n).toLowerCase();
    else if (fmt === 'upperRoman') num = roman(n);
    var text = (lvlText || '%1.').replace(/%[1-9]/g, num);
    return text;
  }

  function roman(n) {
    var map = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
      [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
    var out = '';
    map.forEach(function (pair) {
      while (n >= pair[0]) { out += pair[1]; n -= pair[0]; }
    });
    return out;
  }

  /** Update paragraph properties (Word's Home → Paragraph group). */
  function setParagraphFormat(doc, blockId, attrs) {
    var b = findBlockDeep(doc, blockId);
    if (!b || b.type !== 'paragraph') throw new Error('setParagraphFormat: paragraph ' + blockId + ' not found');
    ['jc', 'style', 'shading', 'pageBreakBefore'].forEach(function (k) {
      if (attrs[k] !== undefined) b[k] = attrs[k];
    });
    if (attrs.spacing !== undefined) {
      b.spacing = Object.assign({}, b.spacing || {}, attrs.spacing);
      Object.keys(b.spacing).forEach(function (k) {
        if (b.spacing[k] === null) delete b.spacing[k];
      });
      if (!Object.keys(b.spacing).length) b.spacing = null;
    }
    if (attrs.ind !== undefined) {
      b.ind = Object.assign({}, b.ind || {}, attrs.ind);
      Object.keys(b.ind).forEach(function (k) {
        if (b.ind[k] === null) delete b.ind[k];
      });
      if (!Object.keys(b.ind).length) b.ind = null;
    }
    b.pPrEdited = true;
    return b;
  }

  /** Toggle bullet/numbered list on one paragraph. kind: 'bullet' | 'number' | null */
  function toggleList(doc, blockId, kind) {
    var b = findBlockDeep(doc, blockId);
    if (!b || b.type !== 'paragraph') throw new Error('toggleList: paragraph ' + blockId + ' not found');
    var currentFmt = null;
    if (b.numId !== null && b.numId !== undefined) {
      var lv = ns.docx.levelFor(doc.numbering, b.numId, parseInt(b.ilvl || '0', 10));
      currentFmt = lv ? (lv.numFmt === 'bullet' ? 'bullet' : 'number') : null;
    }
    if (!kind || currentFmt === kind) {
      b.numId = null; b.ilvl = null; b.pPrEdited = true;
      return null;
    }
    var ids = ns.docx.ensureNumbering(doc);
    b.numId = kind === 'bullet' ? ids.bullet : ids.decimal;
    b.ilvl = b.ilvl || 0;
    b.pPrEdited = true;
    return b.numId;
  }

  /** Increase/decrease indent by 720 twips (0.5 inch). */
  function adjustIndent(doc, blockId, delta) {
    var b = findBlockDeep(doc, blockId);
    if (!b || b.type !== 'paragraph') throw new Error('adjustIndent: paragraph ' + blockId + ' not found');
    var ind = Object.assign({}, b.ind || {});
    var left = ind.left || 0;
    left = Math.max(0, left + delta);
    if (left === 0) delete ind.left; else ind.left = left;
    b.ind = Object.keys(ind).length ? ind : null;
    b.pPrEdited = true;
    return b.ind;
  }

  /**
   * Insert a table after a block id. `fill` (optional) fills the new cells:
   * a string fills every cell, a rows×cols array fills cell by cell.
   * Default is empty cells — the historical behaviour for the editor, the
   * writer and MCP. Chat passes a visible placeholder (server/chat.js) so
   * a chat-inserted table never trips "no empty table cells" on save.
   */
  function insertTable(doc, afterId, rows, cols, fill) {
    var table = { type: 'table', id: ns.docx.nextId(), tblPrRaw: null, tblGrid: null, rows: [] };
    for (var r = 0; r < rows; r++) {
      var row = [];
      for (var c = 0; c < cols; c++) {
        var v = '';
        if (typeof fill === 'string') v = fill;
        else if (Array.isArray(fill) && Array.isArray(fill[r]) && fill[r][c] != null) v = String(fill[r][c]);
        row.push({ tcPrRaw: null, blocks: [newParagraph(v)] });
      }
      table.rows.push(row);
    }
    if (!afterId) { doc.blocks.unshift(table); return table; }
    var idx = doc.blocks.findIndex(function (b) { return b.id === afterId; });
    if (idx === -1) doc.blocks.push(table);
    else doc.blocks.splice(idx + 1, 0, table);
    return table;
  }

  /** Insert a page break before a new paragraph placed after `afterId`. */
  function insertPageBreak(doc, afterId) {
    var p = newParagraph('');
    p.pageBreakBefore = true;
    var idx = doc.blocks.findIndex(function (b) { return b.id === afterId; });
    if (idx === -1) doc.blocks.push(p); else doc.blocks.splice(idx + 1, 0, p);
    return p;
  }

  /** All image runs in a document, in reading order: {block, run, image}. */
  function allImages(doc) {
    var out = [];
    allParagraphs(doc).forEach(function (entry) {
      (entry.block.runs || []).forEach(function (r) {
        if (r.image) out.push({ block: entry.block, run: r, image: r.image });
      });
    });
    return out;
  }

  /**
   * Insert an image as its own paragraph after `afterId` (top when null).
   * opts: {bytes, name, alt, width, height} — width/height in pixels; when
   * omitted the native size is sniffed from the bytes. The same op backs the
   * CLI, the MCP tool, the spec build and the editor, so all four agree on
   * the result: same media part, same relationship, same drawing.
   */
  function insertImage(doc, afterId, opts) {
    var o = opts || {};
    var fields = ns.docx.addImageMedia(doc, o.bytes, o.name, o);
    var p = {
      type: 'paragraph',
      id: ns.docx.nextId(),
      style: null,
      numId: null, ilvl: null, jc: null,
      spacing: null, ind: null, shading: null, pageBreakBefore: false,
      pPrRaw: null,
      runs: [{ text: '', image: fields }],
      inlines: [],
    };
    if (!afterId) { doc.blocks.unshift(p); return p; }
    var idx = doc.blocks.findIndex(function (b) { return b.id === afterId; });
    if (idx === -1) throw new Error('insertImage: block ' + afterId + ' not found');
    doc.blocks.splice(idx + 1, 0, p);
    return p;
  }

  /** Remove character formatting from a paragraph (Clear All Formatting). */
  function clearFormatting(p) {
    p.runs.forEach(function (r) {
      if (r.image) return; // an image run has no character formatting to clear
      ['bold', 'italic', 'underline', 'strike', 'superscript', 'subscript',
        'color', 'size', 'font', 'highlight'].forEach(function (k) { delete r[k]; });
      r.rPrRaw = null;
      r.rPrEdited = true;
    });
    return p;
  }

  /** Word/character counts like Word's status bar. */
  function wordCount(doc) {
    var text = docText(doc);
    var words = text.split(/\s+/).filter(function (w) { return w.length > 0; }).length;
    var chars = text.replace(/[\s\u000c]/g, '').length;
    return { words: words, chars: chars, charsWithSpaces: text.length };
  }

  /** Page setup (Layout tab): patch margins, orientation, size. */
  function setPage(doc, patch) {
    doc.page = Object.assign({}, doc.page || {}, patch, { edited: true });
    if (patch.orientation) {
      var w = doc.page.w, h = doc.page.h;
      if (patch.orientation === 'landscape' && w < h) { doc.page.w = h; doc.page.h = w; }
      if (patch.orientation === 'portrait' && w > h) { doc.page.w = h; doc.page.h = w; }
      doc.page.orient = patch.orientation;
    }
    return doc.page;
  }

  ns.ops = {
    docText: docText,
    paragraphText: paragraphText,
    allParagraphs: allParagraphs,
    replaceInDoc: replaceInDoc,
    replaceInParagraph: replaceInParagraph,
    acceptChanges: acceptChanges,
    rejectChanges: rejectChanges,
    insertParagraph: insertParagraph,
    deleteBlock: deleteBlock,
    formatRange: formatRange,
    forEachBlock: forEachBlock,
    findBlockDeep: findBlockDeep,
    newParagraph: newParagraph,
    listLabel: listLabel,
    listLabels: listLabels,
    setParagraphFormat: setParagraphFormat,
    toggleList: toggleList,
    adjustIndent: adjustIndent,
    insertTable: insertTable,
    insertPageBreak: insertPageBreak,
    insertImage: insertImage,
    allImages: allImages,
    clearFormatting: clearFormatting,
    wordCount: wordCount,
    setPage: setPage,
  };
})(globalThis.DockAnything = globalThis.DockAnything || {});
