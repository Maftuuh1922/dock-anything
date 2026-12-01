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
      // Build flattened text with run offsets.
      var flat = '';
      var map = []; // for each char: {run, idx}
      p.runs.forEach(function (r, ri) {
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
          continue;
        }
        if (k === endRun) {
          if (tail) newRuns.push(tail);
          continue;
        }
        if (k > startRun && k < endRun) continue; // consumed
        newRuns.push(runs[k]);
      }
      p.runs = newRuns.filter(function (r) { return r.text !== '' || r.insAuthor || r.delAuthor; });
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
  };
})(globalThis.DockAnything = globalThis.DockAnything || {});
