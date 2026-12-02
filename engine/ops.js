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
   * Runs that carry a reference or field (image, footnote/comment marker,
   * fldChar/instrText) never merge with their neighbours and must never be
   * dropped by a replace: the marker is the only link between the body and
   * the footnote/comment it points at. Mirrors readParagraphEl's isAtomic
   * in the editor.
   */
  function isAtomicRun(r) {
    return !!(r.image ||
      (r.footnoteId !== null && r.footnoteId !== undefined) ||
      (r.commentId !== null && r.commentId !== undefined) ||
      r.fldChar ||
      (r.instrText !== null && r.instrText !== undefined));
  }

  // Marker fields must never ride along onto a replacement run: the
  // inserted text is new text, not the reference the marker points at.
  function stripMarkerFields(r) {
    var c = Object.assign({}, r);
    delete c.footnoteId; delete c.commentId; delete c.fldChar; delete c.instrText;
    return c;
  }

  /**
   * Visible text of a paragraph as a flat string plus a map from each
   * character to its run ({ri, i}). Tracked deletions are not visible
   * text, so they are skipped; tracked insertions are visible and kept.
   * `skipRuns` (an array of run objects) additionally hides runs the
   * caller just inserted, so Replace All never re-finds its own
   * replacement. Find, Replace-one and Replace-all all share this one
   * definition, so a found range always maps to the same run offsets.
   */
  function visibleFlat(p, skipRuns) {
    var flat = '';
    var map = [];
    p.runs.forEach(function (r, ri) {
      if (r.delAuthor) return;
      if (skipRuns && skipRuns.indexOf(r) !== -1) return;
      var t = r.text || '';
      for (var i = 0; i < t.length; i++) { flat += t[i]; map.push({ ri: ri, i: i }); }
    });
    return { flat: flat, map: map };
  }

  /**
   * Split runs around [start, end) in visible-flat coordinates and splice
   * in the replacement. Shared by replaceInParagraph (searched offsets)
   * and replaceRange (explicit offsets). Returns { runs, inserted } where
   * `inserted` is the new run holding the replacement text, or null when
   * the replacement is empty. Atomic runs (images, footnote/comment
   * markers, field runs) between the split points are preserved, never
   * consumed.
   */
  function spliceReplacement(runs, map, flat, start, end, replacement, opts) {
    opts = opts || {};
    var startRun = map[start].ri, startIdx = map[start].i;
    var endRef = map[end - 1], endRun = endRef.ri, endIdx = endRef.i;
    var find = flat.slice(start, end);
    // Split the tail of the end run; the head of the start run is
    // truncated in place below.
    var tail = null;
    var endRunObj = runs[endRun];
    if (endIdx + 1 < (endRunObj.text || '').length) {
      tail = Object.assign({}, endRunObj, { text: endRunObj.text.slice(endIdx + 1) });
    }
    var headText = runs[startRun].text.slice(0, startIdx);
    runs[startRun].text = headText;
    // A marker on a split run belongs to the tail (it sat at the end of
    // the run's text); strip it from the head so it is not rendered twice.
    if (tail && startRun === endRun) {
      delete runs[startRun].footnoteId; delete runs[startRun].commentId;
      delete runs[startRun].fldChar; delete runs[startRun].instrText;
    }

    var inserted = null;
    if (replacement !== '') {
      // Carry formatting of the first replaced run, but never its marker
      // fields: the replacement is new text, not the old reference.
      inserted = stripMarkerFields(runs[startRun]);
      inserted.text = replacement;
      delete inserted.insAuthor; delete inserted.delAuthor;
      if (opts.trackInsert) {
        inserted.insAuthor = opts.author || 'DockAnything';
        inserted.insDate = opts.date || new Date().toISOString();
      }
    }

    var newRuns = [];
    for (var k = 0; k < runs.length; k++) {
      if (k === startRun) {
        newRuns.push(runs[k]);
        if (inserted) newRuns.push(inserted);
        if (opts.trackDelete && find !== '') {
          var delRun = stripMarkerFields(runs[startRun]);
          delRun.text = find;
          delRun.insAuthor = null;
          delRun.delAuthor = opts.author || 'DockAnything';
          delRun.delDate = opts.date || new Date().toISOString();
          // Place the deletion before the insertion for review-flow readability.
          newRuns.splice(newRuns.length - (inserted ? 1 : 0), 0, delRun);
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
        // An atomic run holds no matched text, so a match spanning it must
        // not consume it (it sits between the two text runs in the model).
        if (isAtomicRun(runs[k])) newRuns.push(runs[k]);
        continue; // consumed
      }
      newRuns.push(runs[k]);
    }
    return {
      runs: newRuns.filter(function (r) {
        return r.text !== '' || isAtomicRun(r) || r.insAuthor || r.delAuthor;
      }),
      inserted: inserted,
    };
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
    // Runs created by this call: never re-searched, so a replacement that
    // contains the query cannot loop (the old code re-found its own
    // replacement until the guard).
    var insertedRuns = [];
    var guard = 0;
    while (guard++ < 1000) {
      var vf = visibleFlat(p, insertedRuns);
      var flat = vf.flat, map = vf.map;
      var pos = opts.caseSensitive ? flat.indexOf(needle) : flat.toLowerCase().indexOf(needle);
      if (pos === -1) break;
      var spliced = spliceReplacement(p.runs, map, flat, pos, pos + find.length, replace, opts);
      p.runs = spliced.runs;
      if (spliced.inserted) insertedRuns.push(spliced.inserted);
      count++;
      if (!opts.all) break;
    }
    return count;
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

  /**
   * Visible text of a paragraph for Find: tracked deletions are not visible
   * text, so they are skipped; tracked insertions are visible and kept.
   * findInDoc + replaceRange + replaceInParagraph share this one
   * definition (visibleFlat), so a found range always maps to the same
   * run offsets the replace uses.
   */
  function searchableText(p) {
    return visibleFlat(p).flat;
  }

  /**
   * Find every occurrence of query in the document (body paragraphs, in
   * document order). Case-insensitive unless opts.caseSensitive. Returns
   * [{blockId, start, end, pos}] — start/end are offsets in the paragraph's
   * searchable text, pos is the global offset (paragraph lengths + 1
   * separator each) so next/prev can anchor across edits. Matches are
   * sequential (the scan advances past each match, as in Word), so
   * overlapping occurrences are not reported.
   */
  function findInDoc(doc, query, opts) {
    opts = opts || {};
    if (!query) return [];
    var q = opts.caseSensitive ? query : query.toLowerCase();
    var out = [];
    var pos = 0;
    allParagraphs(doc).forEach(function (entry) {
      var text = searchableText(entry.block);
      var low = opts.caseSensitive ? text : text.toLowerCase();
      var from = 0;
      while (from <= low.length - q.length) {
        var idx = low.indexOf(q, from);
        if (idx === -1) break;
        out.push({ blockId: entry.block.id, start: idx, end: idx + query.length, pos: pos + idx });
        from = idx + query.length;
      }
      pos += text.length + 1;
    });
    return out;
  }

  /**
   * Replace one position-based range inside a single paragraph (the "replace
   * current match" behind Find). Shares the run-splitting with
   * replaceInParagraph (spliceReplacement), but takes explicit start/end
   * offsets instead of searching. Returns true on success.
   */
  function replaceRange(doc, blockId, start, end, replacement, opts) {
    opts = opts || {};
    var b = findBlockDeep(doc, blockId);
    if (!b || b.type !== 'paragraph') return false;
    var vf = visibleFlat(b);
    var flat = vf.flat, map = vf.map;
    if (start < 0 || end > flat.length || start >= end) return false;
    var spliced = spliceReplacement(b.runs, map, flat, start, end, replacement, opts);
    b.runs = spliced.runs;
    return true;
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

  /** Find a block anywhere in the document: body, table cells, and the
   *  header/footer, footnote and comment part block lists (Fase 6). */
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
    walk(doc.blocks || []);
    if (found) return found;
    (doc.headers || []).forEach(function (hf) { if (!found) walk(hf.blocks || []); });
    (doc.footers || []).forEach(function (hf) { if (!found) walk(hf.blocks || []); });
    (doc.footnotes || []).forEach(function (fn) { if (!found && !fn.special) walk(fn.blocks || []); });
    (doc.comments || []).forEach(function (c) { if (!found) walk(c.blocks || []); });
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

  // --- headers / footers ---------------------------------------------------

  var OOXML_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  var OOXML_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

  /** The header/footer part of `type` ('default'|'first'|'even'), or null. */
  function headerFooter(doc, kind, type) {
    var list = kind === 'header' ? (doc.headers || []) : (doc.footers || []);
    for (var i = 0; i < list.length; i++) {
      if (list[i].type === (type || 'default')) return list[i];
    }
    return null;
  }

  /** Create a header/footer part (rels + content type + sectPr reference). */
  function createHeaderFooter(doc, kind, type) {
    var prefix = kind === 'header' ? 'header' : 'footer';
    var part = ns.docx.nextPartName(doc, prefix);
    var relId = ns.docx.addRelationship(doc, OOXML_REL + '/' + kind, part);
    ns.docx.ensurePartContentType(doc, part,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.' + kind + '+xml');
    var hf = {
      type: type || 'default',
      relId: relId,
      part: part,
      blocks: [],
      rootAttrs: [['xmlns:w', OOXML_W]],
    };
    if (kind === 'header') { (doc.headers = doc.headers || []).push(hf); }
    else { (doc.footers = doc.footers || []).push(hf); }
    doc.page = doc.page || ns.docx.parseSectPr(null);
    var refs = kind === 'header'
      ? (doc.page.headerRefs = doc.page.headerRefs || [])
      : (doc.page.footerRefs = doc.page.footerRefs || []);
    refs.push({ type: hf.type, relId: relId });
    doc.page.edited = true; // sectPr must be rebuilt with the new reference
    return hf;
  }

  /**
   * Set a header/footer's content to one paragraph of text (Word's
   * header/footer editing: the part keeps its relationship, the text is
   * replaced). Creates the part when the document has none of that type.
   * opts: {type} — 'default' (default), 'first', or 'even'.
   */
  function setHeaderFooter(doc, kind, text, opts) {
    var o = opts || {};
    var type = o.type || 'default';
    if (type !== 'default' && type !== 'first' && type !== 'even') {
      throw new Error('setHeaderFooter: type must be default, first or even, got: ' + type);
    }
    var hf = headerFooter(doc, kind, type) || createHeaderFooter(doc, kind, type);
    hf.blocks = [newParagraph(text == null ? '' : String(text))];
    return hf;
  }

  function setHeader(doc, text, opts) { return setHeaderFooter(doc, 'header', text, opts); }
  function setFooter(doc, text, opts) { return setHeaderFooter(doc, 'footer', text, opts); }

  /** Text of a header/footer part (paragraphs joined), or '' when absent. */
  function headerFooterText(doc, kind, type) {
    var hf = headerFooter(doc, kind, type);
    if (!hf) return '';
    return (hf.blocks || []).map(function (b) {
      return b.type === 'paragraph' ? paragraphText(b) : '';
    }).join('\n');
  }

  /**
   * Append a "Page N" paragraph to the default header/footer (creating the
   * part when needed). The number is a real PAGE field: Word recomputes it
   * per page on open; the cached result ('1') is what previews show. When
   * the part's only paragraph is still empty it is reused instead of adding
   * a second, blank paragraph above the number.
   */
  function addPageNumber(doc, where, opts) {
    var kind = where === 'header' ? 'header' : 'footer';
    var o = opts || {};
    var hf = headerFooter(doc, kind, o.type) ||
      setHeaderFooter(doc, kind, '', { type: o.type || 'default' });
    var p = null;
    var last = hf.blocks[hf.blocks.length - 1];
    if (last && last.type === 'paragraph' && paragraphText(last) === '' && !(last.runs || []).some(function (r) { return r.image; })) {
      p = last;
    } else {
      p = newParagraph('');
      hf.blocks.push(p);
    }
    p.runs = [
      { text: 'Page ' },
      { text: '', fldChar: 'begin' },
      { text: '', instrText: ' PAGE ' },
      { text: '', fldChar: 'separate' },
      { text: '1' },
      { text: '', fldChar: 'end' },
    ];
    return { part: hf, paragraph: p };
  }

  // --- footnotes -------------------------------------------------------------

  /** Next free footnote id (0/1 are Word's separator footnotes). */
  function nextFootnoteId(doc) {
    var max = 1;
    (doc.footnotes || []).forEach(function (fn) { if (fn.id > max) max = fn.id; });
    return max + 1;
  }

  /** Create word/footnotes.xml (with Word's separator footnotes) when missing. */
  function ensureFootnotesPart(doc) {
    if ((doc.footnotes || []).length) return;
    doc.footnotes = [
      { id: 0, special: true, raw: '<w:footnote w:id="0"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' },
      { id: 1, special: true, raw: '<w:footnote w:id="1"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' },
    ];
    doc.footnotesMeta = { rootAttrs: [['xmlns:w', OOXML_W]] };
    ns.docx.addRelationship(doc, OOXML_REL + '/footnotes', 'footnotes.xml');
    ns.docx.ensurePartContentType(doc, 'footnotes.xml',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml');
  }

  /**
   * Add a footnote anchored at the end of a paragraph: a marker run in the
   * paragraph (footnoteId) and a footnote entry whose first run carries the
   * matching self-reference (Word renders the superscript number from it).
   * Returns {id, footnote}. The marker run carries the FootnoteReference
   * character style, as Word writes it.
   */
  function addFootnote(doc, blockId, text) {
    var b = findBlockDeep(doc, blockId);
    if (!b || b.type !== 'paragraph') throw new Error('addFootnote: paragraph ' + blockId + ' not found');
    if (text === undefined || text === null) throw new Error('addFootnote: text is required');
    ensureFootnotesPart(doc);
    var id = nextFootnoteId(doc);
    var refRPr = '<w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>';
    var footnote = {
      id: id,
      blocks: [Object.assign(newParagraph(String(text)), {})],
      attrs: [[ 'w:id', String(id) ]],
    };
    footnote.blocks[0].runs.unshift({ text: '', footnoteId: id, rPrRaw: refRPr });
    doc.footnotes.push(footnote);
    b.runs.push({ text: '', footnoteId: id, rPrRaw: refRPr });
    return { id: id, footnote: footnote };
  }

  /** Display numbers for footnotes, by first reference in body order. */
  function footnoteNumbers(doc) {
    var out = {};
    var n = 0;
    allParagraphs(doc).forEach(function (entry) {
      (entry.block.runs || []).forEach(function (r) {
        if (r.footnoteId !== null && r.footnoteId !== undefined && out[r.footnoteId] === undefined) {
          out[r.footnoteId] = ++n;
        }
      });
    });
    // A footnote with no body reference (orphan) still gets a number, in
    // part order after the referenced ones.
    (doc.footnotes || []).forEach(function (fn) {
      if (!fn.special && out[fn.id] === undefined) out[fn.id] = ++n;
    });
    return out;
  }

  /** Plain text of one footnote, or null when the id does not exist. */
  function footnoteText(doc, id) {
    var fn = (doc.footnotes || []).find(function (f) { return f.id === id && !f.special; });
    if (!fn) return null;
    return (fn.blocks || []).map(function (b) {
      return b.type === 'paragraph' ? paragraphText(b) : '';
    }).join('\n');
  }

  // --- comments --------------------------------------------------------------

  function nextCommentId(doc) {
    var max = -1;
    (doc.comments || []).forEach(function (c) { if (c.id > max) max = c.id; });
    return max + 1;
  }

  /** Create word/comments.xml when the document has no comments part. */
  function ensureCommentsPart(doc) {
    if ((doc.comments || []).length) return;
    doc.comments = [];
    doc.commentsMeta = { rootAttrs: [['xmlns:w', OOXML_W]] };
    ns.docx.addRelationship(doc, OOXML_REL + '/comments', 'comments.xml');
    ns.docx.ensurePartContentType(doc, 'comments.xml',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml');
  }

  /**
   * Add a comment anchored to a paragraph: commentRangeStart at the first
   * run, commentRangeEnd after the last run, a commentReference marker run
   * at the end, and a w:comment entry in word/comments.xml.
   * Returns {id, comment}. opts: {initials}.
   */
  function addComment(doc, blockId, text, author, opts) {
    var b = findBlockDeep(doc, blockId);
    if (!b || b.type !== 'paragraph') throw new Error('addComment: paragraph ' + blockId + ' not found');
    if (text === undefined || text === null) throw new Error('addComment: text is required');
    ensureCommentsPart(doc);
    var o = opts || {};
    var id = nextCommentId(doc);
    var comment = {
      id: id,
      author: author || 'DockAnything',
      date: new Date().toISOString(),
      initials: o.initials || '',
      blocks: [newParagraph(String(text))],
      attrs: null, // rebuilt from the model fields on serialize
    };
    doc.comments.push(comment);
    b.inlines = b.inlines || [];
    b.inlines.push({ at: 0, xml: '<w:commentRangeStart w:id="' + id + '"/>' });
    b.inlines.push({ at: b.runs.length, xml: '<w:commentRangeEnd w:id="' + id + '"/>' });
    b.runs.push({
      text: '', commentId: id,
      rPrRaw: '<w:rPr><w:rStyle w:val="CommentReference"/></w:rPr>',
    });
    return { id: id, comment: comment };
  }

  /** Display numbers for comments, by first reference in body order. */
  function commentNumbers(doc) {
    var out = {};
    var n = 0;
    allParagraphs(doc).forEach(function (entry) {
      (entry.block.runs || []).forEach(function (r) {
        if (r.commentId !== null && r.commentId !== undefined && out[r.commentId] === undefined) {
          out[r.commentId] = ++n;
        }
      });
    });
    (doc.comments || []).forEach(function (c) {
      if (out[c.id] === undefined) out[c.id] = ++n;
    });
    return out;
  }

  /** Plain text of one comment, or null when the id does not exist. */
  function commentText(doc, id) {
    var c = (doc.comments || []).find(function (x) { return x.id === id; });
    if (!c) return null;
    return (c.blocks || []).map(function (b) {
      return b.type === 'paragraph' ? paragraphText(b) : '';
    }).join('\n');
  }

  // --- table of contents -----------------------------------------------------

  /** Headings of the body, in order: [{level, text, blockId}]. */
  function headings(doc) {
    var out = [];
    (doc.blocks || []).forEach(function (b) {
      if (b.type !== 'paragraph') return;
      var m = /^Heading([1-3])$/.exec(b.style || '');
      if (m) out.push({ level: Number(m[1]), text: paragraphText(b), blockId: b.id });
    });
    return out;
  }

  /** Current TOC entries, in order: [{level, text, blockId}]. The label is
   *  the entry text before the tab / cached page number. */
  function tocEntries(doc) {
    if (!doc.toc) return [];
    var out = [];
    (doc.toc.entryIds || []).forEach(function (id) {
      var b = findBlockDeep(doc, id);
      if (!b || b.type !== 'paragraph') return;
      var text = paragraphText(b).split('\t')[0].trim();
      var lm = /^TOC([1-9])$/.exec(b.style || '');
      var level = lm ? Number(lm[1]) : 1;
      out.push({ level: level, text: text, blockId: b.id });
    });
    return out;
  }

  /** Highest bookmark id / _Toc number already used in the body. */
  function bookmarkState(doc) {
    var maxId = 0, maxToc = 0;
    allParagraphs(doc).forEach(function (entry) {
      (entry.block.inlines || []).forEach(function (inl) {
        var m = /<w:bookmarkStart w:id="(\d+)" w:name="([^"]*)"/.exec(inl.xml || '');
        if (!m) return;
        maxId = Math.max(maxId, parseInt(m[1], 10));
        var t = /^_Toc(\d+)$/.exec(m[2] || '');
        if (t) maxToc = Math.max(maxToc, parseInt(t[1], 10));
      });
    });
    return { maxId: maxId, maxToc: maxToc };
  }

  /** The _Toc bookmark name of a heading paragraph, or null. */
  function bookmarkNameOf(block) {
    var name = null;
    (block.inlines || []).forEach(function (inl) {
      var m = /<w:bookmarkStart w:id="\d+" w:name="([^"]*)"/.exec(inl.xml || '');
      if (m) name = m[1];
    });
    return name;
  }

  /** Ensure a heading carries a _Toc bookmark (for TOC hyperlinks/PAGEREF);
   *  returns its bookmark name, creating one when the heading has none. */
  function ensureBookmark(doc, block) {
    var existing = bookmarkNameOf(block);
    if (existing) return existing;
    var st = bookmarkState(doc);
    var name = '_Toc' + (st.maxToc + 1);
    var id = st.maxId + 1;
    block.inlines = block.inlines || [];
    block.inlines.push({ at: 0, xml: '<w:bookmarkStart w:id="' + id + '" w:name="' + name + '"/>' });
    block.inlines.push({ at: (block.runs || []).length, xml: '<w:bookmarkEnd w:id="' + id + '"/>' });
    return name;
  }

  var TOC_SDT_PR = '<w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>' +
    '<w:docPartUnique/></w:docPartObj></w:sdtPr>';

  /** Runs of a TOC entry paragraph that carry its label text: the text runs
   *  before the tab run or the start of the PAGEREF field, whichever first. */
  function tocLabelRunIndexes(p) {
    var idxs = [];
    var runs = p.runs || [];
    for (var i = 0; i < runs.length; i++) {
      var r = runs[i];
      if (r.fldChar || r.instrText) break;
      if ((r.text || '').indexOf('\t') !== -1) break;
      if ((r.text || '') !== '') idxs.push(i);
    }
    return idxs;
  }

  /** Replace a TOC entry paragraph's label text, keeping its first label
   *  run's formatting (and hyperlink, when the label is linked). */
  function setTocLabel(p, text) {
    var idxs = tocLabelRunIndexes(p);
    if (!idxs.length) {
      // No label run: the label may have merged with the tab run
      // ('Label\t') — an editor flush merges adjacent text runs — or the
      // entry is degenerate. Split the tab run at the tab so the label
      // becomes its own run again.
      var runs = p.runs || [];
      for (var k = 0; k < runs.length; k++) {
        var r = runs[k];
        if (r.fldChar || r.instrText) break;
        var ti = (r.text || '').indexOf('\t');
        if (ti !== -1) {
          var label = Object.assign({}, r, { text: text });
          var rest = Object.assign({}, r, { text: r.text.slice(ti) });
          delete rest.footnoteId; delete rest.commentId;
          p.runs = runs.slice(0, k).concat([label, rest]).concat(runs.slice(k + 1));
          return;
        }
      }
      // Degenerate entry: prepend one, borrowing the link
      // of the first run so the entry stays a hyperlink when it was one.
      var first = runs[0] || {};
      var run = { text: text };
      if (first.link || first.linkAnchor) {
        run.link = first.link || '';
        run.linkAnchor = first.linkAnchor || null;
        if (first.linkAttrs) run.linkAttrs = first.linkAttrs.slice();
      }
      if (first.sdtStack) run.sdtStack = first.sdtStack.slice();
      p.runs = [run].concat(runs);
      return;
    }
    p.runs[idxs[0]].text = text;
    for (var k = idxs.length - 1; k >= 1; k--) p.runs.splice(idxs[k], 1);
  }

  /**
   * Insert a Word field TOC after `afterId` (top when null): a content
   * control holding the TOC field (begin / instruction / separate), one
   * entry paragraph per heading (hyperlink to the heading's _Toc bookmark
   * + tab + PAGEREF field with the cached page number '1'), and the field
   * end. `heads` defaults to the document's current headings. Returns
   * {entries, headings}.
   */
  function insertToc(doc, afterId, heads) {
    var list = heads || headings(doc);
    var stack = [{ pr: TOC_SDT_PR, extra: [] }];
    var paras = [];
    var begin = newParagraph('');
    begin.runs = [
      { text: '', fldChar: 'begin' },
      { text: '', instrText: ' TOC \\o "1-3" \\h \\z \\u ' },
      { text: '', fldChar: 'separate' },
    ];
    begin.sdtStack = stack;
    paras.push(begin);
    list.forEach(function (h) {
      var hb = findBlockDeep(doc, h.blockId);
      var name = hb ? ensureBookmark(doc, hb) : null;
      var p = newParagraph('');
      p.style = 'TOC' + h.level;
      p.sdtStack = stack;
      var label = { text: h.text };
      if (name) { label.link = ''; label.linkAnchor = name; }
      p.runs = [
        label,
        { text: '\t' },
        { text: '', fldChar: 'begin' },
        { text: '', instrText: ' PAGEREF ' + (name || '') + ' \\h ' },
        { text: '', fldChar: 'separate' },
        { text: '1' },
        { text: '', fldChar: 'end' },
      ];
      paras.push(p);
    });
    var end = newParagraph('');
    end.runs = [{ text: '', fldChar: 'end' }];
    end.sdtStack = stack;
    paras.push(end);
    var at = -1;
    if (afterId) {
      at = (doc.blocks || []).findIndex(function (b) { return b.id === afterId; });
      if (at === -1) throw new Error('insertToc: block ' + afterId + ' not found');
      doc.blocks.splice.apply(doc.blocks, [at + 1, 0].concat(paras));
    } else {
      doc.blocks.unshift.apply(doc.blocks, paras);
    }
    doc.toc = ns.docx.detectToc(doc);
    return { entries: list.length, headings: list.length };
  }

  /**
   * Rebuild the TOC entries from the document's current headings: entry
   * labels are rewritten in place (hyperlink, tab and PAGEREF field runs
   * untouched — page numbers stay cached; Word recomputes them on open),
   * entries are added (cloned from the last entry, re-linked to the new
   * heading's bookmark) or removed to match the heading count. When the
   * document has no TOC yet, one is inserted at the top. Returns
   * {updated, entries, headings}.
   */
  function updateToc(doc, afterId) {
    var heads = headings(doc);
    if (!doc.toc) {
      var created = insertToc(doc, afterId || null, heads);
      return { updated: true, entries: created.entries, headings: heads.length };
    }
    var entries = (doc.toc.entryIds || [])
      .map(function (id) { return findBlockDeep(doc, id); })
      .filter(function (b) { return b && b.type === 'paragraph'; });
    var template = entries[entries.length - 1] || null;
    var beginPara = (doc.blocks || []).find(function (b) {
      return b.type === 'paragraph' && (b.runs || []).some(function (r) {
        return r.instrText && /^\s*TOC[\s\\]/.test(r.instrText);
      });
    });
    for (var i = 0; i < heads.length; i++) {
      if (i < entries.length) {
        setTocLabel(entries[i], heads[i].text);
        entries[i].style = 'TOC' + heads[i].level;
        // Re-link the entry to its heading's bookmark: an editor flush
        // drops hyperlink state, and updateToc is the repair point.
        var hb0 = findBlockDeep(doc, heads[i].blockId);
        var name0 = hb0 ? ensureBookmark(doc, hb0) : null;
        if (name0) {
          (entries[i].runs || []).forEach(function (r) {
            if ((r.text || '') === heads[i].text) {
              r.link = ''; r.linkAnchor = name0; delete r.linkAttrs;
            }
          });
        }
      } else {
        var p;
        if (template) {
          p = JSON.parse(JSON.stringify(template));
          p.id = ns.docx.nextId();
        } else {
          p = newParagraph('');
          if (beginPara && beginPara.sdtStack) p.sdtStack = JSON.parse(JSON.stringify(beginPara.sdtStack));
        }
        p.style = 'TOC' + heads[i].level;
        var hb = findBlockDeep(doc, heads[i].blockId);
        var name = hb ? ensureBookmark(doc, hb) : null;
        setTocLabel(p, heads[i].text);
        // Re-link the cloned entry to the new heading's bookmark: the
        // label run keeps the old anchor unless it is reset here, and the
        // PAGEREF field must point at the new bookmark too.
        (p.runs || []).forEach(function (r) {
          if ((r.text || '') === heads[i].text && name) {
            r.link = ''; r.linkAnchor = name; delete r.linkAttrs;
          }
          if (r.instrText && /PAGEREF/.test(r.instrText) && name) {
            r.instrText = ' PAGEREF ' + name + ' \\h ';
          }
        });
        var lastIdx = -1;
        if (entries.length) {
          lastIdx = (doc.blocks || []).findIndex(function (b) { return b.id === entries[entries.length - 1].id; });
        } else if (beginPara) {
          lastIdx = (doc.blocks || []).findIndex(function (b) { return b.id === beginPara.id; });
        }
        if (lastIdx === -1) doc.blocks.push(p);
        else doc.blocks.splice(lastIdx + 1, 0, p);
        entries.push(p);
      }
    }
    for (var j = entries.length - 1; j >= heads.length; j--) {
      var idx = (doc.blocks || []).findIndex(function (b) { return b.id === entries[j].id; });
      if (idx !== -1) doc.blocks.splice(idx, 1);
    }
    doc.toc = ns.docx.detectToc(doc);
    return { updated: true, entries: heads.length, headings: heads.length };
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
    findInDoc: findInDoc,
    replaceRange: replaceRange,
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
    setHeader: setHeader,
    setFooter: setFooter,
    headerFooter: headerFooter,
    headerFooterText: headerFooterText,
    addPageNumber: addPageNumber,
    addFootnote: addFootnote,
    footnoteNumbers: footnoteNumbers,
    footnoteText: footnoteText,
    addComment: addComment,
    commentNumbers: commentNumbers,
    commentText: commentText,
    headings: headings,
    tocEntries: tocEntries,
    insertToc: insertToc,
    updateToc: updateToc,
    clearFormatting: clearFormatting,
    wordCount: wordCount,
    setPage: setPage,
  };
})(globalThis.DockAnything = globalThis.DockAnything || {});
