/*! DockAnything Standalone v2.1.0 — Zero-Dependency, Container-Free Browser DOCX Editor & Document API (MIT)
 *  Usage: <script src="dock-anything.standalone.js"></script>
 *         <dock-anything-editor standalone theme="modern" mode="editing"></dock-anything-editor>
 */
/* --- engine/zip.js --- */
/*
 * DockAnything — ZIP reader/writer for DOCX packages.
 * Zero dependencies; runs in browsers (CompressionStream) and Node (node:zlib).
 * Handles methods 0 (store) and 8 (deflate) — the only two used by DOCX files.
 */
(function (ns) {
  'use strict';

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(buf) {
    var c = 0xffffffff;
    for (var i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  var hasCompression = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
  var nodeZlib = null;

  async function loadNodeZlib() {
    if (!nodeZlib) {
      var zlib = await import('node:zlib');
      var util = await import('node:util');
      nodeZlib = {
        inflateRaw: util.promisify(zlib.inflateRaw),
        deflateRaw: util.promisify(zlib.deflateRaw),
      };
    }
    return nodeZlib;
  }

  async function inflateRaw(bytes) {
    if (hasCompression) {
      var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    var z = await loadNodeZlib();
    return new Uint8Array(await z.inflateRaw(Buffer.from(bytes)));
  }

  async function deflateRaw(bytes) {
    if (hasCompression) {
      var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    var z = await loadNodeZlib();
    return new Uint8Array(await z.deflateRaw(Buffer.from(bytes)));
  }

  function u16(view, off) { return view.getUint16(off, true); }
  function u32(view, off) { return view.getUint32(off, true); }

  /**
   * Read a ZIP archive.
   * @param {Uint8Array} bytes
   * @returns {Map<string, {method:number, data:Uint8Array}>} decompressed entries
   */
  async function readZip(bytes) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // EOCD: scan backwards for signature 0x06054b50 within the last 64 KB + 22.
    var eocd = -1;
    var stop = Math.max(0, bytes.length - 22 - 65535);
    for (var i = bytes.length - 22; i >= stop; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('zip: end-of-central-directory not found');

    var MAX_ENTRIES = 10000;
    var MAX_ENTRY_BYTES = 50 * 1024 * 1024;
    var MAX_TOTAL_BYTES = 150 * 1024 * 1024;
    var totalDecompressed = 0;
    var total = u16(view, eocd + 10);
    if (total > MAX_ENTRIES) {
      var eCnt = new Error('zip security: entry count ' + total + ' exceeds limit ' + MAX_ENTRIES);
      eCnt.code = 'ZIP_BOMB';
      throw eCnt;
    }
    var cdOffset = u32(view, eocd + 16);
    var entries = new Map();
    var dec = new TextDecoder('utf-8');
    var pos = cdOffset;

    for (var n = 0; n < total; n++) {
      if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) {
        throw new Error('zip: bad central directory entry at ' + pos);
      }
      var flags = u16(view, pos + 8);
      var method = u16(view, pos + 10);
      var compSize = u32(view, pos + 20);
      var uncompSize = u32(view, pos + 24);
      if (uncompSize > MAX_ENTRY_BYTES) {
        var eBig = new Error('zip security: entry exceeds max decompressed size (' + uncompSize + ' bytes)');
        eBig.code = 'ZIP_BOMB';
        throw eBig;
      }
      if (uncompSize > 1024 * 1024 && compSize > 0 && (uncompSize / compSize) > 150) {
        var eRat = new Error('zip security: suspicious compression ratio (' + Math.round(uncompSize / compSize) + ':1)');
        eRat.code = 'ZIP_BOMB';
        throw eRat;
      }
      var nameLen = u16(view, pos + 28);
      var extraLen = u16(view, pos + 30);
      var commentLen = u16(view, pos + 32);
      var localOffset = u32(view, pos + 42);
      var name = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;

      // Local header: sizes may be zeroed when a data descriptor was used (bit 3);
      // the central directory always holds the authoritative sizes.
      if (view.getUint32(localOffset, true) !== 0x04034b50) {
        throw new Error('zip: bad local header for ' + name);
      }
      var lNameLen = u16(view, localOffset + 26);
      var lExtraLen = u16(view, localOffset + 28);
      var dataStart = localOffset + 30 + lNameLen + lExtraLen;
      var comp = bytes.subarray(dataStart, dataStart + compSize);

      if (name.endsWith('/')) continue; // directory entry
      var data;
      if (method === 0) data = comp.slice();
      else if (method === 8) data = await inflateRaw(comp);
      else throw new Error('zip: unsupported compression method ' + method + ' for ' + name);
      void flags;
      if (data.length > MAX_ENTRY_BYTES || (totalDecompressed + data.length) > MAX_TOTAL_BYTES) {
        var eTot = new Error('zip security: total decompressed size exceeds limit');
        eTot.code = 'ZIP_BOMB';
        throw eTot;
      }
      if (data.length > 1024 * 1024 && compSize > 0 && (data.length / compSize) > 150) {
        var eRat2 = new Error('zip security: decompressed ratio exceeds 150:1');
        eRat2.code = 'ZIP_BOMB';
        throw eRat2;
      }
      totalDecompressed += data.length;
      entries.set(name, { method: method, data: data });
    }
    return entries;
  }

  /**
   * Write a ZIP archive (deflate, falling back to store when larger).
   * @param {Map<string, Uint8Array>} entries
   * @returns {Promise<Uint8Array>}
   */
  async function writeZip(entries) {
    var enc = new TextEncoder();
    var chunks = [];
    var central = [];
    var offset = 0;
    var now = new Date();
    var dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() / 2) & 0x1f);
    var dosDate = (((now.getFullYear() - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

    for (var _pair of entries) {
      var name = _pair[0];
      var data = _pair[1];
      var nameBytes = enc.encode(name);
      var comp = await deflateRaw(data);
      var method = 8;
      if (comp.length >= data.length) { comp = data; method = 0; }
      var crc = crc32(data);

      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);          // version needed
      lv.setUint16(6, 0x0800, true);      // flags: UTF-8 names
      lv.setUint16(8, method, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, comp.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      local.set(nameBytes, 30);

      chunks.push(local, comp);

      var cd = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);          // version made by
      cv.setUint16(6, 20, true);          // version needed
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, method, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, comp.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + comp.length;
    }

    var centralSize = central.reduce(function (s, c) { return s + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.size, true);
    ev.setUint16(10, entries.size, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    var out = new Uint8Array(offset + centralSize + 22);
    var pos = 0;
    for (var c1 of chunks) { out.set(c1, pos); pos += c1.length; }
    for (var c2 of central) { out.set(c2, pos); pos += c2.length; }
    out.set(eocd, pos);
    return out;
  }

  ns.zip = { crc32: crc32, readZip: readZip, writeZip: writeZip, inflateRaw: inflateRaw, deflateRaw: deflateRaw };
})(globalThis.DockAnything = globalThis.DockAnything || {});


/* --- engine/xml.js --- */
/*
 * DockAnything — minimal XML parser/serializer for OOXML.
 * Preserves element order, attribute order, namespaces and entity handling.
 * Skips comments/PIs/DOCTYPE (never meaningful inside word/document.xml bodies).
 */
(function (ns) {
  'use strict';

  var ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

  function decodeEntities(s) {
    if (s.indexOf('&') === -1) return s;
    return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, function (m, body) {
      if (body[0] === '#') {
        var code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return Object.prototype.hasOwnProperty.call(ENTITIES, body) ? ENTITIES[body] : m;
    });
  }

  function escapeText(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function escapeAttr(s) {
    return escapeText(s).replace(/"/g, '&quot;');
  }

  /**
   * Parse a full XML document.
   * @returns {{name:string, attrs:Array<[string,string]>, children:Array}} the root element
   */
  function parseXml(str) {
    var root = { name: '#root', attrs: [], children: [] };
    var stack = [root];
    var i = 0;
    var len = str.length;

    while (i < len) {
      var lt = str.indexOf('<', i);
      if (lt === -1) {
        pushText(stack[stack.length - 1], str.slice(i));
        break;
      }
      if (lt > i) pushText(stack[stack.length - 1], str.slice(i, lt));

      if (str.startsWith('<!--', lt)) {
        var endc = str.indexOf('-->', lt + 4);
        var cval = endc === -1 ? str.slice(lt + 4) : str.slice(lt + 4, endc);
        // Keep comments as nodes so raw parts (pPrRaw, inlines, ...) can
        // round-trip them instead of silently dropping them.
        stack[stack.length - 1].children.push({ type: 'comment', value: cval });
        i = endc === -1 ? len : endc + 3;
        continue;
      }
      if (str.startsWith('<![CDATA[', lt)) {
        var endd = str.indexOf(']]>', lt + 9);
        var cdata = str.slice(lt + 9, endd === -1 ? len : endd);
        stack[stack.length - 1].children.push({ type: 'text', value: cdata, cdata: true });
        i = endd === -1 ? len : endd + 3;
        continue;
      }
      if (str.startsWith('<?', lt)) {
        var endp = str.indexOf('?>', lt + 2);
        i = endp === -1 ? len : endp + 2;
        continue;
      }
      if (str.startsWith('<!', lt)) {
        if (/^<!(?:DOCTYPE|ENTITY)\b/i.test(str.slice(lt, lt + 24))) {
          var xxeErr = new Error('xml security: DOCTYPE / ENTITY declarations are forbidden (XXE protection)');
          xxeErr.code = 'XML_SECURITY';
          throw xxeErr;
        }
        // DOCTYPE with possible internal subset [...]
        var j = lt + 2, depth = 0;
        while (j < len) {
          var ch = str[j];
          if (ch === '[') depth++;
          else if (ch === ']') depth--;
          else if (ch === '>' && depth <= 0) break;
          j++;
        }
        i = j + 1;
        continue;
      }
      if (str.startsWith('</', lt)) {
        var gt = str.indexOf('>', lt);
        if (stack.length > 1) stack.pop();
        i = gt === -1 ? len : gt + 1;
        continue;
      }

      // Start tag: <name attr="v" ...> or <name .../>
      var p = lt + 1;
      var nameEnd = p;
      while (nameEnd < len && !/[\s/>]/.test(str[nameEnd])) nameEnd++;
      var name = str.slice(p, nameEnd);
      if (!name) throw new Error('xml: empty tag name at ' + lt);

      var attrs = [];
      var selfClose = false;
      var q = nameEnd;
      while (q < len) {
        while (q < len && /\s/.test(str[q])) q++;
        if (q >= len) break;
        var c = str[q];
        if (c === '>') { q++; break; }
        if (c === '/') {
          if (str[q + 1] === '>') { selfClose = true; q += 2; break; }
          q++;
          continue;
        }
        // attribute name
        var anStart = q;
        while (q < len && !/[\s=/>]/.test(str[q])) q++;
        var attrName = str.slice(anStart, q);
        while (q < len && /\s/.test(str[q])) q++;
        var attrValue = '';
        if (str[q] === '=') {
          q++;
          while (q < len && /\s/.test(str[q])) q++;
          var quote = str[q];
          if (quote === '"' || quote === "'") {
            q++;
            var vStart = q;
            while (q < len && str[q] !== quote) q++;
            attrValue = str.slice(vStart, q);
            q++; // closing quote
          } else {
            var uStart = q;
            while (q < len && !/[\s>]/.test(str[q])) q++;
            attrValue = str.slice(uStart, q);
          }
        }
        if (attrName) attrs.push([attrName, decodeEntities(attrValue)]);
      }

      var node = { type: 'el', name: name, attrs: attrs, children: [] };
      stack[stack.length - 1].children.push(node);
      if (!selfClose) {
        if (stack.length >= 256) {
          var depErr = new Error('xml security: element nesting depth exceeds 256');
          depErr.code = 'XML_SECURITY';
          throw depErr;
        }
        stack.push(node);
      }
      i = q;
    }

    var doc = root.children.find(function (n) { return n.type === 'el'; });
    if (!doc) throw new Error('xml: no root element');
    return doc;
  }

  function pushText(parent, raw) {
    if (!raw) return;
    parent.children.push({ type: 'text', value: decodeEntities(raw) });
  }

  function serializeXml(node) {
    if (node.type === 'text') return node.cdata ? '<![CDATA[' + node.value + ']]>' : escapeText(node.value);
    if (node.type === 'comment') return '<!--' + node.value + '-->';
    if (node.type !== 'el') return '';
    var attrs = '';
    for (var i = 0; i < node.attrs.length; i++) {
      attrs += ' ' + node.attrs[i][0] + '="' + escapeAttr(node.attrs[i][1]) + '"';
    }
    if (!node.children.length) return '<' + node.name + attrs + '/>';
    var inner = '';
    for (var j = 0; j < node.children.length; j++) inner += serializeXml(node.children[j]);
    return '<' + node.name + attrs + '>' + inner + '</' + node.name + '>';
  }

  /** Opening tag of an element (for preserving the w:document root verbatim). */
  function openTag(node) {
    var attrs = '';
    for (var i = 0; i < node.attrs.length; i++) {
      attrs += ' ' + node.attrs[i][0] + '="' + escapeAttr(node.attrs[i][1]) + '"';
    }
    return '<' + node.name + attrs + '>';
  }

  function attr(node, name) {
    for (var i = 0; i < node.attrs.length; i++) {
      if (node.attrs[i][0] === name) return node.attrs[i][1];
    }
    return null;
  }

  function childrenNamed(node, name) {
    return node.children.filter(function (c) { return c.type === 'el' && c.name === name; });
  }

  function firstNamed(node, name) {
    return node.children.find(function (c) { return c.type === 'el' && c.name === name; }) || null;
  }

  /** Concatenated text of an element (all descendant text nodes). */
  function textOf(node) {
    var out = '';
    (function walk(n) {
      if (!n.children) return;
      for (var i = 0; i < n.children.length; i++) {
        var c = n.children[i];
        if (c.type === 'text') out += c.value;
        else if (c.type === 'el') walk(c);
      }
    })(node);
    return out;
  }

  ns.xml = {
    parseXml: parseXml,
    serializeXml: serializeXml,
    openTag: openTag,
    attr: attr,
    childrenNamed: childrenNamed,
    firstNamed: firstNamed,
    textOf: textOf,
    escapeText: escapeText,
    escapeAttr: escapeAttr,
  };
})(globalThis.DockAnything = globalThis.DockAnything || {});


/* --- engine/docx.js --- */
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

/* --- engine/ops.js --- */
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


/* --- engine/pdf-writer.js --- */
/*
 * DockAnything — Pure-JS Zero-Dependency Native PDF 1.4 Writer.
 *
 * Converts a DockAnything OOXML document model directly into a valid,
 * multi-page PDF 1.4 Uint8Array — ZERO Chromium, ZERO LibreOffice, ZERO
 * containers, ZERO external dependencies. Works identically in browsers
 * (offline download), Node.js, `dock rpc`, native SEA binary, and every SDK.
 *
 * Supports:
 *   - Page size, orientation, and margins (twips -> PDF points)
 *   - Headings (Title, Heading1..3), paragraphs, alignment, list bullets/numbers
 *   - Bold, italic, underline, strikethrough, run hex colors
 *   - Tracked changes (green underline for w:ins, red strikethrough for w:del)
 *   - Tables with borders, cell shading (w:shd), colSpan (w:gridSpan), and
 *     automatic header-row repetition across page breaks
 *   - Diagonal watermark on every page, headers/footers, Page X of Y
 *   - Signature block cards and Cryptographic Audit Seal stamp
 */
(function (ns) {
  'use strict';

  var TWIPS_PER_PT = 20;

  // Approximate Helvetica character width table (in thousandths of an em)
  var NARROW = 'ijlI1.,;:\'"!|()[]{} ';
  var WIDE = 'MWm@%#&QGOD';
  function charWidth(ch, bold) {
    var w = 556;
    if (NARROW.indexOf(ch) !== -1) w = 278;
    else if (ch === 'f' || ch === 'r' || ch === 't') w = 333;
    else if (WIDE.indexOf(ch) !== -1) w = 778;
    else if (ch >= 'A' && ch <= 'Z') w = 667;
    else if (ch >= '0' && ch <= '9') w = 556;
    return bold ? w * 1.06 : w;
  }

  function measureText(str, fontSize, bold) {
    var total = 0;
    for (var i = 0; i < str.length; i++) total += charWidth(str[i], bold);
    return (total / 1000) * fontSize;
  }

  // Sanitize Unicode to PDF WinAnsiEncoding-safe ASCII/Latin-1 (keeping readable glyphs)
  function pdfClean(str) {
    return String(str == null ? '' : str)
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/\u2022/g, '*')
      .replace(/\u2611/g, '[x]')
      .replace(/\u2610/g, '[ ]')
      .replace(/\u270D/g, '[Signed]')
      .replace(/\u2026/g, '...')
      .replace(/\u00A0/g, ' ')
      .replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
  }

  function pdfEsc(str) {
    return pdfClean(str)
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
  }

  function parseHexColor(hex, fallback) {
    if (!hex || typeof hex !== 'string') return fallback;
    var clean = hex.replace(/^#/, '').trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
    return [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255,
    ];
  }

  function fmt(n) {
    return (Math.round(n * 100) / 100).toString();
  }

  function rgbFill(rgb) {
    return fmt(rgb[0]) + ' ' + fmt(rgb[1]) + ' ' + fmt(rgb[2]) + ' rg';
  }

  function rgbStroke(rgb) {
    return fmt(rgb[0]) + ' ' + fmt(rgb[1]) + ' ' + fmt(rgb[2]) + ' RG';
  }

  function fontKey(bold, italic) {
    if (bold && italic) return '/F4';
    if (bold) return '/F2';
    if (italic) return '/F3';
    return '/F1';
  }

  function styleDefaults(style) {
    var s = String(style || '').toLowerCase();
    if (s === 'title') return { size: 22, bold: true, color: [0.06, 0.09, 0.16], spaceBefore: 4, spaceAfter: 12 };
    if (s === 'subtitle') return { size: 13, bold: false, color: [0.39, 0.45, 0.55], spaceBefore: 0, spaceAfter: 10 };
    if (s === 'heading1' || s === 'heading 1') return { size: 16, bold: true, color: [0.12, 0.23, 0.37], spaceBefore: 14, spaceAfter: 6 };
    if (s === 'heading2' || s === 'heading 2') return { size: 13, bold: true, color: [0.15, 0.39, 0.92], spaceBefore: 12, spaceAfter: 5 };
    if (s === 'heading3' || s === 'heading 3') return { size: 11.5, bold: true, color: [0.12, 0.16, 0.23], spaceBefore: 8, spaceAfter: 4 };
    return { size: 10.5, bold: false, color: [0.09, 0.11, 0.15], spaceBefore: 0, spaceAfter: 6 };
  }

  function wrapSegments(segments, maxWidth) {
    var lines = [];
    var cur = [];
    var curW = 0;

    function pushLine() {
      lines.push({ segs: cur, width: curW });
      cur = [];
      curW = 0;
    }

    segments.forEach(function (seg) {
      var text = pdfClean(seg.text || '');
      if (!text) return;
      var parts = text.split(/(\s+)/);
      parts.forEach(function (tok) {
        if (!tok) return;
        var w = measureText(tok, seg.size, seg.bold);
        if (cur.length && curW + w > maxWidth && tok.trim()) {
          pushLine();
          tok = tok.replace(/^\s+/, '');
          w = measureText(tok, seg.size, seg.bold);
        }
        // Hard-break ultra-long single word
        if (!cur.length && w > maxWidth && tok.length > 4) {
          var chunk = '';
          for (var i = 0; i < tok.length; i++) {
            var cand = chunk + tok[i];
            if (measureText(cand, seg.size, seg.bold) > maxWidth && chunk) {
              cur.push(Object.assign({}, seg, { text: chunk, width: measureText(chunk, seg.size, seg.bold) }));
              curW += measureText(chunk, seg.size, seg.bold);
              pushLine();
              chunk = tok[i];
            } else {
              chunk = cand;
            }
          }
          if (chunk) {
            var cw = measureText(chunk, seg.size, seg.bold);
            cur.push(Object.assign({}, seg, { text: chunk, width: cw }));
            curW += cw;
          }
          return;
        }
        if (tok) {
          cur.push(Object.assign({}, seg, { text: tok, width: w }));
          curW += w;
        }
      });
    });
    if (cur.length || !lines.length) pushLine();
    // Coalesce adjacent segments with identical style so native PDF font kerning renders crisply
    return lines.map(function (ln) {
      var merged = [];
      ln.segs.forEach(function (seg) {
        var prev = merged.length ? merged[merged.length - 1] : null;
        if (
          prev &&
          prev.size === seg.size &&
          prev.bold === seg.bold &&
          prev.italic === seg.italic &&
          prev.underline === seg.underline &&
          prev.strike === seg.strike &&
          String(prev.color) === String(seg.color) &&
          String(prev.bg) === String(seg.bg)
        ) {
          prev.text += seg.text;
          prev.width += seg.width;
        } else {
          merged.push(Object.assign({}, seg));
        }
      });
      return { segs: merged, width: ln.width };
    });
  }

  function extractText(blocks) {
    return (blocks || []).map(function (b) {
      if (b.type !== 'paragraph') return '';
      return (b.runs || []).filter(function (r) { return !r.delAuthor; }).map(function (r) { return r.text || ''; }).join('');
    }).filter(Boolean).join('  ');
  }

  /**
   * Generate a valid multi-page PDF 1.4 Uint8Array from a DockAnything document model.
   * @param {object} doc DockAnything OOXML document model
   * @param {object} [opts] { showTrackedChanges?: boolean, showPageNumbers?: boolean }
   * @returns {Uint8Array}
   */
  function generatePdf(doc, opts) {
    opts = opts || {};
    var showTracked = opts.showTrackedChanges !== false;
    var pg = (doc && doc.page) || {};
    var pageW = (pg.width || 11906) / TWIPS_PER_PT;
    var pageH = (pg.height || 16838) / TWIPS_PER_PT;
    if (pg.orientation === 'landscape' && pageW < pageH) {
      var tmp = pageW; pageW = pageH; pageH = tmp;
    }
    var mTop = (pg.marginTop || 1440) / TWIPS_PER_PT;
    var mBottom = (pg.marginBottom || 1440) / TWIPS_PER_PT;
    var mLeft = (pg.marginLeft || 1440) / TWIPS_PER_PT;
    var mRight = (pg.marginRight || 1440) / TWIPS_PER_PT;
    var contentW = Math.max(120, pageW - mLeft - mRight);

    var headerText = (doc && doc.headers && doc.headers.default) ? extractText(doc.headers.default.blocks) : '';
    var footerText = (doc && doc.footers && doc.footers.default) ? extractText(doc.footers.default.blocks) : '';

    var pageStreams = [];
    var curStream = [];
    var cursorY = pageH - mTop;

    function startPage() {
      curStream = [];
      pageStreams.push(curStream);
      cursorY = pageH - mTop;

      // Diagonal Watermark behind content
      if (doc && doc.watermark && doc.watermark.text) {
        var wm = doc.watermark;
        var wmColor = parseHexColor(wm.color, [0.80, 0.84, 0.89]);
        // Lighten toward white based on opacity (PDF 1.4 without ExtGState)
        var alpha = typeof wm.opacity === 'number' ? Math.max(0.08, Math.min(0.6, wm.opacity)) : 0.25;
        var blended = [
          1 - (1 - wmColor[0]) * alpha,
          1 - (1 - wmColor[1]) * alpha,
          1 - (1 - wmColor[2]) * alpha,
        ];
        var wmSize = Math.min(84, Math.max(28, Number(wm.fontSize) || 64));
        var wmTxt = pdfEsc(String(wm.text).toUpperCase());
        var cx = pageW / 2;
        var cy = pageH / 2;
        var ang = (wm.diagonal !== false) ? (35 * Math.PI / 180) : 0;
        var cos = Math.cos(ang), sin = Math.sin(ang);
        var wmW = measureText(String(wm.text).toUpperCase(), wmSize, true);
        var tx = cx - (wmW / 2) * cos + (wmSize * 0.3) * sin;
        var ty = cy - (wmW / 2) * sin - (wmSize * 0.3) * cos;
        curStream.push('q');
        curStream.push(rgbFill(blended));
        curStream.push('BT /F2 ' + fmt(wmSize) + ' Tf ' + fmt(cos) + ' ' + fmt(sin) + ' ' + fmt(-sin) + ' ' + fmt(cos) + ' ' + fmt(tx) + ' ' + fmt(ty) + ' Tm (' + wmTxt + ') Tj ET');
        curStream.push('Q');
      }

      // Page Header
      if (headerText) {
        curStream.push('q');
        curStream.push(rgbFill([0.42, 0.48, 0.55]));
        curStream.push('BT /F1 8.5 Tf ' + fmt(mLeft) + ' ' + fmt(pageH - mTop / 2) + ' Td (' + pdfEsc(headerText) + ') Tj ET');
        curStream.push(rgbStroke([0.85, 0.88, 0.91]) + ' 0.5 w ' + fmt(mLeft) + ' ' + fmt(pageH - mTop / 2 - 4) + ' m ' + fmt(pageW - mRight) + ' ' + fmt(pageH - mTop / 2 - 4) + ' l S');
        curStream.push('Q');
      }
    }

    function ensureSpace(needed) {
      if (cursorY - needed < mBottom + 12) {
        startPage();
      }
    }

    function buildParagraphSegments(p) {
      var def = styleDefaults(p.style);
      var segs = [];
      if (p.list && p.list.numId) {
        segs.push({ text: '* ', size: def.size, bold: true, italic: false, underline: false, strike: false, color: def.color, bg: null });
      }
      (p.runs || []).forEach(function (r) {
        if (r.delAuthor && !showTracked) return;
        var txt = r.text || '';
        if (!txt) return;
        var bold = r.bold !== undefined ? Boolean(r.bold) : def.bold;
        var italic = Boolean(r.italic);
        var size = r.fontSize ? Number(r.fontSize) : def.size;
        var color = r.color ? parseHexColor(r.color, def.color) : def.color;
        var underline = Boolean(r.underline);
        var strike = Boolean(r.strike);
        var bg = null;
        if (r.insAuthor) {
          color = [0.09, 0.40, 0.20];
          underline = true;
          bg = [0.86, 0.99, 0.91];
        } else if (r.delAuthor) {
          color = [0.60, 0.11, 0.11];
          strike = true;
          bg = [0.99, 0.89, 0.89];
        }
        segs.push({ text: txt, size: size, bold: bold, italic: italic, underline: underline, strike: strike, color: color, bg: bg });
      });
      return { def: def, segs: segs };
    }

    function renderParagraph(p) {
      // Special card rendering for signed signature blocks
      var sigTag = null;
      var sigAlias = null;
      var isSigSdt = false;
      if (Array.isArray(p.sdtStack)) {
        p.sdtStack.forEach(function (s) {
          if (!s || !s.pr) return;
          var tm = /<w:tag\b[^>]*w:val="([^"]+)"/.exec(s.pr);
          var am = /<w:alias\b[^>]*w:val="([^"]+)"/.exec(s.pr);
          if (am) sigAlias = am[1];
          if (tm && doc && doc.signatures && doc.signatures[tm[1]]) { sigTag = tm[1]; isSigSdt = true; }
          if (/<w:signature\b|dock:signature|fieldType="signature"/i.test(s.pr) || (tm && /sig/i.test(tm[1]))) {
            sigTag = sigTag || (tm ? tm[1] : null);
            isSigSdt = true;
          }
        });
      }
      if (isSigSdt) {
        var sig = (sigTag && doc && doc.signatures) ? doc.signatures[sigTag] : null;
        var boxH = sig ? 52 : 42;
        var boxW = Math.min(contentW, 260);
        ensureSpace(boxH + 10);
        var boxY = cursorY - boxH;
        curStream.push('q');
        if (sig) {
          curStream.push(rgbFill([0.95, 0.97, 1.0]) + ' ' + rgbStroke([0.58, 0.77, 0.99]) + ' 0.8 w ' + fmt(mLeft) + ' ' + fmt(boxY) + ' ' + fmt(boxW) + ' ' + fmt(boxH) + ' re B');
          if (sigAlias) {
            curStream.push(rgbFill([0.38, 0.45, 0.55]));
            curStream.push('BT /F2 7.5 Tf ' + fmt(mLeft + 10) + ' ' + fmt(boxY + 40) + ' Td (' + pdfEsc(sigAlias) + ') Tj ET');
          }
          curStream.push(rgbFill([0.12, 0.23, 0.54]));
          curStream.push('BT /F4 15 Tf ' + fmt(mLeft + 10) + ' ' + fmt(boxY + 21) + ' Td (' + pdfEsc(sig.signer) + ') Tj ET');
          curStream.push(rgbFill([0.30, 0.36, 0.45]));
          curStream.push('BT /F1 8 Tf ' + fmt(mLeft + 10) + ' ' + fmt(boxY + 8) + ' Td (' + pdfEsc('Signed by ' + sig.signer + ' on ' + String(sig.signedAt || '').slice(0, 10)) + ') Tj ET');
        } else {
          curStream.push(rgbFill([0.98, 0.98, 0.99]) + ' ' + rgbStroke([0.65, 0.70, 0.78]) + ' 0.8 w [4 2] 0 d ' + fmt(mLeft) + ' ' + fmt(boxY) + ' ' + fmt(boxW) + ' ' + fmt(boxH) + ' re B');
          curStream.push(rgbFill([0.35, 0.41, 0.50]));
          curStream.push('BT /F2 8.5 Tf ' + fmt(mLeft + 10) + ' ' + fmt(boxY + 24) + ' Td (' + pdfEsc(sigAlias || 'Signature Required') + ') Tj ET');
          curStream.push('BT /F3 8 Tf ' + fmt(mLeft + 10) + ' ' + fmt(boxY + 10) + ' Td (' + pdfEsc('Click to sign in DockAnything') + ') Tj ET');
        }
        curStream.push('Q');
        cursorY = boxY - 10;
        return;
      }

      var built = buildParagraphSegments(p);
      var def = built.def;
      var indentL = (p.indentLeft || 0) / TWIPS_PER_PT;
      var availW = Math.max(80, contentW - indentL);
      var lines = wrapSegments(built.segs, availW);
      var lineH = (def.size * 1.42);
      cursorY -= def.spaceBefore;

      lines.forEach(function (line) {
        ensureSpace(lineH);
        var x = mLeft + indentL;
        if (p.align === 'center') x = mLeft + indentL + Math.max(0, (availW - line.width) / 2);
        else if (p.align === 'right') x = mLeft + indentL + Math.max(0, availW - line.width);
        var baseline = cursorY - def.size;

        line.segs.forEach(function (seg) {
          if (seg.bg) {
            curStream.push('q ' + rgbFill(seg.bg) + ' ' + fmt(x) + ' ' + fmt(baseline - 2) + ' ' + fmt(seg.width) + ' ' + fmt(seg.size + 3) + ' re f Q');
          }
          curStream.push('q ' + rgbFill(seg.color) + ' BT ' + fontKey(seg.bold, seg.italic) + ' ' + fmt(seg.size) + ' Tf ' + fmt(x) + ' ' + fmt(baseline) + ' Td (' + pdfEsc(seg.text) + ') Tj ET Q');
          if (seg.underline) {
            curStream.push('q ' + rgbStroke(seg.color) + ' 0.6 w ' + fmt(x) + ' ' + fmt(baseline - 1.5) + ' m ' + fmt(x + seg.width) + ' ' + fmt(baseline - 1.5) + ' l S Q');
          }
          if (seg.strike) {
            curStream.push('q ' + rgbStroke(seg.color) + ' 0.7 w ' + fmt(x) + ' ' + fmt(baseline + seg.size * 0.32) + ' m ' + fmt(x + seg.width) + ' ' + fmt(baseline + seg.size * 0.32) + ' l S Q');
          }
          x += seg.width;
        });
        cursorY -= lineH;
      });
      cursorY -= def.spaceAfter;
    }

    function renderTable(tbl) {
      var rows = tbl.rows || [];
      if (!rows.length) return;
      // Compute max logical columns across rows
      var maxCols = 1;
      rows.forEach(function (row) {
        var cnt = 0;
        row.forEach(function (c) {
          var sm = c.tcPrRaw && /<w:gridSpan\b[^>]*w:val="(\d+)"/.exec(c.tcPrRaw);
          cnt += sm ? Number(sm[1]) : 1;
        });
        if (cnt > maxCols) maxCols = cnt;
      });
      var unitW = contentW / maxCols;
      var padX = 6, padY = 5;

      function measureRow(row) {
        var maxH = 20;
        var layouts = [];
        var colCursor = 0;
        row.forEach(function (cell) {
          var sm = cell.tcPrRaw && /<w:gridSpan\b[^>]*w:val="(\d+)"/.exec(cell.tcPrRaw);
          var span = sm ? Number(sm[1]) : 1;
          var cellW = unitW * span;
          var shdM = cell.tcPrRaw && /<w:shd\b[^>]*w:fill="([0-9A-Fa-f]{6})"/.exec(cell.tcPrRaw);
          var bg = (shdM && shdM[1].toLowerCase() !== 'auto') ? parseHexColor(shdM[1], null) : null;
          var cellLines = [];
          (cell.blocks || []).forEach(function (blk) {
            if (blk.type === 'paragraph') {
              var b = buildParagraphSegments(blk);
              wrapSegments(b.segs, Math.max(24, cellW - padX * 2)).forEach(function (ln) {
                cellLines.push({ ln: ln, size: b.def.size });
              });
            }
          });
          var h = Math.max(20, padY * 2 + cellLines.length * 13.5);
          if (h > maxH) maxH = h;
          layouts.push({ x: mLeft + colCursor * unitW, w: cellW, bg: bg, lines: cellLines });
          colCursor += span;
        });
        return { height: maxH, layouts: layouts };
      }

      function drawRow(rowSpec) {
        var topY = cursorY;
        var botY = topY - rowSpec.height;
        rowSpec.layouts.forEach(function (c) {
          curStream.push('q');
          if (c.bg) {
            curStream.push(rgbFill(c.bg) + ' ' + fmt(c.x) + ' ' + fmt(botY) + ' ' + fmt(c.w) + ' ' + fmt(rowSpec.height) + ' re f');
          }
          curStream.push(rgbStroke([0.80, 0.84, 0.89]) + ' 0.5 w ' + fmt(c.x) + ' ' + fmt(botY) + ' ' + fmt(c.w) + ' ' + fmt(rowSpec.height) + ' re S');
          var ty = topY - padY - 9.5;
          c.lines.forEach(function (item) {
            var tx = c.x + padX;
            item.ln.segs.forEach(function (seg) {
              var sz = Math.min(seg.size, 9.8);
              curStream.push(rgbFill(seg.color) + ' BT ' + fontKey(seg.bold, seg.italic) + ' ' + fmt(sz) + ' Tf ' + fmt(tx) + ' ' + fmt(ty) + ' Td (' + pdfEsc(seg.text) + ') Tj ET');
              tx += measureText(seg.text, sz, seg.bold);
            });
            ty -= 13.5;
          });
          curStream.push('Q');
        });
        cursorY = botY;
      }

      cursorY -= 4;
      var headerRowSpec = measureRow(rows[0]);
      rows.forEach(function (row, ri) {
        var spec = ri === 0 ? headerRowSpec : measureRow(row);
        if (cursorY - spec.height < mBottom + 12) {
          startPage();
          // Repeat table header automatically on new page!
          if (ri > 0) drawRow(headerRowSpec);
        }
        drawRow(spec);
      });
      cursorY -= 8;
    }

    startPage();
    ((doc && doc.blocks) || []).forEach(function (b) {
      if (b.type === 'paragraph') renderParagraph(b);
      else if (b.type === 'table') renderTable(b);
    });

    // Stamp page footers, page numbers, and cryptographic seal summary on every page
    var totalPages = pageStreams.length;
    var sealNote = (doc && doc.auditSeal && doc.auditSeal.digest)
      ? ('Sealed by ' + (doc.auditSeal.signer || 'DockAnything') + ' (' + (doc.auditSeal.algorithm || 'SHA-256') + '): ' + String(doc.auditSeal.digest).slice(0, 16) + '...')
      : '';
    pageStreams.forEach(function (stream, idx) {
      var fy = mBottom / 2;
      stream.push('q');
      stream.push(rgbFill([0.45, 0.50, 0.58]));
      var leftFoot = [footerText, sealNote].filter(Boolean).join('  |  ');
      if (leftFoot) {
        stream.push('BT /F1 8 Tf ' + fmt(mLeft) + ' ' + fmt(fy) + ' Td (' + pdfEsc(leftFoot) + ') Tj ET');
      }
      if (opts.showPageNumbers !== false) {
        var pn = 'Page ' + (idx + 1) + ' of ' + totalPages;
        var pnW = measureText(pn, 8.5, false);
        stream.push('BT /F1 8.5 Tf ' + fmt(pageW - mRight - pnW) + ' ' + fmt(fy) + ' Td (' + pdfEsc(pn) + ') Tj ET');
      }
      stream.push('Q');
    });

    // Assemble PDF 1.4 binary with exact byte offsets in xref table
    var objects = [];
    function addObj(body) {
      objects.push(body);
      return objects.length; // 1-based PDF object number
    }

    var f1 = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    var f2 = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    var f3 = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>');
    var f4 = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-BoldOblique /Encoding /WinAnsiEncoding >>');

    var pagesObjNum = objects.length + 1;
    objects.push(''); // placeholder for /Pages catalog
    var pageObjNums = [];

    pageStreams.forEach(function (lines) {
      var contentStr = lines.join('\n') + '\n';
      var contentLen = new TextEncoder().encode(contentStr).length;
      var contentNum = addObj('<< /Length ' + contentLen + ' >>\nstream\n' + contentStr + 'endstream');
      var pageNum = addObj(
        '<< /Type /Page /Parent ' + pagesObjNum + ' 0 R /MediaBox [0 0 ' + fmt(pageW) + ' ' + fmt(pageH) + '] ' +
        '/Resources << /Font << /F1 ' + f1 + ' 0 R /F2 ' + f2 + ' 0 R /F3 ' + f3 + ' 0 R /F4 ' + f4 + ' 0 R >> >> ' +
        '/Contents ' + contentNum + ' 0 R >>'
      );
      pageObjNums.push(pageNum);
    });

    objects[pagesObjNum - 1] = '<< /Type /Pages /Kids [' + pageObjNums.map(function (n) { return n + ' 0 R'; }).join(' ') + '] /Count ' + pageObjNums.length + ' >>';
    var catalogNum = addObj('<< /Type /Catalog /Pages ' + pagesObjNum + ' 0 R >>');
    var infoNum = addObj('<< /Producer (DockAnything Pure-JS PDF Engine) /Creator (DockAnything) >>');

    var enc = new TextEncoder();
    var chunks = [];
    var offset = 0;
    function pushStr(s) {
      var b = enc.encode(s);
      chunks.push(b);
      offset += b.length;
    }

    pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    var offsets = [0];
    for (var i = 0; i < objects.length; i++) {
      offsets.push(offset);
      pushStr((i + 1) + ' 0 obj\n' + objects[i] + '\nendobj\n');
    }
    var xrefOff = offset;
    pushStr('xref\n0 ' + (objects.length + 1) + '\n');
    pushStr('0000000000 65535 f \n');
    for (var k = 1; k <= objects.length; k++) {
      pushStr(String(offsets[k]).padStart(10, '0') + ' 00000 n \n');
    }
    pushStr('trailer\n<< /Size ' + (objects.length + 1) + ' /Root ' + catalogNum + ' 0 R /Info ' + infoNum + ' 0 R >>\nstartxref\n' + xrefOff + '\n%%EOF\n');

    var totalLen = chunks.reduce(function (a, b) { return a + b.length; }, 0);
    var result = new Uint8Array(totalLen);
    var pos = 0;
    chunks.forEach(function (c) { result.set(c, pos); pos += c.length; });
    return result;
  }

  ns.pdf = {
    generatePdf: generatePdf,
  };
})(globalThis.DockAnything = globalThis.DockAnything || {});


/* --- engine/doc-api.js --- */
/*
 * DockAnything — Canonical Document API (Browser + Node.js, Zero Dependencies).
 *
 * Implements the Query -> Target -> Mutate -> Receipt contract across every
 * host (browser editor, headless Node SDK, JSON-RPC stdio bridge for Python/
 * Go/PHP/Ruby/Java/Rust, REST API, CLI, and MCP):
 *
 *   1. Query:   doc.query.match({ select: { type, pattern, ... }, require })
 *   2. Target:  model-native address bound to the current document revision
 *   3. Mutate:  doc.replace / insert / delete / format / fields / tables / ...
 *   4. Receipt: { ok, status, operation, revision, previousRevision, detail, ... }
 *
 * Features:
 *   - Document modes: 'editing' | 'suggesting' | 'viewing'
 *   - Per-change Tracked Changes: list / get / decide('accept'|'reject')
 *   - Threaded Comments: list / add / reply / resolve / delete
 *   - Content Controls (SDT Fields): list / get / set / create / lock
 *   - Table Operations: list / getCell / setCell / addRow / deleteRow /
 *     addColumn / deleteColumn / applyStyle
 *   - Bookmarks: list / add / remove
 *   - Watermarks: get / set / remove (OOXML header VML + metadata)
 *   - Redline Compare: compareWith(otherDocOrBytes) -> real w:ins / w:del
 *   - Mutation Plans: plan(ops) dry-run + applyPlan(ops) atomic grouped batch
 *   - History Groups: history.beginGroup() / endGroup() / undo() / redo()
 *   - Projections: export.toDocx / toHtml / toMarkdown / toText / toJson
 */
(function (ns) {
  'use strict';

  var API_VERSION = '2.1.0';

  function err(code, message, extra) {
    var e = new Error(message);
    e.code = code;
    if (extra && typeof extra === 'object') {
      Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    }
    return e;
  }

  function cloneModel(doc) {
    // Deep-clone mutable model while preserving binary entries Map safely.
    var copy = {};
    Object.keys(doc).forEach(function (k) {
      if (k === 'entries') {
        var m = new Map();
        if (doc.entries) {
          doc.entries.forEach(function (v, ek) {
            var data = v && v.data ? v.data : v;
            m.set(ek, { data: data ? new Uint8Array(data) : new Uint8Array(0) });
          });
        }
        copy.entries = m;
      } else if (k === 'rels') {
        copy.rels = null;
      } else {
        copy[k] = doc[k] === undefined ? undefined : JSON.parse(JSON.stringify(doc[k]));
      }
    });
    return copy;
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function escXml(s) {
    return escHtml(s).replace(/'/g, '&apos;');
  }

  function attrVal(xmlStr, tagName, attrName) {
    if (!xmlStr) return null;
    var re = new RegExp('<' + tagName + '\\b[^>]*\\b' + attrName + '="([^"]*)"', 'i');
    var m = re.exec(xmlStr);
    return m ? m[1] : null;
  }

  function setSdtPrTag(prXml, tagName, attrName, value) {
    var base = prXml && prXml.indexOf('<w:sdtPr') !== -1 ? prXml : '<w:sdtPr></w:sdtPr>';
    var selfRe = new RegExp('<' + tagName + '\\b[^>]*\\/?>', 'i');
    var fullRe = new RegExp('<' + tagName + '\\b[^>]*>[\\s\\S]*?<\\/' + tagName + '>', 'i');
    var cleaned = base.replace(fullRe, '').replace(selfRe, '');
    if (value === null || value === undefined || value === '' || value === 'unlocked') {
      return cleaned;
    }
    var elem = '<' + tagName + ' ' + attrName + '="' + escXml(value) + '"/>';
    if (cleaned.indexOf('</w:sdtPr>') !== -1) {
      return cleaned.replace('</w:sdtPr>', elem + '</w:sdtPr>');
    }
    if (cleaned.indexOf('/>') !== -1) {
      return cleaned.replace(/\/>$/, '>' + elem + '</w:sdtPr>');
    }
    return '<w:sdtPr>' + elem + '</w:sdtPr>';
  }

  function parseSdtMeta(sdt) {
    if (!sdt || !sdt.pr) return null;
    var pr = sdt.pr;
    var tag = attrVal(pr, 'w:tag', 'w:val');
    var alias = attrVal(pr, 'w:alias', 'w:val');
    var lock = attrVal(pr, 'w:lock', 'w:val') || 'unlocked';
    var id = attrVal(pr, 'w:id', 'w:val');
    if (!tag && !alias) return null;
    var fieldType = 'text';
    var checked = null;
    var options = null;
    var dateFormat = null;
    if (/<w(?:14)?:checkBox\b/i.test(pr)) {
      fieldType = 'checkbox';
      var cm = /<w(?:14)?:checked\b[^>]*val="([^"]+)"/i.exec(pr);
      checked = cm ? (cm[1] === '1' || cm[1] === 'true') : false;
    } else if (/<w:dropDownList\b/i.test(pr) || /<w:comboBox\b/i.test(pr)) {
      fieldType = 'dropdown';
      options = [];
      var reOpt = /<w:listItem\b([^>]*)\/>/gi;
      var om;
      while ((om = reOpt.exec(pr))) {
        var attrs = om[1] || '';
        var dv = /w:displayText="([^"]*)"/.exec(attrs);
        var vv = /w:value="([^"]*)"/.exec(attrs);
        var val = (vv && vv[1]) || (dv && dv[1]) || '';
        if (val) options.push(val);
      }
    } else if (/<w:date\b/i.test(pr)) {
      fieldType = 'date';
      var df = /<w:dateFormat\b[^>]*w:val="([^"]+)"/i.exec(pr);
      dateFormat = df ? df[1] : 'yyyy-MM-dd';
    } else if (/^sig_|signature/i.test(tag || '') || /dock-signature/i.test(pr)) {
      fieldType = 'signature';
    }
    return {
      tag: tag || alias, alias: alias || tag, lock: lock, id: id || null,
      fieldType: fieldType, checked: checked, options: options, dateFormat: dateFormat,
    };
  }

  function visibleTextOfParagraph(p) {
    return (p.runs || []).filter(function (r) { return !r.delAuthor; })
      .map(function (r) { return r.text || ''; }).join('');
  }

  function blockPreview(b) {
    if (!b) return '';
    if (b.type === 'paragraph') return visibleTextOfParagraph(b).slice(0, 120);
    if (b.type === 'table') {
      var rows = (b.rows || []).length;
      var cols = rows && b.rows[0] ? b.rows[0].length : 0;
      return '[Table ' + rows + 'x' + cols + ']';
    }
    return '[' + (b.type || 'raw') + ']';
  }

  function parseSimpleMarkdownToBlocks(md) {
    var lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    var out = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { i++; continue; }
      var hm = /^(#{1,3})\s+(.+)$/.exec(line);
      if (hm) {
        out.push({ type: 'paragraph', style: 'Heading' + hm[1].length, text: hm[2].trim() });
        i++;
        continue;
      }
      var bm = /^[-*]\s+(.+)$/.exec(line);
      if (bm) {
        out.push({ type: 'paragraph', list: 'bullet', text: bm[1].trim() });
        i++;
        continue;
      }
      var nm = /^\d+[.)]\s+(.+)$/.exec(line);
      if (nm) {
        out.push({ type: 'paragraph', list: 'number', text: nm[1].trim() });
        i++;
        continue;
      }
      if (line.trim().startsWith('|') && line.trim().endsWith('|')) {
        var rows = [];
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          var rowLine = lines[i].trim();
          var cells = rowLine.slice(1, -1).split('|').map(function (c) { return c.trim(); });
          if (!cells.every(function (c) { return /^:?-{2,}:?$/.test(c); })) {
            rows.push(cells);
          }
          i++;
        }
        if (rows.length) out.push({ type: 'table', rows: rows });
        continue;
      }
      out.push({ type: 'paragraph', text: line });
      i++;
    }
    return out;
  }

  function parseInlineRuns(text) {
    var src = String(text == null ? '' : text);
    var runs = [];
    var re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`)/g;
    var last = 0;
    var m;
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) runs.push({ text: src.slice(last, m.index) });
      if (m[2] !== undefined) runs.push({ text: m[2], bold: true, rPrEdited: true });
      else if (m[3] !== undefined) runs.push({ text: m[3], italic: true, rPrEdited: true });
      else if (m[4] !== undefined) runs.push({ text: m[4], font: 'Consolas', rPrEdited: true });
      last = m.index + m[0].length;
    }
    if (last < src.length || !runs.length) runs.push({ text: src.slice(last) });
    return runs;
  }

  function stripHtmlToBlocks(html) {
    var s = String(html || '');
    var out = [];
    var tagRe = /<(h[1-3]|p|li|tr)[^>]*>([\s\S]*?)<\/\1>/gi;
    var m;
    while ((m = tagRe.exec(s)) !== null) {
      var tag = m[1].toLowerCase();
      var inner = m[2].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
      if (!inner) continue;
      if (tag === 'h1') out.push({ type: 'paragraph', style: 'Heading1', text: inner });
      else if (tag === 'h2') out.push({ type: 'paragraph', style: 'Heading2', text: inner });
      else if (tag === 'h3') out.push({ type: 'paragraph', style: 'Heading3', text: inner });
      else if (tag === 'li') out.push({ type: 'paragraph', list: 'bullet', text: inner });
      else if (tag === 'p') out.push({ type: 'paragraph', text: inner });
    }
    if (!out.length) {
      var plain = s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      if (plain) out.push({ type: 'paragraph', text: plain });
    }
    return out;
  }

  // --- word-level diff for redline compare ----------------------------------

  function tokenizeWords(text) {
    return String(text || '').match(/(\S+|\s+)/g) || [];
  }

  function lcsPairs(a, b) {
    var n = a.length, m = b.length;
    var dp = [];
    for (var i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
    for (var i2 = n - 1; i2 >= 0; i2--) {
      for (var j2 = m - 1; j2 >= 0; j2--) {
        dp[i2][j2] = a[i2] === b[j2] ? dp[i2 + 1][j2 + 1] + 1 : Math.max(dp[i2 + 1][j2], dp[i2][j2 + 1]);
      }
    }
    var pairs = [];
    var x = 0, y = 0;
    while (x < n && y < m) {
      if (a[x] === b[y]) { pairs.push([x, y]); x++; y++; }
      else if (dp[x + 1][y] >= dp[x][y + 1]) x++;
      else y++;
    }
    return pairs;
  }

  function wordDiffRuns(oldText, newText, author, date) {
    var a = tokenizeWords(oldText);
    var b = tokenizeWords(newText);
    var pairs = lcsPairs(a, b);
    var runs = [];
    var ai = 0, bi = 0;
    function pushText(txt, kind) {
      if (!txt) return;
      var r = { text: txt };
      if (kind === 'del') { r.delAuthor = author; r.delDate = date; }
      if (kind === 'ins') { r.insAuthor = author; r.insDate = date; }
      runs.push(r);
    }
    pairs.forEach(function (pair) {
      if (pair[0] > ai) pushText(a.slice(ai, pair[0]).join(''), 'del');
      if (pair[1] > bi) pushText(b.slice(bi, pair[1]).join(''), 'ins');
      pushText(a[pair[0]], null);
      ai = pair[0] + 1;
      bi = pair[1] + 1;
    });
    if (ai < a.length) pushText(a.slice(ai).join(''), 'del');
    if (bi < b.length) pushText(b.slice(bi).join(''), 'ins');
    return runs;
  }

  // --- table styles ---------------------------------------------------------

  var TABLE_STYLES = {
    grid: {
      tblPr: '<w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
        '<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
        '<w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
        '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
        '<w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>' +
        '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>' +
        '</w:tblBorders></w:tblPr>',
      headerFill: 'F1F5F9', headerColor: '0F172A', stripeFill: null,
    },
    striped: {
      tblPr: '<w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
        '<w:top w:val="single" w:sz="6" w:space="0" w:color="2563EB"/>' +
        '<w:bottom w:val="single" w:sz="6" w:space="0" w:color="2563EB"/>' +
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>' +
        '<w:left w:val="none"/><w:right w:val="none"/><w:insideV w:val="none"/>' +
        '</w:tblBorders></w:tblPr>',
      headerFill: '1E40AF', headerColor: 'FFFFFF', stripeFill: 'F8FAFC',
    },
    executive: {
      tblPr: '<w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
        '<w:top w:val="single" w:sz="8" w:space="0" w:color="0F172A"/>' +
        '<w:bottom w:val="single" w:sz="8" w:space="0" w:color="0F172A"/>' +
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
        '<w:left w:val="none"/><w:right w:val="none"/><w:insideV w:val="none"/>' +
        '</w:tblBorders></w:tblPr>',
      headerFill: '0F172A', headerColor: 'FFFFFF', stripeFill: 'F1F5F9',
    },
    clean: {
      tblPr: '<w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
        '<w:top w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>' +
        '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="94A3B8"/>' +
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>' +
        '<w:left w:val="none"/><w:right w:val="none"/><w:insideV w:val="none"/>' +
        '</w:tblBorders></w:tblPr>',
      headerFill: 'F8FAFC', headerColor: '1E293B', stripeFill: null,
    },
    minimal: {
      tblPr: '<w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
        '<w:top w:val="none"/><w:left w:val="none"/><w:right w:val="none"/>' +
        '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="F1F5F9"/>' +
        '<w:insideV w:val="none"/>' +
        '</w:tblBorders></w:tblPr>',
      headerFill: null, headerColor: '0F172A', stripeFill: null,
    },
  };

  function setCellShading(cell, hex) {
    var base = cell.tcPrRaw && cell.tcPrRaw.indexOf('<w:tcPr') !== -1
      ? cell.tcPrRaw
      : '<w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>';
    var cleaned = base.replace(/<w:shd\b[^>]*\/>/g, '');
    if (!hex) {
      cell.tcPrRaw = cleaned;
      return;
    }
    var shd = '<w:shd w:val="clear" w:color="auto" w:fill="' + hex + '"/>';
    cell.tcPrRaw = cleaned.replace('</w:tcPr>', shd + '</w:tcPr>');
  }

  // --- projections (browser + node, zero deps) ------------------------------

  function docToHtml(doc) {
    var parts = ['<!doctype html><html><head><meta charset="utf-8"/><style>',
      'body{font:15px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:800px;margin:2rem auto;padding:0 1rem;color:#0f172a}',
      'table{border-collapse:collapse;width:100%;margin:1rem 0}th,td{border:1px solid #cbd5e1;padding:6px 10px;text-align:left}',
      'ins{background:#dcfce7;color:#166534;text-decoration:none;padding:0 2px;border-radius:2px}',
      'del{background:#fee2e2;color:#991b1b;text-decoration:line-through;padding:0 2px;border-radius:2px}',
      '</style></head><body>'];
    function renderRuns(runs) {
      return (runs || []).map(function (r) {
        if (r.image && r.image.mediaPath) {
          var src = ns.docx.imageDataUrl ? ns.docx.imageDataUrl(doc, r.image.mediaPath) : '';
          return src ? '<img src="' + escHtml(src) + '" alt="' + escHtml(r.image.alt || '') + '"/>' : '';
        }
        var t = escHtml(r.text || '').replace(/\n/g, '<br/>');
        if (r.bold) t = '<strong>' + t + '</strong>';
        if (r.italic) t = '<em>' + t + '</em>';
        if (r.underline) t = '<u>' + t + '</u>';
        if (r.strike) t = '<s>' + t + '</s>';
        if (r.superscript) t = '<sup>' + t + '</sup>';
        if (r.subscript) t = '<sub>' + t + '</sub>';
        if (r.delAuthor) t = '<del data-author="' + escHtml(r.delAuthor) + '">' + t + '</del>';
        else if (r.insAuthor) t = '<ins data-author="' + escHtml(r.insAuthor) + '">' + t + '</ins>';
        return t;
      }).join('');
    }
    function renderBlock(b) {
      if (b.type === 'paragraph') {
        var html = renderRuns(b.runs);
        if (b.style === 'Title' || b.style === 'Heading1') return '<h1>' + html + '</h1>';
        if (b.style === 'Heading2') return '<h2>' + html + '</h2>';
        if (b.style === 'Heading3') return '<h3>' + html + '</h3>';
        return '<p>' + html + '</p>';
      }
      if (b.type === 'table') {
        var rows = (b.rows || []).map(function (row, ri) {
          var tag = ri === 0 ? 'th' : 'td';
          return '<tr>' + row.map(function (cell) {
            return '<' + tag + '>' + (cell.blocks || []).map(renderBlock).join('') + '</' + tag + '>';
          }).join('') + '</tr>';
        }).join('');
        return '<table>' + rows + '</table>';
      }
      return '';
    }
    (doc.blocks || []).forEach(function (b) { parts.push(renderBlock(b)); });
    parts.push('</body></html>');
    return parts.join('\n');
  }

  function docToMarkdown(doc) {
    var out = [];
    var labels = ns.ops.listLabels ? ns.ops.listLabels(doc) : new Map();
    function runsMd(runs) {
      return (runs || []).filter(function (r) { return !r.delAuthor; }).map(function (r) {
        var t = r.text || '';
        if (!t) return '';
        if (r.bold && r.italic) return '***' + t + '***';
        if (r.bold) return '**' + t + '**';
        if (r.italic) return '*' + t + '*';
        if (r.strike) return '~~' + t + '~~';
        return t;
      }).join('');
    }
    (doc.blocks || []).forEach(function (b) {
      if (b.type === 'paragraph') {
        var txt = runsMd(b.runs);
        if (b.style === 'Title' || b.style === 'Heading1') out.push('# ' + txt);
        else if (b.style === 'Heading2') out.push('## ' + txt);
        else if (b.style === 'Heading3') out.push('### ' + txt);
        else if (b.numId) {
          var lbl = labels.get(b.id) || '-';
          out.push((lbl === '•' || lbl === 'o' ? '-' : lbl) + ' ' + txt);
        } else if (txt) out.push(txt);
      } else if (b.type === 'table') {
        var rows = (b.rows || []).map(function (row) {
          return row.map(function (cell) {
            return (cell.blocks || []).map(function (cb) {
              return cb.type === 'paragraph' ? runsMd(cb.runs) : '';
            }).join(' ').trim();
          });
        });
        if (rows.length) {
          out.push('| ' + rows[0].join(' | ') + ' |');
          out.push('| ' + rows[0].map(function () { return '---'; }).join(' | ') + ' |');
          rows.slice(1).forEach(function (r) { out.push('| ' + r.join(' | ') + ' |'); });
        }
      }
    });
    return out.join('\n\n') + '\n';
  }

  // --- DocumentSession ------------------------------------------------------


  // --- Pure-JS SHA-256 (works identically in Browser & Node, zero deps) ----
  var SHA256_K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
  ];
  function sha256Hex(str) {
    var bytes = new TextEncoder().encode(String(str));
    var bitLen = bytes.length * 8;
    var padLen = ((bytes.length + 9 + 63) >> 6) << 6;
    var buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    var dv = new DataView(buf.buffer);
    dv.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(padLen - 4, bitLen >>> 0, false);
    var h0=0x6a09e667,h1=0xbb67ae85,h2=0x3c6ef372,h3=0xa54ff53a,h4=0x510e527f,h5=0x9b05688c,h6=0x1f83d9ab,h7=0x5be0cd19;
    var w = new Int32Array(64);
    for (var o = 0; o < padLen; o += 64) {
      for (var i = 0; i < 16; i++) w[i] = dv.getInt32(o + i * 4, false);
      for (var i = 16; i < 64; i++) {
        var s0 = ((w[i-15]>>>7)|(w[i-15]<<25)) ^ ((w[i-15]>>>18)|(w[i-15]<<14)) ^ (w[i-15]>>>3);
        var s1 = ((w[i-2]>>>17)|(w[i-2]<<15)) ^ ((w[i-2]>>>19)|(w[i-2]<<13)) ^ (w[i-2]>>>10);
        w[i] = (w[i-16] + s0 + w[i-7] + s1) | 0;
      }
      var a=h0,b=h1,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7;
      for (var i = 0; i < 64; i++) {
        var S1 = ((e>>>6)|(e<<26)) ^ ((e>>>11)|(e<<21)) ^ ((e>>>25)|(e<<7));
        var ch = (e & f) ^ ((~e) & g);
        var t1 = (h + S1 + ch + SHA256_K[i] + w[i]) | 0;
        var S0 = ((a>>>2)|(a<<30)) ^ ((a>>>13)|(a<<19)) ^ ((a>>>22)|(a<<10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        h=g; g=f; f=e; e=(d+t1)|0; d=c; c=b; b=a; a=(t1+t2)|0;
      }
      h0=(h0+a)|0; h1=(h1+b)|0; h2=(h2+c)|0; h3=(h3+d)|0;
      h4=(h4+e)|0; h5=(h5+f)|0; h6=(h6+g)|0; h7=(h7+h)|0;
    }
    return [h0,h1,h2,h3,h4,h5,h6,h7].map(function (v) { return (v >>> 0).toString(16).padStart(8, '0'); }).join('');
  }

  function resolvePath(scope, pathStr) {
    var key = String(pathStr || '').trim();
    if (!key) return undefined;
    if (key === '.' || key === 'this') return scope;
    var parts = key.split('.');
    var cur = scope;
    for (var i = 0; i < parts.length; i++) {
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }

  function lookupInStack(stack, key) {
    for (var i = stack.length - 1; i >= 0; i--) {
      var val = resolvePath(stack[i], key);
      if (val !== undefined) return val;
    }
    return undefined;
  }

  function createSession(doc, opts) {
    opts = opts || {};
    var state = {
      doc: doc,
      revision: 1,
      mode: opts.documentMode || opts.mode || 'editing', // 'editing' | 'suggesting' | 'viewing'
      author: opts.author || (opts.user && opts.user.name) || 'DockAnything',
      undoStack: [],
      redoStack: [],
      activeGroup: null,
      listeners: [],
    };

    function emit(event, payload) {
      state.listeners.forEach(function (fn) {
        try { fn(event, payload); } catch (e) { /* listener error isolated */ }
      });
    }

    function requireWritable(operation) {
      if (state.mode === 'viewing') {
        throw err('MODE_READ_ONLY', operation + ' rejected: document is in viewing mode');
      }
    }

    function effectiveChangeMode(override) {
      if (override === 'tracked' || override === 'direct') return override;
      return state.mode === 'suggesting' ? 'tracked' : 'direct';
    }

    function checkRevision(target, allowStale) {
      if (!target || allowStale) return;
      if (target.revision !== undefined && target.revision !== null && target.revision !== state.revision) {
        throw err('STALE_TARGET',
          'target revision ' + target.revision + ' does not match current document revision ' + state.revision +
          ' — re-run query.match() before mutating',
          { targetRevision: target.revision, currentRevision: state.revision });
      }
    }

    function snapshotForUndo() {
      if (state.activeGroup) {
        if (!state.activeGroup.captured) {
          state.activeGroup.before = cloneModel(state.doc);
          state.activeGroup.beforeRevision = state.revision;
          state.activeGroup.captured = true;
        }
        return;
      }
      state.undoStack.push({ doc: cloneModel(state.doc), revision: state.revision });
      if (state.undoStack.length > 50) state.undoStack.shift();
      state.redoStack.length = 0;
    }

    function bumpRevision(operation, detail, extra) {
      var prev = state.revision;
      state.revision += 1;
      var receipt = Object.assign({
        ok: true,
        status: 'applied',
        operation: operation,
        previousRevision: prev,
        revision: state.revision,
        detail: detail || operation + ' applied',
      }, extra || {});
      emit('mutation', receipt);
      return receipt;
    }

    // --- tracked changes enumeration ----------------------------------------

    function listTrackedChanges() {
      var changes = [];
      var seq = 0;
      ns.ops.allParagraphs(state.doc).forEach(function (entry) {
        var p = entry.block;
        var runs = p.runs || [];
        var i = 0;
        while (i < runs.length) {
          var r = runs[i];
          var kind = r.insAuthor ? 'insert' : (r.delAuthor ? 'delete' : null);
          if (!kind) { i++; continue; }
          var author = kind === 'insert' ? r.insAuthor : r.delAuthor;
          var date = kind === 'insert' ? (r.insDate || '') : (r.delDate || '');
          var ooxmlId = kind === 'insert' ? (r.insId || null) : (r.delId || null);
          var start = i;
          var text = r.text || '';
          i++;
          while (i < runs.length) {
            var n = runs[i];
            var nKind = n.insAuthor ? 'insert' : (n.delAuthor ? 'delete' : null);
            var nAuthor = nKind === 'insert' ? n.insAuthor : (nKind === 'delete' ? n.delAuthor : null);
            var nDate = nKind === 'insert' ? (n.insDate || '') : (nKind === 'delete' ? (n.delDate || '') : '');
            var nId = nKind === 'insert' ? (n.insId || null) : (nKind === 'delete' ? (n.delId || null) : null);
            if (nKind === kind && nAuthor === author && nDate === date && nId === ooxmlId) {
              text += n.text || '';
              i++;
            } else break;
          }
          seq++;
          var id = 'tc-' + p.id + '-' + start + '-' + kind[0];
          changes.push({
            id: id,
            index: seq,
            kind: kind,
            blockId: p.id,
            author: author,
            date: date,
            ooxmlId: ooxmlId,
            text: text,
            context: visibleTextOfParagraph(p).slice(0, 140),
            runStart: start,
            runEnd: i,
            target: { kind: 'trackedChange', id: id, blockId: p.id, runStart: start, runEnd: i, revision: state.revision },
          });
        }
      });
      return changes;
    }

    function decideTrackedChange(opts) {
      requireWritable('trackChanges.decide');
      opts = opts || {};
      var decision = opts.decision;
      if (decision !== 'accept' && decision !== 'reject') {
        throw err('INVALID_ARGUMENT', 'decision must be "accept" or "reject"');
      }
      var id = opts.id || (opts.target && opts.target.id);
      if (opts.target) checkRevision(opts.target, opts.allowStale);
      var all = listTrackedChanges();
      var item = all.find(function (c) { return c.id === id; });
      if (!item) throw err('NOT_FOUND', 'tracked change not found: ' + id);
      var block = ns.ops.findBlockDeep(state.doc, item.blockId);
      if (!block || !block.runs) throw err('NOT_FOUND', 'block not found: ' + item.blockId);

      snapshotForUndo();
      var nextRuns = [];
      block.runs.forEach(function (r, idx) {
        if (idx < item.runStart || idx >= item.runEnd) {
          nextRuns.push(r);
          return;
        }
        var keep = (item.kind === 'insert' && decision === 'accept') ||
          (item.kind === 'delete' && decision === 'reject');
        if (keep) {
          var copy = Object.assign({}, r);
          delete copy.insAuthor; delete copy.insDate; delete copy.insId; delete copy.insExtra;
          delete copy.delAuthor; delete copy.delDate; delete copy.delId; delete copy.delExtra;
          nextRuns.push(copy);
        }
      });
      if (!nextRuns.length) nextRuns.push({ text: '' });
      block.runs = nextRuns;

      return bumpRevision('trackChanges.decide',
        decision + 'ed ' + item.kind + ' change "' + item.text.slice(0, 40) + '"',
        { changeId: item.id, decision: decision, affectedBlocks: [item.blockId] });
    }

    // --- content controls (SDT fields) --------------------------------------

    function listFields() {
      var out = [];
      // 1. Block-level SDT fields (paragraphs / tables with block.sdtStack)
      var seenGroups = new Map();
      function scanBlocks(blocks) {
        (blocks || []).forEach(function (b) {
          if (Array.isArray(b.sdtStack) && b.sdtStack.length) {
            b.sdtStack.forEach(function (sdt, depth) {
              var meta = parseSdtMeta(sdt);
              if (!meta) return;
              var key = meta.tag + '::' + (meta.id || b.id) + '::' + depth;
              if (!seenGroups.has(key)) {
                var item = {
                  tag: meta.tag,
                  alias: meta.alias,
                  id: meta.id,
                  lock: meta.lock,
                  fieldType: meta.fieldType,
                  checked: meta.checked,
                  options: meta.options,
                  dateFormat: meta.dateFormat,
                  signature: (state.doc.signatures && state.doc.signatures[meta.tag]) || null,
                  scope: 'block',
                  blockId: b.id,
                  blockIds: [b.id],
                  value: b.type === 'paragraph' ? visibleTextOfParagraph(b) : blockPreview(b),
                  target: { kind: 'field', tag: meta.tag, scope: 'block', blockId: b.id, revision: state.revision },
                };
                seenGroups.set(key, item);
                out.push(item);
              } else {
                var existing = seenGroups.get(key);
                existing.blockIds.push(b.id);
                existing.value += '\n' + (b.type === 'paragraph' ? visibleTextOfParagraph(b) : blockPreview(b));
              }
            });
          }
          // 2. Inline-level SDT fields on runs
          if (b.type === 'paragraph' && Array.isArray(b.runs)) {
            var ri = 0;
            while (ri < b.runs.length) {
              var r = b.runs[ri];
              if (Array.isArray(r.sdtStack) && r.sdtStack.length) {
                var meta2 = parseSdtMeta(r.sdtStack[r.sdtStack.length - 1]);
                if (meta2) {
                  var startRun = ri;
                  var val = r.delAuthor ? '' : (r.text || '');
                  ri++;
                  while (ri < b.runs.length) {
                    var nr = b.runs[ri];
                    var nm = Array.isArray(nr.sdtStack) && nr.sdtStack.length
                      ? parseSdtMeta(nr.sdtStack[nr.sdtStack.length - 1]) : null;
                    if (nm && nm.tag === meta2.tag && nm.id === meta2.id) {
                      if (!nr.delAuthor) val += nr.text || '';
                      ri++;
                    } else break;
                  }
                  out.push({
                    tag: meta2.tag,
                    alias: meta2.alias,
                    id: meta2.id,
                    lock: meta2.lock,
                    fieldType: meta2.fieldType,
                    checked: meta2.checked,
                    options: meta2.options,
                    dateFormat: meta2.dateFormat,
                    scope: 'inline',
                    blockId: b.id,
                    runStart: startRun,
                    runEnd: ri,
                    value: val,
                    target: { kind: 'field', tag: meta2.tag, scope: 'inline', blockId: b.id, runStart: startRun, runEnd: ri, revision: state.revision },
                  });
                  continue;
                }
              }
              ri++;
            }
          }
          if (b.type === 'table') {
            (b.rows || []).forEach(function (row) {
              row.forEach(function (cell) { scanBlocks(cell.blocks); });
            });
          }
        });
      }
      scanBlocks(state.doc.blocks);
      return out;
    }

    function setField(tag, value, opts) {
      requireWritable('fields.set');
      opts = opts || {};
      var fields = listFields().filter(function (f) { return f.tag === tag || f.alias === tag; });
      if (!fields.length) throw err('NOT_FOUND', 'field not found: ' + tag);
      for (var k = 0; k < fields.length; k++) {
        if ((fields[k].lock === 'contentLocked' || fields[k].lock === 'sdtContentLocked') && !opts.force) {
          throw err('FIELD_LOCKED', 'field "' + tag + '" is locked (' + fields[k].lock + ')');
        }
      }
      snapshotForUndo();
      var cm = effectiveChangeMode(opts.changeMode);
      var author = opts.author || state.author;
      var date = new Date().toISOString();
      var affected = [];

      fields.forEach(function (f) {
        var b = ns.ops.findBlockDeep(state.doc, f.blockId);
        if (!b || b.type !== 'paragraph') return;
        affected.push(b.id);
        if (f.scope === 'block') {
          var sdtObj = (b.sdtStack || []).find(function (s) {
            var sm = parseSdtMeta(s);
            return sm && (sm.tag === tag || sm.alias === tag);
          });
          var effectiveVal = value;
          if (f.fieldType === 'checkbox') {
            var isChecked = value === true || value === 'true' || value === '1' || value === 1 || String(value).indexOf('☑') === 0;
            if (sdtObj && sdtObj.pr) {
              sdtObj.pr = sdtObj.pr.replace(/<w:checked\b[^>]*\/>/i, '<w:checked w:val="' + (isChecked ? '1' : '0') + '"/>');
            }
            var labelText = (opts.label !== undefined ? String(opts.label) : (visibleTextOfParagraph(b).replace(/^[☑☐]\s*/, '') || f.alias));
            effectiveVal = (isChecked ? '☑ ' : '☐ ') + labelText;
          } else if (f.fieldType === 'dropdown') {
            if (Array.isArray(f.options) && f.options.length && f.options.indexOf(String(value)) === -1 && !opts.allowCustom) {
              throw err('INVALID_ARGUMENT', 'dropdown "' + tag + '" value must be one of: ' + f.options.join(', '));
            }
          } else if (f.fieldType === 'date') {
            var iso = String(value || '').slice(0, 10);
            if (sdtObj && sdtObj.pr && /^\d{4}-\d{2}-\d{2}$/.test(iso)) {
              sdtObj.pr = sdtObj.pr.replace(/w:fullDate="[^"]*"/, 'w:fullDate="' + iso + 'T00:00:00Z"');
            }
            effectiveVal = iso || String(value == null ? '' : value);
          } else if (f.fieldType === 'signature') {
            state.doc.signatures = state.doc.signatures || {};
            var signer = typeof value === 'object' && value ? (value.signer || value.name || state.author) : String(value || state.author);
            var signedAt = (typeof value === 'object' && value && value.signedAt) ? value.signedAt : date;
            var svgDataUrl = (typeof value === 'object' && value && value.svgDataUrl) ? value.svgDataUrl : null;
            state.doc.signatures[f.tag] = { signer: signer, signedAt: signedAt, style: (value && value.style) || 'cursive', svgDataUrl: svgDataUrl };
            effectiveVal = '✍ Signed by ' + signer + ' (' + signedAt.slice(0, 10) + ')';
          }
          var firstFmt = (b.runs && b.runs[0]) ? Object.assign({}, b.runs[0]) : {};
          delete firstFmt.text; delete firstFmt.delAuthor; delete firstFmt.delDate; delete firstFmt.insAuthor; delete firstFmt.insDate;
          if (cm === 'tracked') {
            var oldTxt = visibleTextOfParagraph(b);
            var delRun = Object.assign({}, firstFmt, { text: oldTxt, delAuthor: author, delDate: date });
            var insRun = Object.assign({}, firstFmt, { text: String(effectiveVal == null ? '' : effectiveVal), insAuthor: author, insDate: date });
            b.runs = oldTxt ? [delRun, insRun] : [insRun];
          } else {
            b.runs = [Object.assign({}, firstFmt, { text: String(effectiveVal == null ? '' : effectiveVal) })];
          }
        } else {
          // inline field
          var tmpl = Object.assign({}, b.runs[f.runStart] || {});
          delete tmpl.text; delete tmpl.delAuthor; delete tmpl.delDate; delete tmpl.insAuthor; delete tmpl.insDate;
          var oldInline = b.runs.slice(f.runStart, f.runEnd).filter(function (r) { return !r.delAuthor; })
            .map(function (r) { return r.text || ''; }).join('');
          var replacementRuns;
          if (cm === 'tracked') {
            replacementRuns = [];
            if (oldInline) replacementRuns.push(Object.assign({}, tmpl, { text: oldInline, delAuthor: author, delDate: date }));
            replacementRuns.push(Object.assign({}, tmpl, { text: String(value == null ? '' : value), insAuthor: author, insDate: date }));
          } else {
            replacementRuns = [Object.assign({}, tmpl, { text: String(value == null ? '' : value) })];
          }
          b.runs.splice.apply(b.runs, [f.runStart, f.runEnd - f.runStart].concat(replacementRuns));
        }
      });

      return bumpRevision('fields.set',
        'updated field "' + tag + '" (' + affected.length + ' occurrence' + (affected.length === 1 ? '' : 's') + ')',
        { tag: tag, occurrences: affected.length, changeMode: cm, affectedBlocks: affected });
    }

    function createField(opts) {
      requireWritable('fields.create');
      opts = opts || {};
      if (!opts.tag) throw err('INVALID_ARGUMENT', 'fields.create requires { tag }');
      var b = opts.blockId ? ns.ops.findBlockDeep(state.doc, opts.blockId) : null;
      if (!b) throw err('NOT_FOUND', 'block not found: ' + opts.blockId);
      snapshotForUndo();
      var sdtId = String(Math.floor(10000000 + Math.random() * 89999999));
      var ftype = opts.fieldType || opts.type || 'text';
      var ctrlXml = '<w:text/>';
      if (ftype === 'checkbox') {
        var initChk = Boolean(opts.checked || opts.value === true || opts.value === 'true');
        ctrlXml = '<w:checkBox><w:checked w:val="' + (initChk ? '1' : '0') + '"/></w:checkBox>';
      } else if (ftype === 'dropdown') {
        var optList = Array.isArray(opts.options) && opts.options.length ? opts.options : ['Option A', 'Option B'];
        ctrlXml = '<w:dropDownList>' + optList.map(function (o) {
          return '<w:listItem w:displayText="' + escXml(String(o)) + '" w:value="' + escXml(String(o)) + '"/>';
        }).join('') + '</w:dropDownList>';
      } else if (ftype === 'date') {
        var initDate = String(opts.value || new Date().toISOString().slice(0, 10)).slice(0, 10);
        ctrlXml = '<w:date w:fullDate="' + escXml(initDate) + 'T00:00:00Z"><w:dateFormat w:val="' + escXml(opts.dateFormat || 'yyyy-MM-dd') + '"/></w:date>';
      } else if (ftype === 'signature') {
        ctrlXml = '<w:placeholder><w:docPart w:val="dock-signature"/></w:placeholder><w:text/>';
      }
      var pr = '<w:sdtPr><w:alias w:val="' + escXml(opts.alias || opts.tag) + '"/>' +
        '<w:tag w:val="' + escXml(opts.tag) + '"/><w:id w:val="' + sdtId + '"/>' +
        (opts.lock && opts.lock !== 'unlocked' ? '<w:lock w:val="' + escXml(opts.lock) + '"/>' : '') +
        ctrlXml + '</w:sdtPr>';
      b.sdtStack = (b.sdtStack || []).concat([{ pr: pr, extra: [] }]);
      if (b.type === 'paragraph') {
        if (ftype === 'checkbox') {
          var chk = Boolean(opts.checked || opts.value === true || opts.value === 'true');
          var lbl = opts.label || visibleTextOfParagraph(b) || opts.alias || opts.tag;
          b.runs = [{ text: (chk ? '☑ ' : '☐ ') + lbl }];
        } else if (ftype === 'dropdown') {
          var initOpt = opts.value !== undefined ? String(opts.value) : (Array.isArray(opts.options) && opts.options[0] ? String(opts.options[0]) : 'Option A');
          b.runs = [{ text: initOpt }];
        } else if (ftype === 'date') {
          b.runs = [{ text: String(opts.value || new Date().toISOString().slice(0, 10)).slice(0, 10) }];
        } else if (ftype === 'signature') {
          if (opts.signer) {
            state.doc.signatures = state.doc.signatures || {};
            var sAt = new Date().toISOString();
            state.doc.signatures[opts.tag] = { signer: String(opts.signer), signedAt: sAt, style: 'cursive', svgDataUrl: opts.svgDataUrl || null };
            b.runs = [{ text: '✍ Signed by ' + opts.signer + ' (' + sAt.slice(0, 10) + ')' }];
          } else {
            b.runs = [{ text: opts.value !== undefined ? String(opts.value) : '[Click to sign — ' + (opts.alias || opts.tag) + ']' }];
          }
        } else if (opts.value !== undefined) {
          b.runs = [{ text: String(opts.value) }];
        }
      }
      return bumpRevision('fields.create', 'created ' + ftype + ' field "' + opts.tag + '" on ' + b.id, {
        tag: opts.tag, alias: opts.alias || opts.tag, fieldType: ftype, lock: opts.lock || 'unlocked', affectedBlocks: [b.id],
      });
    }

    function lockField(tag, lockMode) {
      requireWritable('fields.lock');
      var allowed = ['unlocked', 'sdtLocked', 'contentLocked', 'sdtContentLocked'];
      if (allowed.indexOf(lockMode) === -1) {
        throw err('INVALID_ARGUMENT', 'lock must be one of: ' + allowed.join(', '));
      }
      var count = 0;
      function visit(blocks) {
        (blocks || []).forEach(function (b) {
          (b.sdtStack || []).forEach(function (sdt) {
            var m = parseSdtMeta(sdt);
            if (m && (m.tag === tag || m.alias === tag)) {
              sdt.pr = setSdtPrTag(sdt.pr, 'w:lock', 'w:val', lockMode);
              count++;
            }
          });
          if (b.type === 'paragraph') {
            (b.runs || []).forEach(function (r) {
              (r.sdtStack || []).forEach(function (sdt) {
                var m = parseSdtMeta(sdt);
                if (m && (m.tag === tag || m.alias === tag)) {
                  sdt.pr = setSdtPrTag(sdt.pr, 'w:lock', 'w:val', lockMode);
                  count++;
                }
              });
            });
          }
          if (b.type === 'table') {
            (b.rows || []).forEach(function (row) {
              row.forEach(function (cell) { visit(cell.blocks); });
            });
          }
        });
      }
      snapshotForUndo();
      visit(state.doc.blocks);
      if (!count) {
        state.undoStack.pop();
        throw err('NOT_FOUND', 'field not found: ' + tag);
      }
      return bumpRevision('fields.lock', 'set lock=' + lockMode + ' on field "' + tag + '"', {
        tag: tag, lock: lockMode, updated: count,
      });
    }

    // --- threaded comments --------------------------------------------------

    function ensureCommentThreads() {
      if (!state.doc.commentThreads || typeof state.doc.commentThreads !== 'object') {
        state.doc.commentThreads = {};
      }
      return state.doc.commentThreads;
    }

    function commentBlockMap() {
      var map = {};
      ns.ops.allParagraphs(state.doc).forEach(function (entry) {
        (entry.block.runs || []).forEach(function (r) {
          if (r.commentId !== null && r.commentId !== undefined && !map[r.commentId]) {
            map[r.commentId] = entry.block.id;
          }
        });
      });
      return map;
    }

    function listComments(opts) {
      opts = opts || {};
      var meta = state.doc.commentThreads || {};
      var bmap = commentBlockMap();
      var raw = (state.doc.comments || []).map(function (c) {
        var m = meta[String(c.id)] || {};
        return {
          id: c.id,
          parentId: m.parentId !== undefined ? m.parentId : null,
          author: c.author || '',
          date: c.date || '',
          text: ns.ops.commentText(state.doc, c.id),
          resolved: Boolean(m.resolved),
          resolvedBy: m.resolvedBy || null,
          resolvedAt: m.resolvedAt || null,
          blockId: bmap[c.id] || m.blockId || null,
          replies: [],
          target: { kind: 'comment', commentId: c.id, blockId: bmap[c.id] || null, revision: state.revision },
        };
      });
      var byId = {};
      raw.forEach(function (c) { byId[c.id] = c; });
      var roots = [];
      raw.forEach(function (c) {
        if (c.parentId !== null && byId[c.parentId]) {
          byId[c.parentId].replies.push(c);
        } else {
          roots.push(c);
        }
      });
      if (opts.includeResolved === false) {
        roots = roots.filter(function (c) { return !c.resolved; });
      }
      return roots;
    }

    function addCommentOp(opts) {
      opts = opts || {};
      var blockId = opts.blockId || (opts.target && opts.target.blockId);
      if (!blockId && state.doc.blocks.length) {
        var firstP = ns.ops.allParagraphs(state.doc)[0];
        if (firstP) blockId = firstP.block.id;
      }
      if (!blockId) throw err('INVALID_ARGUMENT', 'comments.add requires blockId or target');
      if (!opts.text || !String(opts.text).trim()) throw err('INVALID_ARGUMENT', 'comments.add requires text');
      if (opts.target) checkRevision(opts.target, opts.allowStale);
      snapshotForUndo();
      var res = ns.ops.addComment(state.doc, blockId, String(opts.text), opts.author || state.author, opts);
      var meta = ensureCommentThreads();
      meta[String(res.id)] = { parentId: null, resolved: false, blockId: blockId };
      return bumpRevision('comments.add', 'added comment #' + res.id + ' on ' + blockId, {
        commentId: res.id, blockId: blockId, affectedBlocks: [blockId],
      });
    }

    function replyCommentOp(opts) {
      opts = opts || {};
      var parentId = Number(opts.commentId);
      var parent = (state.doc.comments || []).find(function (c) { return c.id === parentId; });
      if (!parent) throw err('NOT_FOUND', 'comment not found: ' + opts.commentId);
      if (!opts.text || !String(opts.text).trim()) throw err('INVALID_ARGUMENT', 'comments.reply requires text');
      snapshotForUndo();
      var maxId = 0;
      (state.doc.comments || []).forEach(function (c) { if (c.id > maxId) maxId = c.id; });
      var nextId = maxId + 1;
      var author = opts.author || state.author;
      var date = opts.date || new Date().toISOString();
      var initials = author.split(/\s+/).map(function (w) { return (w[0] || '').toUpperCase(); }).join('').slice(0, 3) || 'U';
      state.doc.comments.push({
        id: nextId,
        author: author,
        date: date,
        initials: initials,
        blocks: [{ type: 'paragraph', id: ns.docx.nextId(), runs: [{ text: String(opts.text) }], inlines: [] }],
        attrs: [['w:id', String(nextId)], ['w:author', author], ['w:date', date], ['w:initials', initials]],
      });
      var meta = ensureCommentThreads();
      var pMeta = meta[String(parentId)] || {};
      meta[String(nextId)] = { parentId: parentId, resolved: false, blockId: pMeta.blockId || commentBlockMap()[parentId] || null };
      return bumpRevision('comments.reply', 'replied to comment #' + parentId + ' with #' + nextId, {
        commentId: nextId, parentId: parentId,
      });
    }

    function resolveCommentOp(opts) {
      opts = opts || {};
      var id = Number(opts.commentId);
      var exists = (state.doc.comments || []).some(function (c) { return c.id === id; });
      if (!exists) throw err('NOT_FOUND', 'comment not found: ' + opts.commentId);
      snapshotForUndo();
      var meta = ensureCommentThreads();
      var cur = meta[String(id)] || { parentId: null };
      cur.resolved = opts.resolved !== false;
      cur.resolvedBy = cur.resolved ? (opts.author || state.author) : null;
      cur.resolvedAt = cur.resolved ? new Date().toISOString() : null;
      meta[String(id)] = cur;
      return bumpRevision('comments.resolve', (cur.resolved ? 'resolved' : 'reopened') + ' comment #' + id, {
        commentId: id, resolved: cur.resolved,
      });
    }

    function deleteCommentOp(opts) {
      requireWritable('comments.delete');
      opts = opts || {};
      var id = Number(opts.commentId);
      var exists = (state.doc.comments || []).some(function (c) { return c.id === id; });
      if (!exists) throw err('NOT_FOUND', 'comment not found: ' + opts.commentId);
      snapshotForUndo();
      var meta = ensureCommentThreads();
      var toDelete = new Set([id]);
      Object.keys(meta).forEach(function (k) {
        if (meta[k] && Number(meta[k].parentId) === id) toDelete.add(Number(k));
      });
      state.doc.comments = (state.doc.comments || []).filter(function (c) { return !toDelete.has(c.id); });
      toDelete.forEach(function (cid) { delete meta[String(cid)]; });
      ns.ops.allParagraphs(state.doc).forEach(function (entry) {
        entry.block.runs = (entry.block.runs || []).filter(function (r) {
          return r.commentId === null || r.commentId === undefined || !toDelete.has(r.commentId);
        });
        entry.block.inlines = (entry.block.inlines || []).filter(function (inl) {
          if (typeof inl !== 'string') return true;
          var m = /commentRange(?:Start|End)[^>]*w:id="(\d+)"/.exec(inl);
          return !m || !toDelete.has(Number(m[1]));
        });
      });
      return bumpRevision('comments.delete', 'deleted comment #' + id, { commentId: id, deletedIds: Array.from(toDelete) });
    }

    // --- tables -------------------------------------------------------------

    function findTable(tableId) {
      var found = null;
      function walk(blocks) {
        (blocks || []).forEach(function (b) {
          if (found) return;
          if (b.type === 'table') {
            if (b.id === tableId) { found = b; return; }
            (b.rows || []).forEach(function (r) { r.forEach(function (c) { walk(c.blocks); }); });
          }
        });
      }
      walk(state.doc.blocks);
      if (!found) throw err('NOT_FOUND', 'table not found: ' + tableId);
      return found;
    }

    function makeCell(text) {
      return {
        tcPrRaw: null,
        tcAttrs: null,
        blocks: [{ type: 'paragraph', id: ns.docx.nextId(), runs: [{ text: String(text == null ? '' : text) }], inlines: [] }],
      };
    }

    function rebuildTblGrid(table) {
      var cols = table.rows[0] ? table.rows[0].length : 0;
      if (!cols) return;
      var wpt = Math.floor(9360 / cols);
      var out = '<w:tblGrid>';
      for (var i = 0; i < cols; i++) out += '<w:gridCol w:w="' + wpt + '"/>';
      out += '</w:tblGrid>';
      table.tblGrid = out;
    }

    var tablesApi = {
      list: function () {
        var out = [];
        function walk(blocks) {
          (blocks || []).forEach(function (b) {
            if (b.type === 'table') {
              var rows = (b.rows || []).length;
              var cols = rows && b.rows[0] ? b.rows[0].length : 0;
              var matrix = (b.rows || []).map(function (row) {
                return row.map(function (cell) {
                  return (cell.blocks || []).map(function (cb) {
                    return cb.type === 'paragraph' ? visibleTextOfParagraph(cb) : '';
                  }).join(' ').trim();
                });
              });
              out.push({
                id: b.id, rows: rows, cols: cols, cells: matrix,
                target: { kind: 'table', tableId: b.id, blockId: b.id, revision: state.revision },
              });
              (b.rows || []).forEach(function (r) { r.forEach(function (c) { walk(c.blocks); }); });
            }
          });
        }
        walk(state.doc.blocks);
        return out;
      },
      getCell: function (opts) {
        opts = opts || {};
        var tbl = findTable(opts.tableId);
        var row = tbl.rows[opts.row];
        if (!row) throw err('OUT_OF_RANGE', 'row out of range: ' + opts.row);
        var cell = row[opts.col];
        if (!cell) throw err('OUT_OF_RANGE', 'col out of range: ' + opts.col);
        return {
          tableId: tbl.id, row: opts.row, col: opts.col,
          text: (cell.blocks || []).map(function (b) { return b.type === 'paragraph' ? visibleTextOfParagraph(b) : ''; }).join('\n'),
          blockId: cell.blocks[0] ? cell.blocks[0].id : null,
        };
      },
      setCell: function (opts) {
        requireWritable('tables.setCell');
        opts = opts || {};
        var tbl = findTable(opts.tableId);
        var row = tbl.rows[opts.row];
        if (!row || !row[opts.col]) throw err('OUT_OF_RANGE', 'cell out of range: [' + opts.row + ',' + opts.col + ']');
        snapshotForUndo();
        var cell = row[opts.col];
        var cm = effectiveChangeMode(opts.changeMode);
        var author = opts.author || state.author;
        var date = new Date().toISOString();
        var p = cell.blocks[0];
        if (!p || p.type !== 'paragraph') {
          p = { type: 'paragraph', id: ns.docx.nextId(), runs: [{ text: '' }], inlines: [] };
          cell.blocks = [p];
        }
        if (cm === 'tracked') {
          var oldTxt = visibleTextOfParagraph(p);
          p.runs = [];
          if (oldTxt) p.runs.push({ text: oldTxt, delAuthor: author, delDate: date });
          p.runs.push({ text: String(opts.text == null ? '' : opts.text), insAuthor: author, insDate: date });
        } else {
          p.runs = [{ text: String(opts.text == null ? '' : opts.text) }];
        }
        return bumpRevision('tables.setCell', 'updated cell [' + opts.row + ',' + opts.col + ']', {
          tableId: tbl.id, row: opts.row, col: opts.col, changeMode: cm, affectedBlocks: [tbl.id],
        });
      },
      addRow: function (opts) {
        requireWritable('tables.addRow');
        opts = opts || {};
        var tbl = findTable(opts.tableId);
        var cols = (tbl.rows[0] ? tbl.rows[0].length : 0) || (opts.cells ? opts.cells.length : 1);
        var cells = [];
        for (var c = 0; c < cols; c++) {
          cells.push(makeCell(opts.cells && opts.cells[c] !== undefined ? opts.cells[c] : ''));
        }
        snapshotForUndo();
        var idx = opts.afterRow !== undefined && opts.afterRow !== null
          ? Math.max(0, Math.min(tbl.rows.length, Number(opts.afterRow) + 1))
          : tbl.rows.length;
        tbl.rows.splice(idx, 0, cells);
        if (tbl.trPrs) tbl.trPrs.splice(idx, 0, null);
        if (tbl.trAttrs) tbl.trAttrs.splice(idx, 0, null);
        return bumpRevision('tables.addRow', 'added row at index ' + idx, {
          tableId: tbl.id, rowIndex: idx, rows: tbl.rows.length, cols: cols, affectedBlocks: [tbl.id],
        });
      },
      deleteRow: function (opts) {
        requireWritable('tables.deleteRow');
        opts = opts || {};
        var tbl = findTable(opts.tableId);
        if (opts.row < 0 || opts.row >= tbl.rows.length) throw err('OUT_OF_RANGE', 'row out of range: ' + opts.row);
        if (tbl.rows.length <= 1) throw err('INVALID_OPERATION', 'cannot delete the last row of a table');
        snapshotForUndo();
        tbl.rows.splice(opts.row, 1);
        if (tbl.trPrs) tbl.trPrs.splice(opts.row, 1);
        if (tbl.trAttrs) tbl.trAttrs.splice(opts.row, 1);
        return bumpRevision('tables.deleteRow', 'deleted row ' + opts.row, {
          tableId: tbl.id, rows: tbl.rows.length, affectedBlocks: [tbl.id],
        });
      },
      addColumn: function (opts) {
        requireWritable('tables.addColumn');
        opts = opts || {};
        var tbl = findTable(opts.tableId);
        var curCols = tbl.rows[0] ? tbl.rows[0].length : 0;
        var idx = opts.afterCol !== undefined && opts.afterCol !== null
          ? Math.max(0, Math.min(curCols, Number(opts.afterCol) + 1))
          : curCols;
        snapshotForUndo();
        tbl.rows.forEach(function (row, ri) {
          row.splice(idx, 0, makeCell(opts.cells && opts.cells[ri] !== undefined ? opts.cells[ri] : ''));
        });
        rebuildTblGrid(tbl);
        return bumpRevision('tables.addColumn', 'added column at index ' + idx, {
          tableId: tbl.id, colIndex: idx, cols: curCols + 1, affectedBlocks: [tbl.id],
        });
      },
      deleteColumn: function (opts) {
        requireWritable('tables.deleteColumn');
        opts = opts || {};
        var tbl = findTable(opts.tableId);
        var curCols = tbl.rows[0] ? tbl.rows[0].length : 0;
        if (opts.col < 0 || opts.col >= curCols) throw err('OUT_OF_RANGE', 'col out of range: ' + opts.col);
        if (curCols <= 1) throw err('INVALID_OPERATION', 'cannot delete the last column of a table');
        snapshotForUndo();
        tbl.rows.forEach(function (row) { row.splice(opts.col, 1); });
        rebuildTblGrid(tbl);
        return bumpRevision('tables.deleteColumn', 'deleted column ' + opts.col, {
          tableId: tbl.id, cols: curCols - 1, affectedBlocks: [tbl.id],
        });
      },
      applyStyle: function (opts) {
        requireWritable('tables.applyStyle');
        opts = opts || {};
        var styleName = opts.style || 'striped';
        var preset = TABLE_STYLES[styleName];
        if (!preset) throw err('INVALID_ARGUMENT', 'unknown table style: ' + styleName + ' (available: ' + Object.keys(TABLE_STYLES).join(', ') + ')');
        var tbl = findTable(opts.tableId);
        snapshotForUndo();
        tbl.tblPrRaw = preset.tblPr;
        tbl.rows.forEach(function (row, ri) {
          row.forEach(function (cell) {
            if (ri === 0) {
              setCellShading(cell, preset.headerFill);
              (cell.blocks || []).forEach(function (b) {
                if (b.type === 'paragraph') {
                  (b.runs || []).forEach(function (r) {
                    r.bold = true;
                    if (preset.headerColor) r.color = preset.headerColor;
                    r.rPrEdited = true;
                  });
                }
              });
            } else {
              setCellShading(cell, (preset.stripeFill && ri % 2 === 0) ? preset.stripeFill : null);
            }
          });
        });
        return bumpRevision('tables.applyStyle', 'applied "' + styleName + '" table style to ' + tbl.id, {
          tableId: tbl.id, style: styleName, affectedBlocks: [tbl.id],
        });
      },
      mergeCells: function (opts) {
        requireWritable('tables.mergeCells');
        opts = opts || {};
        var tbl = findTable(opts.tableId);
        var ri = Number(opts.row), ci = Number(opts.col), span = Number(opts.colSpan || 2);
        if (!tbl.rows[ri] || !tbl.rows[ri][ci]) throw err('OUT_OF_RANGE', 'cell not found: ' + ri + ',' + ci);
        if (span < 2 || ci + span > tbl.rows[ri].length) throw err('OUT_OF_RANGE', 'invalid colSpan: ' + span);
        snapshotForUndo();
        var row = tbl.rows[ri];
        var target = row[ci];
        var totalSpan = 0;
        for (var k = 0; k < span; k++) {
          var c = row[ci + k];
          var sm = c.tcPrRaw && /<w:gridSpan\b[^>]*w:val="(\d+)"/.exec(c.tcPrRaw);
          totalSpan += sm ? Number(sm[1]) : 1;
          if (k > 0) {
            (c.blocks || []).forEach(function (blk) {
              var txt = blk.type === 'paragraph' ? visibleTextOfParagraph(blk).trim() : 'x';
              if (txt) target.blocks.push(blk);
            });
          }
        }
        var pr = target.tcPrRaw || '<w:tcPr></w:tcPr>';
        if (/<w:gridSpan\b/.test(pr)) pr = pr.replace(/<w:gridSpan\b[^>]*\/>/, '<w:gridSpan w:val="' + totalSpan + '"/>');
        else pr = pr.replace('</w:tcPr>', '<w:gridSpan w:val="' + totalSpan + '"/></w:tcPr>');
        target.tcPrRaw = pr;
        row.splice(ci + 1, span - 1);
        return bumpRevision('tables.mergeCells', 'merged ' + span + ' cells at row ' + ri + ', col ' + ci, {
          tableId: tbl.id, row: ri, col: ci, gridSpan: totalSpan, affectedBlocks: [tbl.id],
        });
      },
      splitCell: function (opts) {
        requireWritable('tables.splitCell');
        opts = opts || {};
        var tbl = findTable(opts.tableId);
        var ri = Number(opts.row), ci = Number(opts.col);
        if (!tbl.rows[ri] || !tbl.rows[ri][ci]) throw err('OUT_OF_RANGE', 'cell not found: ' + ri + ',' + ci);
        var cell = tbl.rows[ri][ci];
        var sm = cell.tcPrRaw && /<w:gridSpan\b[^>]*w:val="(\d+)"/.exec(cell.tcPrRaw);
        var span = sm ? Number(sm[1]) : 1;
        if (span <= 1) throw err('INVALID_OPERATION', 'cell is not horizontally merged');
        snapshotForUndo();
        cell.tcPrRaw = cell.tcPrRaw.replace(/<w:gridSpan\b[^>]*\/>/, '');
        var extras = [];
        for (var k = 1; k < span; k++) extras.push(makeCell(''));
        tbl.rows[ri].splice.apply(tbl.rows[ri], [ci + 1, 0].concat(extras));
        return bumpRevision('tables.splitCell', 'split merged cell at row ' + ri + ', col ' + ci + ' into ' + span + ' cells', {
          tableId: tbl.id, row: ri, col: ci, parts: span, affectedBlocks: [tbl.id],
        });
      },
      setColumnWidths: function (opts) {
        requireWritable('tables.setColumnWidths');
        opts = opts || {};
        var tbl = findTable(opts.tableId);
        var widths = Array.isArray(opts.widths) ? opts.widths.map(function (w) { return Math.max(400, Math.round(Number(w))); }) : [];
        if (!widths.length) throw err('INVALID_ARGUMENT', 'widths must be a non-empty array of dxa integers');
        snapshotForUndo();
        tbl.tblGridRaw = '<w:tblGrid>' + widths.map(function (w) { return '<w:gridCol w:w="' + w + '"/>'; }).join('') + '</w:tblGrid>';
        tbl.rows.forEach(function (row) {
          row.forEach(function (cell, ci) {
            var w = widths[Math.min(ci, widths.length - 1)];
            var pr = cell.tcPrRaw || '<w:tcPr></w:tcPr>';
            if (/<w:tcW\b/.test(pr)) pr = pr.replace(/<w:tcW\b[^>]*\/>/, '<w:tcW w:w="' + w + '" w:type="dxa"/>');
            else pr = pr.replace('</w:tcPr>', '<w:tcW w:w="' + w + '" w:type="dxa"/></w:tcPr>');
            cell.tcPrRaw = pr;
          });
        });
        return bumpRevision('tables.setColumnWidths', 'updated column widths on ' + tbl.id, {
          tableId: tbl.id, widths: widths, affectedBlocks: [tbl.id],
        });
      },
    };

    // --- bookmarks ----------------------------------------------------------

    var bookmarksApi = {
      list: function () {
        var out = [];
        ns.ops.allParagraphs(state.doc).forEach(function (entry) {
          var p = entry.block;
          (p.inlines || []).forEach(function (inl) {
            var xml = typeof inl === 'string' ? inl : (inl && inl.xml ? inl.xml : '');
            if (!xml) return;
            var m = /<w:bookmarkStart\b[^>]*w:id="(\d+)"[^>]*w:name="([^"]+)"/.exec(xml) ||
              /<w:bookmarkStart\b[^>]*w:name="([^"]+)"[^>]*w:id="(\d+)"/.exec(xml);
            if (!m) return;
            var isIdFirst = /w:id="[^"]*"[^>]*w:name=/.test(xml);
            var id = isIdFirst ? Number(m[1]) : Number(m[2]);
            var name = isIdFirst ? m[2] : m[1];
            out.push({
              id: id, name: name, blockId: p.id, preview: visibleTextOfParagraph(p).slice(0, 80),
              target: { kind: 'bookmark', name: name, blockId: p.id, revision: state.revision },
            });
          });
        });
        return out;
      },
      add: function (opts) {
        requireWritable('bookmarks.add');
        opts = opts || {};
        if (!opts.name || !/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(opts.name)) {
          throw err('INVALID_ARGUMENT', 'bookmark name must match /^[A-Za-z_][A-Za-z0-9_]{0,39}$/');
        }
        var b = ns.ops.findBlockDeep(state.doc, opts.blockId);
        if (!b || b.type !== 'paragraph') throw err('NOT_FOUND', 'paragraph block not found: ' + opts.blockId);
        var existing = bookmarksApi.list();
        if (existing.some(function (x) { return x.name === opts.name; })) {
          throw err('CONFLICT', 'bookmark already exists: ' + opts.name);
        }
        var maxId = 0;
        existing.forEach(function (x) { if (x.id > maxId) maxId = x.id; });
        var id = maxId + 1;
        snapshotForUndo();
        b.inlines = (b.inlines || []).concat([
          { at: 0, xml: '<w:bookmarkStart w:id="' + id + '" w:name="' + escXml(opts.name) + '"/>' },
          { at: (b.runs || []).length, xml: '<w:bookmarkEnd w:id="' + id + '"/>' },
        ]);
        return bumpRevision('bookmarks.add', 'added bookmark "' + opts.name + '" on ' + b.id, {
          id: id, name: opts.name, blockId: b.id, affectedBlocks: [b.id],
        });
      },
      remove: function (opts) {
        requireWritable('bookmarks.remove');
        opts = opts || {};
        var target = bookmarksApi.list().find(function (x) { return x.name === opts.name; });
        if (!target) throw err('NOT_FOUND', 'bookmark not found: ' + opts.name);
        snapshotForUndo();
        ns.ops.allParagraphs(state.doc).forEach(function (entry) {
          entry.block.inlines = (entry.block.inlines || []).filter(function (inl) {
            var xml = typeof inl === 'string' ? inl : (inl && inl.xml ? inl.xml : '');
            if (!xml) return true;
            if (xml.indexOf('w:bookmarkStart') !== -1 && xml.indexOf('w:name="' + opts.name + '"') !== -1) return false;
            if (xml.indexOf('w:bookmarkEnd') !== -1 && xml.indexOf('w:id="' + target.id + '"') !== -1) return false;
            return true;
          });
        });
        return bumpRevision('bookmarks.remove', 'removed bookmark "' + opts.name + '"', {
          name: opts.name, affectedBlocks: [target.blockId],
        });
      },
    };

    // --- watermark ----------------------------------------------------------

    var watermarkApi = {
      get: function () {
        return state.doc.watermark ? Object.assign({}, state.doc.watermark) : null;
      },
      set: function (opts) {
        requireWritable('watermark.set');
        opts = opts || {};
        var text = String(opts.text || '').trim();
        if (!text) throw err('INVALID_ARGUMENT', 'watermark.set requires non-empty text');
        snapshotForUndo();
        var wm = {
          text: text,
          color: opts.color || '#cbd5e1',
          opacity: opts.opacity !== undefined ? Number(opts.opacity) : 0.35,
          diagonal: opts.diagonal !== false,
          fontSize: opts.fontSize || 64,
        };
        state.doc.watermark = wm;
        // Also ensure a real OOXML header exists carrying a Word-compatible VML watermark run
        var hf = ns.ops.headerFooter(state.doc, 'header', 'default');
        if (!hf) hf = ns.ops.setHeader(state.doc, '');
        // Remove previous DockAnything watermark raw block if any
        hf.blocks = (hf.blocks || []).filter(function (b) {
          return !(b.type === 'raw' && b.xml && b.xml.indexOf('PowerPlusWaterMarkObjectDock') !== -1);
        });
        var rot = wm.diagonal ? 'rotation:315;' : '';
        var vml = '<w:p><w:r><w:pict>' +
          '<v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="PowerPlusWaterMarkObjectDock" ' +
          'style="position:absolute;margin-left:0;margin-top:0;width:468pt;height:117pt;z-index:-251654144;' +
          rot + 'mso-position-horizontal:center;mso-position-vertical:center" ' +
          'fillcolor="' + escXml(wm.color) + '" stroked="f">' +
          '<v:fill opacity="' + escXml(String(wm.opacity)) + '"/>' +
          '<v:textpath style="font-family:&quot;Calibri&quot;;font-size:1pt" string="' + escXml(wm.text) + '"/>' +
          '</v:shape></w:pict></w:r></w:p>';
        hf.blocks.push({ type: 'raw', id: ns.docx.nextId(), xml: vml });
        return bumpRevision('watermark.set', 'set watermark "' + wm.text + '"', { watermark: wm });
      },
      remove: function () {
        requireWritable('watermark.remove');
        snapshotForUndo();
        state.doc.watermark = null;
        (state.doc.headers || []).forEach(function (hf) {
          hf.blocks = (hf.blocks || []).filter(function (b) {
            return !(b.type === 'raw' && b.xml && b.xml.indexOf('PowerPlusWaterMarkObjectDock') !== -1);
          });
        });
        return bumpRevision('watermark.remove', 'removed watermark', { watermark: null });
      },
    };

    // --- query --------------------------------------------------------------

    function queryMatch(spec) {
      spec = spec || {};
      var select = spec.select || spec;
      var type = select.type || 'text';
      var items = [];

      if (type === 'text') {
        var pattern = select.pattern || '';
        if (!pattern) throw err('INVALID_ARGUMENT', 'query.match(type:"text") requires select.pattern');
        if (select.regex) {
          var flags = select.caseSensitive ? 'g' : 'gi';
          var re = new RegExp(pattern, flags);
          ns.ops.allParagraphs(state.doc).forEach(function (entry) {
            var p = entry.block;
            var txt = visibleTextOfParagraph(p);
            re.lastIndex = 0;
            var m;
            while ((m = re.exec(txt)) !== null) {
              if (!m[0].length) { re.lastIndex++; continue; }
              items.push({
                matchKind: 'text',
                blockId: p.id,
                start: m.index,
                end: m.index + m[0].length,
                text: m[0],
                context: txt.slice(Math.max(0, m.index - 24), m.index + m[0].length + 24),
                target: { kind: 'textRange', blockId: p.id, start: m.index, end: m.index + m[0].length, revision: state.revision },
              });
            }
          });
        } else {
          var hits = ns.ops.findInDoc(state.doc, pattern, { caseSensitive: Boolean(select.caseSensitive) });
          hits.forEach(function (hit) {
            var b = ns.ops.findBlockDeep(state.doc, hit.blockId);
            var txt = b ? visibleTextOfParagraph(b) : '';
            items.push({
              matchKind: 'text',
              blockId: hit.blockId,
              start: hit.start,
              end: hit.end,
              text: txt.slice(hit.start, hit.end),
              context: txt.slice(Math.max(0, hit.start - 24), hit.end + 24),
              target: { kind: 'textRange', blockId: hit.blockId, start: hit.start, end: hit.end, revision: state.revision },
            });
          });
        }
      } else if (type === 'paragraph' || type === 'heading') {
        ns.ops.allParagraphs(state.doc).forEach(function (entry) {
          var p = entry.block;
          if (type === 'heading' && !/^Heading[1-3]$|^Title$/.test(p.style || '')) return;
          if (select.style && p.style !== select.style) return;
          var txt = visibleTextOfParagraph(p);
          if (select.pattern) {
            var match = select.caseSensitive
              ? txt.indexOf(select.pattern) !== -1
              : txt.toLowerCase().indexOf(select.pattern.toLowerCase()) !== -1;
            if (!match) return;
          }
          items.push({
            matchKind: type,
            blockId: p.id,
            style: p.style || 'Normal',
            text: txt,
            target: { kind: 'block', blockId: p.id, revision: state.revision },
          });
        });
      } else if (type === 'table') {
        tablesApi.list().forEach(function (t) {
          items.push(Object.assign({ matchKind: 'table' }, t));
        });
      } else if (type === 'field') {
        listFields().forEach(function (f) {
          if (select.tag && f.tag !== select.tag && f.alias !== select.tag) return;
          items.push(Object.assign({ matchKind: 'field' }, f));
        });
      } else if (type === 'trackedChange') {
        listTrackedChanges().forEach(function (tc) {
          if (select.author && tc.author !== select.author) return;
          if (select.kind && tc.kind !== select.kind) return;
          items.push(Object.assign({ matchKind: 'trackedChange' }, tc));
        });
      } else if (type === 'comment') {
        listComments({ includeResolved: select.includeResolved }).forEach(function (c) {
          items.push(Object.assign({ matchKind: 'comment' }, c));
        });
      } else if (type === 'bookmark') {
        bookmarksApi.list().forEach(function (bm) {
          if (select.name && bm.name !== select.name) return;
          items.push(Object.assign({ matchKind: 'bookmark' }, bm));
        });
      } else {
        throw err('INVALID_ARGUMENT', 'unknown query select.type: ' + type);
      }

      if (spec.require === 'single') {
        if (items.length !== 1) {
          throw err('REQUIRE_FAILED', 'expected exactly 1 match, found ' + items.length, { count: items.length });
        }
      } else if (spec.require === 'first') {
        items = items.slice(0, 1);
      }

      return { revision: state.revision, count: items.length, items: items };
    }

    // --- core mutations -----------------------------------------------------

    function replaceOp(opts) {
      requireWritable('replace');
      opts = opts || {};
      var target = opts.target;
      if (!target) throw err('INVALID_ARGUMENT', 'replace requires { target, text }');
      checkRevision(target, opts.allowStale);
      var cm = effectiveChangeMode(opts.changeMode);
      var author = opts.author || state.author;
      var text = opts.text == null ? '' : String(opts.text);

      if (target.kind === 'field') {
        return setField(target.tag, text, { changeMode: cm, author: author, force: opts.force });
      }
      if (target.kind === 'textRange') {
        snapshotForUndo();
        var ok = ns.ops.replaceRange(state.doc, target.blockId, target.start, target.end, text, {
          trackInsert: cm === 'tracked', trackDelete: cm === 'tracked', author: author,
        });
        if (!ok) {
          state.undoStack.pop();
          throw err('TARGET_INVALID', 'could not replace range on ' + target.blockId);
        }
        return bumpRevision('replace',
          cm === 'tracked' ? 'replacement recorded in tracked mode' : 'replacement applied directly',
          { changeMode: cm, affectedBlocks: [target.blockId] });
      }
      if (target.kind === 'block') {
        var b = ns.ops.findBlockDeep(state.doc, target.blockId);
        if (!b || b.type !== 'paragraph') throw err('NOT_FOUND', 'paragraph not found: ' + target.blockId);
        var full = visibleTextOfParagraph(b);
        snapshotForUndo();
        if (full.length > 0) {
          ns.ops.replaceRange(state.doc, b.id, 0, full.length, text, { trackInsert: cm === 'tracked', trackDelete: cm === 'tracked', author: author });
        } else {
          b.runs = [cm === 'tracked'
            ? { text: text, insAuthor: author, insDate: new Date().toISOString() }
            : { text: text }];
        }
        return bumpRevision('replace', 'replaced paragraph ' + b.id, {
          changeMode: cm, affectedBlocks: [b.id],
        });
      }
      throw err('INVALID_ARGUMENT', 'unsupported target.kind for replace: ' + target.kind);
    }

    function insertOp(opts) {
      requireWritable('insert');
      opts = opts || {};
      if (opts.target) checkRevision(opts.target, opts.allowStale);
      var cm = effectiveChangeMode(opts.changeMode);
      var author = opts.author || state.author;
      var date = new Date().toISOString();
      var afterId = opts.afterBlockId || (opts.target && opts.target.blockId) || null;
      var position = opts.position || 'after'; // 'before' | 'after' | 'end'
      var items;
      if (opts.markdown !== undefined) items = parseSimpleMarkdownToBlocks(opts.markdown);
      else if (opts.html !== undefined) items = stripHtmlToBlocks(opts.html);
      else items = [{ type: 'paragraph', style: opts.style || null, text: opts.text == null ? '' : String(opts.text) }];

      snapshotForUndo();
      var idx = state.doc.blocks.length;
      if (position !== 'end' && afterId) {
        var foundIdx = state.doc.blocks.findIndex(function (b) { return b.id === afterId; });
        if (foundIdx !== -1) idx = position === 'before' ? foundIdx : foundIdx + 1;
      }
      var createdIds = [];
      items.forEach(function (spec) {
        if (spec.type === 'table') {
          var tbl = {
            type: 'table', id: ns.docx.nextId(), tblPrRaw: null, tblGrid: null, tblAttrs: null,
            tblExtra: [], trPrs: [], trAttrs: [],
            rows: spec.rows.map(function (r) { return r.map(makeCell); }),
          };
          rebuildTblGrid(tbl);
          state.doc.blocks.splice(idx, 0, tbl);
          createdIds.push(tbl.id);
          idx++;
          return;
        }
        var runs = opts.markdown !== undefined ? parseInlineRuns(spec.text) : [{ text: spec.text || '' }];
        if (cm === 'tracked') {
          runs = runs.map(function (r) { return Object.assign({}, r, { insAuthor: author, insDate: date }); });
        }
        var p = {
          type: 'paragraph', id: ns.docx.nextId(),
          style: spec.style || opts.style || null,
          runs: runs, inlines: [], pPrEdited: Boolean(spec.style || opts.style),
        };
        state.doc.blocks.splice(idx, 0, p);
        if (spec.list) ns.ops.toggleList(state.doc, p.id, spec.list);
        createdIds.push(p.id);
        idx++;
      });

      return bumpRevision('insert', 'inserted ' + createdIds.length + ' block(s)', {
        changeMode: cm, createdBlockIds: createdIds, affectedBlocks: createdIds,
      });
    }

    function deleteOp(opts) {
      requireWritable('delete');
      opts = opts || {};
      var target = opts.target;
      if (!target) throw err('INVALID_ARGUMENT', 'delete requires { target }');
      checkRevision(target, opts.allowStale);
      var cm = effectiveChangeMode(opts.changeMode);
      var author = opts.author || state.author;
      var date = new Date().toISOString();

      if (target.kind === 'textRange') {
        return replaceOp({ target: target, text: '', changeMode: cm, author: author, allowStale: true });
      }
      if (target.kind === 'block' || target.kind === 'table') {
        var bid = target.blockId || target.tableId;
        var b = ns.ops.findBlockDeep(state.doc, bid);
        if (!b) throw err('NOT_FOUND', 'block not found: ' + bid);
        snapshotForUndo();
        if (cm === 'tracked' && b.type === 'paragraph') {
          b.runs = (b.runs || []).map(function (r) {
            if (r.delAuthor) return r;
            return Object.assign({}, r, { delAuthor: author, delDate: date });
          });
          return bumpRevision('delete', 'marked paragraph ' + bid + ' as tracked deletion', {
            changeMode: 'tracked', affectedBlocks: [bid],
          });
        }
        var ok = ns.ops.deleteBlock(state.doc, bid);
        if (!ok) {
          state.undoStack.pop();
          throw err('NOT_FOUND', 'could not delete top-level block: ' + bid);
        }
        return bumpRevision('delete', 'deleted block ' + bid, {
          changeMode: 'direct', affectedBlocks: [bid],
        });
      }
      throw err('INVALID_ARGUMENT', 'unsupported target.kind for delete: ' + target.kind);
    }

    function formatOp(opts) {
      requireWritable('format');
      opts = opts || {};
      var target = opts.target;
      if (!target) throw err('INVALID_ARGUMENT', 'format requires { target }');
      checkRevision(target, opts.allowStale);
      var b = ns.ops.findBlockDeep(state.doc, target.blockId);
      if (!b || b.type !== 'paragraph') throw err('NOT_FOUND', 'paragraph not found: ' + target.blockId);
      snapshotForUndo();
      var runAttrs = {};
      ['bold', 'italic', 'underline', 'strike', 'superscript', 'subscript', 'color', 'size', 'font', 'highlight'].forEach(function (k) {
        if (opts[k] !== undefined) runAttrs[k] = opts[k];
      });
      if (Object.keys(runAttrs).length) {
        var start = target.start !== undefined ? target.start : 0;
        var end = target.end !== undefined ? target.end : visibleTextOfParagraph(b).length;
        ns.ops.formatRange(b, start, end, runAttrs);
      }
      var pAttrs = {};
      ['jc', 'style', 'shading', 'pageBreakBefore', 'spacing', 'ind'].forEach(function (k) {
        if (opts[k] !== undefined) pAttrs[k] = opts[k];
      });
      if (Object.keys(pAttrs).length) {
        ns.ops.setParagraphFormat(state.doc, b.id, pAttrs);
      }
      return bumpRevision('format', 'formatted ' + b.id, { affectedBlocks: [b.id] });
    }

    // --- mutation plans (dry-run preview + atomic apply) --------------------

    function dispatchPlanStep(sess, step) {
      var op = step.op || step.operation;
      var args = step.args || step;
      if (op === 'replace') return sess.replace(Object.assign({}, args, { allowStale: true }));
      if (op === 'insert') return sess.insert(Object.assign({}, args, { allowStale: true }));
      if (op === 'delete') return sess.delete(Object.assign({}, args, { allowStale: true }));
      if (op === 'format') return sess.format(Object.assign({}, args, { allowStale: true }));
      if (op === 'fields.set') return sess.fields.set(args.tag, args.value, args);
      if (op === 'fields.create') return sess.fields.create(args);
      if (op === 'fields.lock') return sess.fields.lock(args.tag, args.lock);
      if (op === 'trackChanges.decide') return sess.trackChanges.decide(Object.assign({}, args, { allowStale: true }));
      if (op === 'comments.add') return sess.comments.add(Object.assign({}, args, { allowStale: true }));
      if (op === 'comments.reply') return sess.comments.reply(args);
      if (op === 'comments.resolve') return sess.comments.resolve(args);
      if (op === 'tables.setCell') return sess.tables.setCell(args);
      if (op === 'tables.addRow') return sess.tables.addRow(args);
      if (op === 'tables.deleteRow') return sess.tables.deleteRow(args);
      if (op === 'tables.addColumn') return sess.tables.addColumn(args);
      if (op === 'tables.deleteColumn') return sess.tables.deleteColumn(args);
      if (op === 'tables.applyStyle') return sess.tables.applyStyle(args);
      if (op === 'bookmarks.add') return sess.bookmarks.add(args);
      if (op === 'bookmarks.remove') return sess.bookmarks.remove(args);
      if (op === 'watermark.set') return sess.watermark.set(args);
      if (op === 'watermark.remove') return sess.watermark.remove();
      throw err('UNKNOWN_OP', 'unknown plan operation: ' + op);
    }

    function planOps(ops) {
      if (!Array.isArray(ops)) throw err('INVALID_ARGUMENT', 'plan requires an array of operations');
      var sim = createSession(cloneModel(state.doc), { mode: state.mode, author: state.author });
      var steps = [];
      var errors = [];
      ops.forEach(function (step, idx) {
        try {
          var receipt = dispatchPlanStep(sim, step);
          steps.push({ index: idx, op: step.op || step.operation, ok: true, receipt: receipt });
        } catch (e) {
          errors.push({ index: idx, op: step.op || step.operation, code: e.code || 'ERROR', message: e.message });
          steps.push({ index: idx, op: step.op || step.operation, ok: false, error: e.message, code: e.code || 'ERROR' });
        }
      });
      return { ok: errors.length === 0, valid: errors.length === 0, revision: state.revision, steps: steps, errors: errors };
    }

    function applyPlanOps(ops) {
      requireWritable('applyPlan');
      var preview = planOps(ops);
      if (!preview.valid) {
        throw err('PLAN_INVALID', 'mutation plan failed validation (' + preview.errors.length + ' error(s)): ' + preview.errors[0].message, {
          errors: preview.errors, steps: preview.steps,
        });
      }
      var group = historyApi.beginGroup();
      var receipts = [];
      try {
        ops.forEach(function (step) { receipts.push(dispatchPlanStep(api, step)); });
      } finally {
        historyApi.endGroup(group);
      }
      return {
        ok: true, status: 'applied', operation: 'applyPlan',
        revision: state.revision, count: receipts.length, receipts: receipts,
      };
    }

    // --- redline compare ----------------------------------------------------

    function compareWith(otherDocOrBytes, opts) {
      requireWritable('compareWith');
      opts = opts || {};
      var author = opts.author || state.author;
      var date = new Date().toISOString();
      var promise = (otherDocOrBytes && otherDocOrBytes.blocks)
        ? Promise.resolve(otherDocOrBytes)
        : ns.docx.parseDocx(otherDocOrBytes instanceof Uint8Array ? otherDocOrBytes : new Uint8Array(otherDocOrBytes));
      return promise.then(function (otherDoc) {
        snapshotForUndo();
        var aParas = state.doc.blocks.filter(function (b) { return b.type === 'paragraph'; });
        var bParas = (otherDoc.blocks || []).filter(function (b) { return b.type === 'paragraph'; });
        var aTexts = aParas.map(visibleTextOfParagraph);
        var bTexts = bParas.map(visibleTextOfParagraph);
        var pairs = lcsPairs(aTexts, bTexts);
        var nextBlocks = [];
        var ai = 0, bi = 0;
        var stats = { unchanged: pairs.length, replaced: 0, inserted: 0, deleted: 0 };

        function flush(aFrom, aTo, bFrom, bTo) {
          var del = aParas.slice(aFrom, aTo);
          var ins = bParas.slice(bFrom, bTo);
          var n = Math.max(del.length, ins.length);
          for (var k = 0; k < n; k++) {
            var pA = del[k], pB = ins[k];
            if (pA && pB) {
              stats.replaced++;
              var merged = Object.assign({}, pA, {
                runs: wordDiffRuns(visibleTextOfParagraph(pA), visibleTextOfParagraph(pB), author, date),
              });
              nextBlocks.push(merged);
            } else if (pA) {
              stats.deleted++;
              nextBlocks.push(Object.assign({}, pA, {
                runs: [{ text: visibleTextOfParagraph(pA), delAuthor: author, delDate: date }],
              }));
            } else if (pB) {
              stats.inserted++;
              nextBlocks.push(Object.assign({}, pB, {
                id: ns.docx.nextId(),
                runs: [{ text: visibleTextOfParagraph(pB), insAuthor: author, insDate: date }],
              }));
            }
          }
        }

        pairs.forEach(function (pair) {
          if (pair[0] > ai || pair[1] > bi) flush(ai, pair[0], bi, pair[1]);
          nextBlocks.push(aParas[pair[0]]);
          ai = pair[0] + 1; bi = pair[1] + 1;
        });
        if (ai < aParas.length || bi < bParas.length) flush(ai, aParas.length, bi, bParas.length);

        // Preserve non-paragraph blocks (tables/raw) at their relative slots if untouched
        var nonParas = state.doc.blocks.filter(function (b) { return b.type !== 'paragraph'; });
        state.doc.blocks = nextBlocks.concat(nonParas);
        return bumpRevision('compareWith',
          'redlined document (+' + stats.inserted + ' / -' + stats.deleted + ' / ~' + stats.replaced + ')',
          { stats: stats, trackedChanges: listTrackedChanges().length });
      });
    }

    // --- history / undo groups ----------------------------------------------

    var historyApi = {
      beginGroup: function () {
        if (state.activeGroup) throw err('GROUP_ALREADY_OPEN', 'nested history groups are not supported');
        var id = 'grp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
        state.activeGroup = { groupId: id, captured: false, before: null, beforeRevision: state.revision };
        return { groupId: id };
      },
      endGroup: function (handle) {
        if (!state.activeGroup) return { closed: false };
        if (handle && handle.groupId && handle.groupId !== state.activeGroup.groupId) {
          throw err('GROUP_MISMATCH', 'groupId does not match the active history group');
        }
        var g = state.activeGroup;
        state.activeGroup = null;
        if (g.captured && g.before) {
          state.undoStack.push({ doc: g.before, revision: g.beforeRevision });
          if (state.undoStack.length > 50) state.undoStack.shift();
          state.redoStack.length = 0;
        }
        return { closed: true, groupId: g.groupId, recorded: Boolean(g.captured) };
      },
      undo: function () {
        if (state.activeGroup) historyApi.endGroup(state.activeGroup);
        if (!state.undoStack.length) return { ok: false, status: 'empty', revision: state.revision };
        state.redoStack.push({ doc: cloneModel(state.doc), revision: state.revision });
        var prev = state.undoStack.pop();
        state.doc = prev.doc;
        return bumpRevision('history.undo', 'undid last change');
      },
      redo: function () {
        if (state.activeGroup) historyApi.endGroup(state.activeGroup);
        if (!state.redoStack.length) return { ok: false, status: 'empty', revision: state.revision };
        state.undoStack.push({ doc: cloneModel(state.doc), revision: state.revision });
        var next = state.redoStack.pop();
        state.doc = next.doc;
        return bumpRevision('history.redo', 'redid change');
      },
      status: function () {
        return {
          canUndo: state.undoStack.length > 0,
          canRedo: state.redoStack.length > 0,
          undoDepth: state.undoStack.length,
          redoDepth: state.redoStack.length,
          activeGroup: state.activeGroup ? state.activeGroup.groupId : null,
        };
      },
    };

    // --- public session API -------------------------------------------------


    // --- Mail-Merge Template Engine ({{var}}, {{#each}}, {{#if}}, {{#unless}}) ---
    function renderTemplateOp(data, opts) {
      requireWritable('renderTemplate');
      opts = opts || {};
      var rootData = data && typeof data === 'object' ? data : {};
      var stats = { replacements: 0, expandedLoops: 0, unresolvedTags: [] };
      snapshotForUndo();

      function interpolateString(str, stack) {
        // Inline conditionals {{#if x}}...{{/if}} and {{#unless x}}...{{/unless}}
        var out = str.replace(/\{\{#(if|unless)\s+([^}]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, function (_, kind, expr, inner) {
          var v = lookupInStack(stack, expr.trim());
          var truthy = Array.isArray(v) ? v.length > 0 : Boolean(v);
          var keep = kind === 'if' ? truthy : !truthy;
          return keep ? interpolateString(inner, stack) : '';
        });
        // Variable tags {{path}}
        out = out.replace(/\{\{([^{}#\/][^}]*)\}\}/g, function (full, expr) {
          var key = expr.trim();
          var val = lookupInStack(stack, key);
          if (val === undefined || val === null) {
            if (stats.unresolvedTags.indexOf(key) === -1) stats.unresolvedTags.push(key);
            return opts.keepUnresolved ? full : '';
          }
          stats.replacements++;
          return String(val);
        });
        return out;
      }

      function renderParagraphInPlace(p, stack) {
        if (!p || p.type !== 'paragraph' || !Array.isArray(p.runs)) return;
        // Coalesce visible text when mustache spans multiple runs, preserving first run formatting
        var full = p.runs.filter(function (r) { return !r.delAuthor; }).map(function (r) { return r.text || ''; }).join('');
        if (full.indexOf('{{') === -1) return;
        // Fast path: if every run containing {{ also closes }}, mutate per run to preserve mixed formatting
        var balancedPerRun = p.runs.every(function (r) {
          var t = r.text || '';
          var opens = (t.match(/\{\{/g) || []).length;
          var closes = (t.match(/\}\}/g) || []).length;
          return opens === closes;
        });
        if (balancedPerRun) {
          p.runs.forEach(function (r) {
            if (!r.delAuthor && r.text && r.text.indexOf('{{') !== -1) {
              r.text = interpolateString(r.text, stack);
            }
          });
        } else {
          var nextText = interpolateString(full, stack);
          var firstFmt = Object.assign({}, p.runs[0] || {});
          delete firstFmt.text; delete firstFmt.delAuthor; delete firstFmt.insAuthor;
          p.runs = [Object.assign({}, firstFmt, { text: nextText })];
        }
      }

      function cloneBlockFresh(blk) {
        var copy = JSON.parse(JSON.stringify(blk));
        function reid(node) {
          if (!node || typeof node !== 'object') return;
          if (node.id && (node.type === 'paragraph' || node.type === 'table')) {
            node.id = 'dk' + Math.random().toString(36).slice(2, 9);
          }
          if (Array.isArray(node.rows)) {
            node.rows.forEach(function (row) {
              row.forEach(function (cell) { (cell.blocks || []).forEach(reid); });
            });
          }
        }
        reid(copy);
        return copy;
      }

      function rowText(row) {
        return row.map(function (c) {
          return (c.blocks || []).map(function (b) { return b.type === 'paragraph' ? visibleTextOfParagraph(b) : ''; }).join(' ');
        }).join(' ');
      }

      function stripMarkersInRow(row, startRe, endRe) {
        row.forEach(function (cell) {
          (cell.blocks || []).forEach(function (b) {
            if (b.type === 'paragraph') {
              var txt = (b.runs || []).map(function (r) { return r.text || ''; }).join('');
              var cleaned = txt.replace(startRe, '').replace(endRe, '');
              if (cleaned !== txt && b.runs && b.runs.length) {
                var fmt = Object.assign({}, b.runs[0]);
                b.runs = [Object.assign({}, fmt, { text: cleaned })];
              }
            }
          });
        });
      }

      function renderTable(tbl, stack) {
        var outRows = [];
        for (var ri = 0; ri < (tbl.rows || []).length; ri++) {
          var row = tbl.rows[ri];
          var txt = rowText(row);
          var eachM = /\{\{#each\s+([^}]+)\}\}/.exec(txt);
          if (eachM) {
            var arr = lookupInStack(stack, eachM[1].trim());
            var list = Array.isArray(arr) ? arr : [];
            stats.expandedLoops++;
            list.forEach(function (item, idx) {
              var clonedRow = JSON.parse(JSON.stringify(row));
              clonedRow.forEach(function (c) {
                (c.blocks || []).forEach(function (b) {
                  if (b.id) b.id = 'dk' + Math.random().toString(36).slice(2, 9);
                });
              });
              stripMarkersInRow(clonedRow, /\{\{#each\s+[^}]+\}\}/g, /\{\{\/each\}\}/g);
              var itemScope = (item && typeof item === 'object' && !Array.isArray(item))
                ? Object.assign({ '@index': idx, '@number': idx + 1 }, item)
                : { 'this': item, '.': item, '@index': idx, '@number': idx + 1 };
              var nextStack = stack.concat([itemScope]);
              clonedRow.forEach(function (cell) {
                (cell.blocks || []).forEach(function (b) { renderBlock(b, nextStack); });
              });
              outRows.push(clonedRow);
            });
            continue;
          }
          row.forEach(function (cell) {
            (cell.blocks || []).forEach(function (b) { renderBlock(b, stack); });
          });
          outRows.push(row);
        }
        tbl.rows = outRows;
      }

      function renderBlock(b, stack) {
        if (b.type === 'paragraph') renderParagraphInPlace(b, stack);
        else if (b.type === 'table') renderTable(b, stack);
      }

      function processBlockList(blocks, stack) {
        var out = [];
        var i = 0;
        while (i < blocks.length) {
          var b = blocks[i];
          if (b.type === 'paragraph') {
            var t = visibleTextOfParagraph(b).trim();
            var eachM = /^\{\{#each\s+([^}]+)\}\}$/.exec(t);
            if (eachM) {
              var endIdx = -1;
              for (var j = i + 1; j < blocks.length; j++) {
                if (blocks[j].type === 'paragraph' && visibleTextOfParagraph(blocks[j]).trim() === '{{/each}}') {
                  endIdx = j; break;
                }
              }
              if (endIdx !== -1) {
                var bodySlice = blocks.slice(i + 1, endIdx);
                var arr = lookupInStack(stack, eachM[1].trim());
                var list = Array.isArray(arr) ? arr : [];
                stats.expandedLoops++;
                list.forEach(function (item, idx) {
                  var itemScope = (item && typeof item === 'object' && !Array.isArray(item))
                    ? Object.assign({ '@index': idx, '@number': idx + 1 }, item)
                    : { 'this': item, '.': item, '@index': idx, '@number': idx + 1 };
                  var cloned = bodySlice.map(cloneBlockFresh);
                  var expanded = processBlockList(cloned, stack.concat([itemScope]));
                  expanded.forEach(function (nb) { out.push(nb); });
                });
                i = endIdx + 1;
                continue;
              }
            }
            var condM = /^\{\{#(if|unless)\s+([^}]+)\}\}$/.exec(t);
            if (condM) {
              var closeTag = '{{/' + condM[1] + '}}';
              var cEnd = -1;
              for (var k = i + 1; k < blocks.length; k++) {
                if (blocks[k].type === 'paragraph' && visibleTextOfParagraph(blocks[k]).trim() === closeTag) {
                  cEnd = k; break;
                }
              }
              if (cEnd !== -1) {
                var val = lookupInStack(stack, condM[2].trim());
                var truthy = Array.isArray(val) ? val.length > 0 : Boolean(val);
                var keep = condM[1] === 'if' ? truthy : !truthy;
                if (keep) {
                  var inner = processBlockList(blocks.slice(i + 1, cEnd), stack);
                  inner.forEach(function (nb) { out.push(nb); });
                }
                i = cEnd + 1;
                continue;
              }
            }
          }
          renderBlock(b, stack);
          out.push(b);
          i++;
        }
        return out;
      }

      var baseStack = [rootData];
      state.doc.blocks = processBlockList(state.doc.blocks || [], baseStack);
      ['headers', 'footers'].forEach(function (part) {
        if (!state.doc[part]) return;
        Object.keys(state.doc[part]).forEach(function (k) {
          var entry = state.doc[part][k];
          if (entry && Array.isArray(entry.blocks)) {
            entry.blocks = processBlockList(entry.blocks, baseStack);
          }
        });
      });

      return bumpRevision('renderTemplate', 'rendered template (' + stats.replacements + ' replacements, ' + stats.expandedLoops + ' loop(s))', stats);
    }

    // --- Tamper-Evident Cryptographic Audit Seal (SHA-256 + Ed25519) --------
    function canonicalDigest() {
      var payload = {
        text: ns.ops.docText(state.doc),
        tables: tablesApi.list().map(function (t) { return { rows: t.rows, cols: t.cols, preview: t.preview }; }),
        fields: listFields().map(function (f) { return { tag: f.tag, value: f.value, lock: f.lock, fieldType: f.fieldType }; }),
        signatures: state.doc.signatures || null,
        trackedChanges: listTrackedChanges().map(function (c) { return { kind: c.kind, author: c.author, text: c.text }; }),
        watermark: state.doc.watermark || null,
      };
      return sha256Hex(JSON.stringify(payload));
    }

    function getNodeCrypto() {
      try {
        if (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function') {
          return process.getBuiltinModule('node:crypto');
        }
        if (typeof require === 'function') return require('node:crypto');
      } catch (e) { /* browser environment */ }
      return null;
    }

    var sealApi = {
      canonicalDigest: canonicalDigest,
      get: function () { return state.doc.auditSeal || null; },
      sign: function (opts) {
        requireWritable('seal.sign');
        opts = opts || {};
        snapshotForUndo();
        var digest = canonicalDigest();
        var sealedAt = new Date().toISOString();
        var signer = opts.signer || state.author || 'DockAnything';
        var seal = {
          version: 1,
          algorithm: 'SHA-256',
          digest: digest,
          signer: signer,
          note: opts.note || null,
          sealedAt: sealedAt,
          signedAt: sealedAt,
          publicKeyPem: null,
          signature: null,
          signatureBase64: null,
        };
        var generatedPrivPem = null;
        // Upgrade to real Ed25519 asymmetric cryptographic signature when running in Node.js / SEA
        try {
          var crypto = getNodeCrypto();
          if (crypto && typeof crypto.sign === 'function') {
            var privKey = opts.privateKeyPem;
            var pubKey = opts.publicKeyPem;
            if (!privKey) {
              var pair = crypto.generateKeyPairSync('ed25519');
              privKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
              pubKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
              generatedPrivPem = privKey;
            }
            var sigBuf = crypto.sign(null, Buffer.from(digest + '|' + signer + '|' + sealedAt, 'utf8'), privKey);
            var sigB64 = sigBuf.toString('base64');
            seal.algorithm = 'Ed25519+SHA-256';
            seal.publicKeyPem = pubKey || null;
            seal.signature = sigB64;
            seal.signatureBase64 = sigB64;
          }
        } catch (e) { /* keep pure-JS SHA-256 seal in browser */ }
        state.doc.auditSeal = seal;
        var extra = { seal: seal };
        if (generatedPrivPem) extra.privateKeyPem = generatedPrivPem;
        return bumpRevision('seal.sign', 'sealed document with ' + seal.algorithm + ' by ' + signer, extra);
      },
      verify: function (opts) {
        opts = opts || {};
        var seal = state.doc.auditSeal;
        if (!seal || !seal.digest) {
          var msg0 = 'document has no cryptographic seal';
          return { sealed: false, valid: false, intact: false, reason: msg0, summary: msg0 };
        }
        var currentDigest = canonicalDigest();
        var intact = currentDigest === seal.digest;
        var signatureValid = null;
        var sigB64 = seal.signatureBase64 || seal.signature;
        var pubPem = opts.publicKeyPem || seal.publicKeyPem;
        if (sigB64 && pubPem) {
          try {
            var crypto = getNodeCrypto();
            if (crypto && typeof crypto.verify === 'function') {
              signatureValid = crypto.verify(
                null,
                Buffer.from(seal.digest + '|' + seal.signer + '|' + (seal.sealedAt || seal.signedAt), 'utf8'),
                pubPem,
                Buffer.from(sigB64, 'base64')
              );
            }
          } catch (e) { signatureValid = false; }
        }
        var valid = intact && (signatureValid === null || signatureValid === true);
        var msg = valid
          ? 'document is intact and authentic (' + (seal.algorithm || 'SHA-256') + ', signed by ' + seal.signer + ')'
          : (!intact ? 'TAMPER DETECTED: document content changed after sealing' : 'INVALID SIGNATURE');
        return {
          sealed: true,
          valid: valid,
          intact: intact,
          signatureValid: signatureValid,
          algorithm: seal.algorithm,
          signer: seal.signer,
          note: seal.note || null,
          sealedAt: seal.sealedAt || seal.signedAt,
          signedAt: seal.signedAt || seal.sealedAt,
          expectedDigest: seal.digest,
          actualDigest: currentDigest,
          reason: msg,
          summary: msg,
        };
      },
    };

    var api = {
      get model() { return state.doc; },
      get revision() { return state.revision; },
      get mode() { return state.mode; },
      get author() { return state.author; },

      setMode: function (mode) {
        if (['editing', 'suggesting', 'viewing'].indexOf(mode) === -1) {
          throw err('INVALID_ARGUMENT', 'mode must be editing, suggesting, or viewing');
        }
        state.mode = mode;
        emit('mode', { mode: mode });
        return { ok: true, mode: mode };
      },
      setAuthor: function (author) {
        state.author = String(author || 'DockAnything');
        return { ok: true, author: state.author };
      },
      on: function (fn) {
        state.listeners.push(fn);
        return function () { state.listeners = state.listeners.filter(function (x) { return x !== fn; }); };
      },

      query: { match: queryMatch },
      replace: replaceOp,
      insert: insertOp,
      delete: deleteOp,
      format: formatOp,
      plan: planOps,
      applyPlan: applyPlanOps,

      trackChanges: {
        list: listTrackedChanges,
        get: function (id) { return listTrackedChanges().find(function (c) { return c.id === id; }) || null; },
        decide: decideTrackedChange,
        acceptAll: function () {
          requireWritable('trackChanges.acceptAll');
          var count = listTrackedChanges().length;
          snapshotForUndo();
          ns.ops.acceptChanges(state.doc);
          return bumpRevision('trackChanges.acceptAll', 'accepted ' + count + ' tracked change(s)', { count: count });
        },
        rejectAll: function () {
          requireWritable('trackChanges.rejectAll');
          var count = listTrackedChanges().length;
          snapshotForUndo();
          ns.ops.rejectChanges(state.doc);
          return bumpRevision('trackChanges.rejectAll', 'rejected ' + count + ' tracked change(s)', { count: count });
        },
      },

      comments: {
        list: listComments,
        add: addCommentOp,
        reply: replyCommentOp,
        resolve: resolveCommentOp,
        delete: deleteCommentOp,
      },

      fields: {
        list: listFields,
        get: function (tag) {
          var matches = listFields().filter(function (f) { return f.tag === tag || f.alias === tag; });
          if (!matches.length) return null;
          return { tag: matches[0].tag, alias: matches[0].alias, lock: matches[0].lock, fieldType: matches[0].fieldType, checked: matches[0].checked, options: matches[0].options, dateFormat: matches[0].dateFormat, signature: matches[0].signature || null, value: matches[0].value, occurrences: matches };
        },
        set: setField,
        create: createField,
        lock: lockField,
      },

      tables: tablesApi,
      bookmarks: bookmarksApi,
      watermark: watermarkApi,
      compareWith: compareWith,
      renderTemplate: renderTemplateOp,
      seal: sealApi,
      history: historyApi,

      stats: function () {
        var wc = ns.ops.wordCount(state.doc);
        return {
          revision: state.revision,
          mode: state.mode,
          words: wc.words,
          chars: wc.chars,
          blocks: (state.doc.blocks || []).length,
          tables: tablesApi.list().length,
          fields: listFields().length,
          comments: (state.doc.comments || []).length,
          trackedChanges: listTrackedChanges().length,
          bookmarks: bookmarksApi.list().length,
          hasWatermark: Boolean(state.doc.watermark && state.doc.watermark.text),
        };
      },

      export: {
        toDocx: function () { return ns.docx.serializeDocx(state.doc); },
        toPdf: function (pdfOpts) {
          if (!ns.pdf || !ns.pdf.generatePdf) throw err('UNAVAILABLE', 'pdf-writer.js not loaded');
          return ns.pdf.generatePdf(state.doc, pdfOpts);
        },
        toHtml: function () { return docToHtml(state.doc); },
        toMarkdown: function () { return docToMarkdown(state.doc); },
        toText: function () { return ns.ops.docText(state.doc); },
        toJson: function () {
          return {
            revision: state.revision,
            mode: state.mode,
            page: state.doc.page,
            stats: api.stats(),
            blocks: (state.doc.blocks || []).map(function (b) {
              return { id: b.id, type: b.type, style: b.style || null, text: blockPreview(b) };
            }),
            fields: listFields(),
            trackedChanges: listTrackedChanges(),
            comments: listComments(),
            bookmarks: bookmarksApi.list(),
            watermark: watermarkApi.get(),
          };
        },
      },

      capabilities: function () {
        return {
          engine: 'dock-anything',
          apiVersion: API_VERSION,
          zeroDependencies: true,
          containerFree: true,
          license: 'MIT',
          modes: ['editing', 'suggesting', 'viewing'],
          operations: [
            'query.match', 'replace', 'insert', 'delete', 'format',
            'plan', 'applyPlan',
            'trackChanges.list', 'trackChanges.get', 'trackChanges.decide', 'trackChanges.acceptAll', 'trackChanges.rejectAll',
            'comments.list', 'comments.add', 'comments.reply', 'comments.resolve', 'comments.delete',
            'fields.list', 'fields.get', 'fields.set', 'fields.create', 'fields.lock',
            'tables.list', 'tables.getCell', 'tables.setCell', 'tables.addRow', 'tables.deleteRow',
            'tables.addColumn', 'tables.deleteColumn', 'tables.applyStyle',
            'bookmarks.list', 'bookmarks.add', 'bookmarks.remove',
            'watermark.get', 'watermark.set', 'watermark.remove',
            'compareWith', 'history.beginGroup', 'history.endGroup', 'history.undo', 'history.redo',
          ],
          tableStyles: Object.keys(TABLE_STYLES),
          exports: ['docx', 'pdf', 'html', 'markdown', 'text', 'json'],
        };
      },
    };

    return api;
  }

  ns.api = {
    VERSION: API_VERSION,
    TABLE_STYLES: Object.keys(TABLE_STYLES),
    open: function (bytesOrDoc, opts) {
      if (bytesOrDoc && Array.isArray(bytesOrDoc.blocks)) {
        return Promise.resolve(createSession(bytesOrDoc, opts));
      }
      var u8 = bytesOrDoc instanceof Uint8Array ? bytesOrDoc : new Uint8Array(bytesOrDoc);
      return ns.docx.parseDocx(u8).then(function (doc) { return createSession(doc, opts); });
    },
    create: function (opts) {
      var doc = ns.docx.createBlankDoc(opts || {});
      return createSession(doc, opts);
    },
    wrap: createSession,
    docToHtml: docToHtml,
    docToMarkdown: docToMarkdown,
  };
})(globalThis.DockAnything = globalThis.DockAnything || {});


/* --- editor/dock-anything.js --- */
/*
 * DockAnything — Word-style editor widget.
 *
 * Own DOCX engine, own renderer, Word 365 ribbon layout:
 *   title bar → tabs (File/Home/Insert/Layout/Review/Help) → ribbon groups
 *   (Clipboard · Font · Paragraph · Styles · Editing) → paginated pages → status bar.
 *
 * Usage:
 *   <div id="editor" data-dock-anything data-src="/doc" data-save-url="/save"></div>
 *   engine/zip.js, xml.js, docx.js, ops.js must load first.
 *
 * Events: dock:ready dock:save dock:download dock:open dock:change dock:error
 * State attributes: data-dock-state, data-dock-save, data-dock-dirty
 */
(function () {
  'use strict';

  var DK = globalThis.DockAnything;
  if (!DK) throw new Error('DockAnything engine not loaded (engine/*.js first)');

  var TWIP_PX = 96 / 72 / 20; // twips → CSS px at 96dpi
  var ZOOM_MIN = 0.25, ZOOM_MAX = 2; // zoom range, shared by slider, setZoom and fitZoom

  var I18N = {
    en: {
      save: 'Save', saved: 'Saved', saving: 'Saving…', failed: 'Failed', open: 'Open',
      download: 'Download', file: 'File', home: 'Home', insert: 'Insert', layout: 'Layout',
      review: 'Review', help: 'Help', clipboard: 'Clipboard', paste: 'Paste', cut: 'Cut',
      copy: 'Copy', formatPainter: 'Format Painter', font: 'Font', paragraph: 'Paragraph',
      styles: 'Styles', editing: 'Editing', bold: 'Bold', italic: 'Italic',
      underline: 'Underline', strike: 'Strikethrough', subscript: 'Subscript',
      superscript: 'Superscript', fontColor: 'Font Color', highlight: 'Text Highlight Color',
      clearFormat: 'Clear All Formatting', bullets: 'Bullets', numbering: 'Numbering',
      decreaseIndent: 'Decrease Indent', increaseIndent: 'Increase Indent',
      alignLeft: 'Align Left', alignCenter: 'Center', alignRight: 'Align Right',
      justify: 'Justify', lineSpacing: 'Line and Paragraph Spacing', shading: 'Shading',
      find: 'Find', replace: 'Replace', selectAll: 'Select All', table: 'Table',
      pageBreak: 'Page Break', date: 'Date & Time', symbol: 'Symbol', margins: 'Margins',
      orientation: 'Orientation', size: 'Size', trackChanges: 'Track Changes',
      acceptAll: 'Accept All Changes', rejectAll: 'Reject All Changes',
      wordCount: 'Word Count', undo: 'Undo', redo: 'Redo', page: 'Page', of: 'of',
      words: 'Words', normal: 'Normal', noSpacing: 'No Spacing', heading1: 'Heading 1',
      heading2: 'Heading 2', heading3: 'Heading 3', title: 'Title', subtitle: 'Subtitle',
      findWhat: 'Find what', replaceWith: 'Replace with', findNext: 'Find Next',
      findPrev: 'Find Previous', replaced: 'Replaced', matches: 'matches',
      replaceOne: 'Replace', replaceAll: 'Replace All', close: 'Close', portrait: 'Portrait',
      landscape: 'Landscape', letter: 'Letter', a4: 'A4', narrow: 'Narrow', wide: 'Wide',
      loading: 'Loading…', engineError: 'Failed to load document', shortcuts: 'Keyboard shortcuts',
      about: 'About DockAnything', insertTable: 'Insert table', ok: 'OK',
      importing: 'Importing…', imported: 'Imported', importFailed: 'Import failed',
      helpBody: 'DockAnything renders and edits DOCX with its own engine — no Office, no wrapper. ' +
        'Shortcuts: Ctrl+B/I/U format, Ctrl+Z/Y undo/redo, Ctrl+F find, Ctrl+H replace, Ctrl+S save.',
      wordsCounted: 'Word count', pagesCounted: 'Pages', characters: 'Characters',
      language: 'English (US)', search: 'Search', comments: 'Comments', outline: 'Outline', editingMode: 'Editing',
      share: 'Share', growFont: 'Grow Font', shrinkFont: 'Shrink Font', pagesGroup: 'Pages',
      changes: 'Changes', pageSetup: 'Page Setup', notFound: 'Not found', selectTarget: 'Select target text',
      trackOn: 'Tracking: ON', fitToWidth: 'Fit to width',
      aiChat: 'AI Chat', chatPlaceholder: 'Ask about this document…',
      send: 'Send', chatEmpty: 'Ask for a summary, word count, or an edit — e.g. replace "old" with "new".',
      chatThinking: 'Thinking…', chatVerify: 'verify', pictures: 'Pictures',
      settings: 'Settings', aiSection: 'AI provider', provider: 'Provider',
      formMerge: 'Form & Merge', insertField: 'Form Field', mailMerge: 'Mail Merge', columns: 'Columns', col1: '1 Column', col2: '2 Columns', col3: '3 Columns', auditSeal: 'Audit & Seal', signSeal: 'Sign & Seal', verifySeal: 'Verify Seal', exportHtml: 'Export HTML', exportMd: 'Export Markdown', quickConnect: 'Quick Connect (1-click)',
      baseUrl: 'Base URL', model: 'Model', apiKey: 'API key',
      apiKeyKeep: 'Leave blank to keep the saved key',
      testConnection: 'Test connection', testing: 'Testing…',
      settingsSaved: 'Settings saved.', settingsSaveFailed: 'Could not save settings',
      settingsLoadFailed: 'Could not load settings',
      brainActive: 'Active brain', keyStored: 'Key saved', keyNeeded: 'Needs a key',
      noKeyNeeded: 'No key needed', connecting: 'Connecting…',
      connected: 'Connected', connectFailed: 'Could not connect',
      serverUnreachable: 'Server unreachable',
      keyNeededToConnect: 'Paste the API key below — Dock connects automatically once you stop typing, or press Enter.',
      switchSavedButEnv: 'Saved, but the active brain stays',
      envOverrideNote: 'Some fields are overridden by environment variables (DOCK_AI_*); the saved value is ignored for those.',
      testOk: 'Connection OK', models: 'models',
      new: 'New', newFromTemplate: 'New from Template', untitled: 'Untitled document',
      discard: 'Discard', cancel: 'Cancel', unsavedTitle: 'Unsaved changes',
      unsavedChanges: 'This document has unsaved changes. Save them before starting a new document?',
      templatesFailed: 'Could not load templates', templateFailed: 'Could not load the template',
      reviewingMode: 'Reviewing', suggestingMode: 'Suggesting', viewingMode: 'Viewing', fields: 'Fields', reviewPanel: 'Review', watermark: 'Watermark', theme: 'Theme', noComments: 'No comments yet', addComment: 'Add a comment…', spellcheck: 'Spellcheck', translate: 'Translate', history: 'History', drafts: 'Drafts', create: 'Create', print: 'Print', compare: 'Compare DOCX', reply: 'Reply', resolve: 'Resolve', reopen: 'Reopen', sign: 'Sign', slashHint: 'Type / for commands',
      add: 'Add', footnote: 'Footnote', footnoteText: 'Footnote text', insertLink: 'Link',
      linkUrl: 'Link URL', tableOfContents: 'Table of Contents',
      noHeadings: 'This document has no headings yet.', linkCopied: 'Link copied',
      references: 'References',
      shortcutsBody: 'Ctrl+B bold, Ctrl+I italic, Ctrl+U underline, Ctrl+Z undo, Ctrl+Y redo, ' +
        'Ctrl+F find, Ctrl+H replace, Ctrl+A select all, Ctrl+S save. ' +
        'Use the ribbon tabs for styles, tables, images, and review tools.',
    },
    id: {
      save: 'Simpan', saved: 'Tersimpan', saving: 'Menyimpan…', failed: 'Gagal', open: 'Buka',
      download: 'Unduh', file: 'File', home: 'Beranda', insert: 'Sisipkan', layout: 'Tata Letak',
      review: 'Tinjau', help: 'Bantuan', clipboard: 'Papan Klip', paste: 'Tempel', cut: 'Potong',
      copy: 'Salin', formatPainter: 'Kuas Format', font: 'Font', paragraph: 'Paragraf',
      styles: 'Gaya', editing: 'Pengeditan', bold: 'Tebal', italic: 'Miring',
      underline: 'Garis bawah', strike: 'Coret', subscript: 'Subskrip',
      superscript: 'Superskrip', fontColor: 'Warna Font', highlight: 'Warna Sorot',
      clearFormat: 'Hapus Semua Format', bullets: 'Poin', numbering: 'Penomoran',
      decreaseIndent: 'Kurangi Inden', increaseIndent: 'Tambah Inden',
      alignLeft: 'Rata Kiri', alignCenter: 'Tengah', alignRight: 'Rata Kanan',
      justify: 'Rata Kanan-Kiri', lineSpacing: 'Spasi Baris', shading: 'Warna Latar',
      find: 'Cari', replace: 'Ganti', selectAll: 'Pilih Semua', table: 'Tabel',
      pageBreak: 'Hentian Halaman', date: 'Tanggal & Waktu', symbol: 'Simbol', margins: 'Margin',
      orientation: 'Orientasi', size: 'Ukuran', trackChanges: 'Lacak Perubahan',
      acceptAll: 'Terima Semua Perubahan', rejectAll: 'Tolak Semua Perubahan',
      wordCount: 'Jumlah Kata', undo: 'Urungkan', redo: 'Ulangi', page: 'Halaman', of: 'dari',
      words: 'Kata', normal: 'Normal', noSpacing: 'Tanpa Spasi', heading1: 'Judul 1',
      heading2: 'Judul 2', heading3: 'Judul 3', title: 'Judul Utama', subtitle: 'Subjudul',
      findWhat: 'Cari', replaceWith: 'Ganti dengan', findNext: 'Cari Berikutnya',
      findPrev: 'Cari Sebelumnya', replaced: 'Diganti', matches: 'kecocokan',
      replaceOne: 'Ganti', replaceAll: 'Ganti Semua', close: 'Tutup', portrait: 'Potret',
      landscape: 'Lanskap', letter: 'Letter', a4: 'A4', narrow: 'Sempit', wide: 'Lebar',
      loading: 'Memuat…', engineError: 'Gagal memuat dokumen', shortcuts: 'Pintasan papan tombol',
      about: 'Tentang DockAnything', insertTable: 'Sisipkan tabel', ok: 'OK',
      importing: 'Mengimpor…', imported: 'Diimpor', importFailed: 'Impor gagal',
      helpBody: 'DockAnything menampilkan dan menyunting DOCX dengan engine sendiri — tanpa Office, ' +
        'tanpa wrapper. Pintasan: Ctrl+B/I/U format, Ctrl+Z/Y urungkan/ulangi, Ctrl+F cari, ' +
        'Ctrl+H ganti, Ctrl+S simpan.', wordsCounted: 'Jumlah kata', pagesCounted: 'Halaman',
      characters: 'Karakter', language: 'Indonesia', search: 'Cari', comments: 'Komentar', outline: 'Navigasi',
      editingMode: 'Menyunting', share: 'Bagikan', growFont: 'Perbesar Font',
      shrinkFont: 'Perkecil Font', pagesGroup: 'Halaman', changes: 'Perubahan',
      pageSetup: 'Penyiapan Halaman', notFound: 'Tidak ditemukan', selectTarget: 'Pilih teks tujuan',
      trackOn: 'Lacak: AKTIF', fitToWidth: 'Sesuaikan lebar',
      aiChat: 'Chat AI', chatPlaceholder: 'Tanya tentang dokumen ini…',
      send: 'Kirim', chatEmpty: 'Minta ringkasan, jumlah kata, atau edit — mis. ganti "lama" dengan "baru".',
      chatThinking: 'Berpikir…', chatVerify: 'verify', pictures: 'Gambar',
      settings: 'Pengaturan', aiSection: 'Penyedia AI', provider: 'Penyedia',
      formMerge: 'Formulir & Merge', insertField: 'Kolom Form', mailMerge: 'Mail Merge', columns: 'Kolom', col1: '1 Kolom', col2: '2 Kolom', col3: '3 Kolom', auditSeal: 'Audit & Segel', signSeal: 'Segel Dokumen', verifySeal: 'Verifikasi Segel', exportHtml: 'Ekspor HTML', exportMd: 'Ekspor Markdown', quickConnect: 'Koneksi Cepat (1-klik)',
      baseUrl: 'Base URL', model: 'Model', apiKey: 'Kunci API',
      apiKeyKeep: 'Kosongkan untuk mempertahankan kunci tersimpan',
      testConnection: 'Tes koneksi', testing: 'Menguji…',
      settingsSaved: 'Pengaturan tersimpan.', settingsSaveFailed: 'Pengaturan gagal disimpan',
      settingsLoadFailed: 'Pengaturan gagal dimuat',
      brainActive: 'Otak aktif', keyStored: 'Kunci tersimpan', keyNeeded: 'Butuh kunci',
      noKeyNeeded: 'Tidak butuh kunci', connecting: 'Menghubungkan…',
      connected: 'Terhubung', connectFailed: 'Tidak bisa terhubung',
      serverUnreachable: 'Server tidak terjangkau',
      keyNeededToConnect: 'Tempel kunci API di bawah — Dock terhubung otomatis begitu selesai mengetik, atau tekan Enter.',
      switchSavedButEnv: 'Tersimpan, tapi otak aktif tetap',
      envOverrideNote: 'Sebagian kolom ditimpa environment variable (DOCK_AI_*); nilai tersimpan diabaikan untuk kolom itu.',
      testOk: 'Koneksi OK', models: 'model',
      new: 'Baru', newFromTemplate: 'Baru dari Template', untitled: 'Dokumen tanpa judul',
      discard: 'Buang', cancel: 'Batal', unsavedTitle: 'Perubahan belum disimpan',
      unsavedChanges: 'Dokumen ini ada perubahan yang belum disimpan. Simpan dulu sebelum membuat dokumen baru?',
      templatesFailed: 'Template gagal dimuat', templateFailed: 'Template gagal dimuat',
      reviewingMode: 'Meninjau', suggestingMode: 'Menyarankan', viewingMode: 'Melihat', fields: 'Kolom Template', reviewPanel: 'Tinjauan', watermark: 'Watermark', theme: 'Tema', noComments: 'Belum ada komentar', addComment: 'Tambah komentar…', spellcheck: 'Ejaan', translate: 'Terjemah', history: 'Riwayat', drafts: 'Draf', create: 'Buat', print: 'Cetak', compare: 'Bandingkan DOCX', reply: 'Balas', resolve: 'Selesai', reopen: 'Buka lagi', sign: 'Tanda Tangan', slashHint: 'Ketik / untuk perintah',
      add: 'Tambah', footnote: 'Catatan kaki', footnoteText: 'Isi catatan kaki', insertLink: 'Tautan',
      linkUrl: 'URL tautan', tableOfContents: 'Daftar Isi',
      noHeadings: 'Dokumen ini belum memiliki heading.', linkCopied: 'Tautan disalin',
      references: 'Referensi',
      shortcutsBody: 'Ctrl+B tebal, Ctrl+I miring, Ctrl+U garis bawah, Ctrl+Z urungkan, Ctrl+Y ulangi, ' +
        'Ctrl+F cari, Ctrl+H ganti, Ctrl+A pilih semua, Ctrl+S simpan. ' +
        'Gunakan tab ribbon untuk gaya, tabel, gambar, dan alat tinjau.',
    },
  };

  var FONTS = ['Aptos', 'Calibri', 'Cambria', 'Candara', 'Comic Sans MS', 'Consolas',
    'Constantia', 'Corbel', 'Courier New', 'Georgia', 'Segoe UI', 'Tahoma',
    'Times New Roman', 'Trebuchet MS', 'Verdana'];

  var SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

  var COLORS = [
    ['#000000', 'Hitam'], ['#1f3864', 'Biru tua'], ['#2f5496', 'Biru'], ['#c00000', 'Merah'],
    ['#ed7d31', 'Oranye'], ['#ffc000', 'Kuning'], ['#70ad47', 'Hijau'], ['#00b0a8', 'Teal'],
    ['#7030a0', 'Ungu'], ['#d9338f', 'Merah muda'], ['#7f7f7f', 'Abu-abu'], ['#ffffff', 'Putih'],
  ];

  var HIGHLIGHTS = [
    ['yellow', 'Kuning'], ['green', 'Hijau'], ['cyan', 'Sian'], ['magenta', 'Magenta'],
    ['red', 'Merah'], ['blue', 'Biru'], ['#d9d9d9', 'Abu-abu'], ['none', 'Tanpa warna'],
  ];

  var STYLE_PRESETS = [
    { id: 'Normal', label: 'normal' },
    { id: 'NoSpacing', label: 'noSpacing' },
    { id: 'Heading1', label: 'heading1', cls: 'h1' },
    { id: 'Heading2', label: 'heading2', cls: 'h2' },
    { id: 'Heading3', label: 'heading3', cls: 'h2' },
    { id: 'Title', label: 'title', cls: 'title' },
    { id: 'Subtitle', label: 'subtitle' },
  ];

  // --- icons (16px, stroke = currentColor) ----------------------------------

  function svg(paths) {
    return '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>';
  }

  var IC = {
    paste: svg('<rect x="3.5" y="2.5" width="9" height="11" rx="1"/><path d="M6 2.5V2a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v.5"/><path d="M6 6h4M6 9h4"/>'),
    cut: svg('<circle cx="4" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><path d="M5.2 10.6 12 2M10.8 10.6 4 2"/>'),
    copy: svg('<rect x="2.5" y="2.5" width="8" height="9" rx="1"/><rect x="5.5" y="5.5" width="8" height="9" rx="1"/>'),
    painter: svg('<path d="M3 13c0-2 1-3 2.5-3H9l1-2H6L4 5h7l2 2v2l-1 1H8l-1 2v1"/>'),
    bullets: svg('<circle cx="2.5" cy="4" r="1"/><circle cx="2.5" cy="8" r="1"/><circle cx="2.5" cy="12" r="1"/><path d="M5.5 4h8M5.5 8h8M5.5 12h8"/>'),
    numbering: '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><text x="0.5" y="5.6" font-size="5" fill="currentColor" stroke="none">1</text><text x="0.5" y="10.4" font-size="5" fill="currentColor" stroke="none">2</text><text x="0.5" y="15" font-size="5" fill="currentColor" stroke="none">3</text><path d="M5.5 4h8M5.5 8h8M5.5 12h8"/></svg>',
    indentInc: svg('<path d="M2 4h12M2 8h5M2 12h12M9 6l3 2-3 2"/>'),
    indentDec: svg('<path d="M2 4h12M2 8h5M2 12h12M12 6l-3 2 3 2"/>'),
    alignL: svg('<path d="M2 3h12M2 6.5h8M2 10h12M2 13.5h8"/>'),
    alignC: svg('<path d="M2 3h12M4 6.5h8M2 10h12M4 13.5h8"/>'),
    alignR: svg('<path d="M2 3h12M6 6.5h8M2 10h12M6 13.5h8"/>'),
    alignJ: svg('<path d="M2 3h12M2 6.5h12M2 10h12M2 13.5h12"/>'),
    lineSpacing: svg('<path d="M2 3.5h5M2 8h5M2 12.5h5M11 2v12M9 4l2-2 2 2M9 12l2 2 2-2"/>'),
    shading: svg('<rect x="2.5" y="2.5" width="11" height="8" rx="1"/><path d="M2 13h12"/>'),
    table: svg('<rect x="2" y="3" width="12" height="10" rx="1"/><path d="M2 6.5h12M2 10h12M6 3v10M10 3v10"/>'),
    pageBreak: svg('<path d="M2 3h12M2 5.5h12M9 13V8M7 10l2 2 2-2"/>'),
    date: svg('<rect x="2" y="3.5" width="12" height="10" rx="1"/><path d="M2 6.5h12M5 2v3M11 2v3"/>'),
    symbol: svg('<path d="M4 12V5l4-2 4 2v7M2 12h12"/>'),
    margins: svg('<rect x="2" y="2" width="12" height="12" rx="1"/><path d="M4.5 5.5v5M11.5 5.5v5"/>'),
    orientation: svg('<rect x="2.5" y="2.5" width="7" height="11" rx="1"/><path d="M11 8h3M12.5 6.5 14 8l-1.5 1.5"/>'),
    size: svg('<path d="M2 12V4h6M5 4v8M9 12V7h5v5"/>'),
    find: svg('<circle cx="7" cy="7" r="4"/><path d="M10 10l4 4"/>'),
    replace: svg('<path d="M3 5h7l-1.5-1.5M12 11H5l1.5 1.5"/><path d="M10 3v4M4 9v4"/>'),
    selectAll: svg('<rect x="2" y="2" width="12" height="12" rx="1" stroke-dasharray="2 2"/><path d="M5 8h6M8 5v6"/>'),
    undo: svg('<path d="M3 7h7a3 3 0 1 1 0 6H7M3 7l3-3M3 7l3 3"/>'),
    redo: svg('<path d="M13 7H6a3 3 0 1 0 0 6h3M13 7l-3-3M13 7l-3 3"/>'),
    save: svg('<path d="M3 2.5h8.5L13.5 4.5V13a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5Z"/><path d="M5 2.5v4h5v-4M5 13.5V9h6v4.5"/>'),
    download: svg('<path d="M8 2v8M5 7l3 3 3-3M3 13h10"/>'),
    open: svg('<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3H6l1.5 2H13a1 1 0 0 1 1 1v5.5A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5Z"/>'),
    newDoc: svg('<rect x="2.5" y="2" width="8" height="12" rx="1"/><path d="M11.5 12h4M13.5 10v4"/>'),
    template: svg('<rect x="3" y="2" width="10" height="12" rx="1"/><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3"/>'),
    footnote: svg('<rect x="3" y="2" width="10" height="12" rx="1"/><path d="M6 6h4M6 9h4M5 12h6"/>'),
    link: svg('<path d="M6.5 9.5a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-1 1M9.5 6.5a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l1-1"/>'),
    toc: svg('<path d="M3 4h2M3 8h2M3 12h2M7 4h6M7 8h6M7 12h6"/>'),
    track: svg('<path d="M3 8h10M8 3v10"/><circle cx="8" cy="8" r="5.5"/>'),
    chat: svg('<path d="M2.5 3h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H9l-3.5 3v-3H3.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M5 6.5h6M5 9h4"/>'),
    gear: svg('<circle cx="8" cy="8" r="2.4"/><path d="M8 1.8v1.9M8 12.3v1.9M1.8 8h1.9M12.3 8h1.9M3.6 3.6l1.3 1.3M11.1 11.1l1.3 1.3M12.4 3.6l-1.3 1.3M4.9 11.1l-1.3 1.3"/>'),
    accept: svg('<path d="M3 8.5 6 11.5 13 4.5"/>'),
    reject: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
    count: svg('<path d="M2.5 3h11M2.5 6.5h7M2.5 10h11M2.5 13.5h5"/>'),
    picture: svg('<rect x="2" y="3" width="12" height="10" rx="1"/><circle cx="5.5" cy="6.5" r="1.2"/><path d="M2 12.5 5.5 9l2.5 2.5 2-2L14 12.5"/>'),
  };

  // --- stylesheet -----------------------------------------------------------

  var cssInjected = false;
  function injectCss() {
    if (cssInjected) return;
    cssInjected = true;
    var css = `
.dock{--dk-blue:#185abd;--dk-ink:#1f2328;--dk-muted:#5f6368;--dk-line:#dadce0;
  --dk-wall:#f3f3f3;--dk-hover:#f1f3f4;--dk-active:#e8f0fe;--dk-touch:44px;
  display:flex;flex-direction:column;height:100%;min-height:420px;background:var(--dk-wall);
  color:var(--dk-ink);font:400 13px/1.45 "Segoe UI",system-ui,-apple-system,Arial,sans-serif;
  position:relative;border:1px solid var(--dk-line);border-radius:6px;overflow:hidden;user-select:none}
.dock-pagebody,.dock-pagebody *{user-select:text;-webkit-user-select:text}
::highlight(dock-drag){background:rgba(24,90,189,.24)}
.dock-empty{max-width:420px;margin:60px auto;padding:26px 24px;border:1px dashed var(--dk-rule,#d8d8d8);border-radius:12px;text-align:center;background:#fff}
.dock-empty-title{font:600 18px/1.3 var(--dk-ink-font,inherit);margin-bottom:6px}
.dock-empty-sub{font-size:13px;color:var(--dk-muted);margin-bottom:16px}
.dock-empty-actions{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}
.dock-draft-row{display:flex;align-items:center;gap:6px;padding:2px 6px}
.dock-draft-open{flex:1;display:flex;flex-direction:column;align-items:flex-start;gap:2px;border:0;background:transparent;text-align:left;padding:6px 8px;border-radius:6px;cursor:pointer;font:inherit;font-size:13px}
.dock-draft-open:hover{background:var(--dk-hover,#eef2f8)}
.dock-draft-meta{font-size:11px;color:var(--dk-muted)}
.dock-draft-del{border:0;background:transparent;color:#b3261e;font-size:12px;cursor:pointer;padding:4px 6px;border-radius:4px}
.dock-draft-del:hover{background:#fdecea}
.dock-features{margin-top:16px;padding-top:14px;border-top:1px solid var(--dk-line)}
.dock-features h4{margin:0 0 10px;font-size:12.5px;font-weight:600;color:var(--dk-ink)}
.dock-feature-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
@media (max-width:560px){.dock-feature-grid{grid-template-columns:1fr}}
.dock-feature-row{position:relative;display:flex !important;align-items:center;gap:10px;padding:9px 11px;margin:0 !important;border:1px solid var(--dk-line);border-radius:8px;background:var(--dk-surface,#fafbfd);color:var(--dk-ink);cursor:pointer;transition:border-color .14s ease,background .14s ease}
.dock-feature-row:hover{border-color:var(--dk-blue);background:var(--dk-hover)}
.dock-switch-input{position:absolute !important;opacity:0 !important;width:1px !important;height:1px !important;margin:0 !important;padding:0 !important;border:0 !important;pointer-events:none}
.dock-switch{position:relative;display:inline-block;width:34px;height:19px;border-radius:999px;background:#cbd5e1;transition:background .15s ease;flex:0 0 auto}
.dock-switch::after{content:"";position:absolute;top:2px;left:2px;width:15px;height:15px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.24);transition:left .15s ease}
.dock-switch-input:checked + .dock-switch{background:var(--dk-blue)}
.dock-switch-input:checked + .dock-switch::after{left:17px}
.dock-switch-input:focus-visible + .dock-switch{outline:2px solid var(--dk-blue);outline-offset:2px}
.dock-feature-text{display:flex;flex-direction:column;gap:1px}
.dock-feature-text b{font-size:12.5px;font-weight:600}
.dock-feature-desc{font-size:11.5px;color:var(--dk-muted)}
.dock-trans{position:absolute;top:0;right:0;bottom:0;width:min(780px,74%);background:#fff;border-left:1px solid var(--dk-rule,#e3e3e3);box-shadow:-12px 0 32px rgba(0,0,0,.10);display:none;flex-direction:column;z-index:40}
.dock-trans.on{display:flex}
.dock-trans-head{display:flex;gap:8px;align-items:center;padding:8px 12px;border-bottom:1px solid var(--dk-rule,#e3e3e3);flex-wrap:wrap}
.dock-trans-head select{height:28px;border:1px solid var(--dk-rule,#d8d8d8);border-radius:6px;background:#fff;font-size:12px;padding:0 6px}
.dock-trans-body{flex:1;display:grid;grid-template-columns:1fr 1fr;min-height:0}
.dock-trans-col{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--dk-rule,#eee)}
.dock-trans-col:last-child{border-right:0}
.dock-trans-label{padding:6px 12px;font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:var(--dk-muted);border-bottom:1px solid var(--dk-rule,#eee);background:#fafbfd}
.dock-trans-scroll{flex:1;overflow:auto;padding:14px 16px;scroll-behavior:auto}
.dock-trans-row{margin:0 0 10px;line-height:1.55;font-size:14px;white-space:pre-wrap}
.dock-trans-sync{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dk-muted)}
.dock-offline-badge{font-size:11px;padding:2px 7px;border-radius:999px;background:#fdecea;color:#b3261e;border:1px solid #f5c6c2}
.dock-dict{display:flex;flex-direction:column;gap:6px;margin-bottom:14px}
.dock-dict select{height:28px;border:1px solid var(--dk-rule,#d8d8d8);border-radius:6px;padding:0 6px;max-width:160px}
.dock-dict textarea{width:100%;border:1px solid var(--dk-rule,#d8d8d8);border-radius:8px;padding:8px;font:inherit;font-size:12.5px;resize:vertical}
.dock-share-modal .card{max-width:520px;display:flex;flex-direction:column;gap:10px}
.dock-share-modal .dock-modal-body{display:flex;flex-direction:column;gap:10px}
.dock-share-url{width:100%;height:34px;border:1px solid var(--dk-rule,#d8d8d8);border-radius:8px;padding:0 10px;font-size:12.5px}
.dock-versions{display:flex;flex-direction:column;gap:6px;max-height:320px;overflow:auto}
.dock-version-row{display:flex;align-items:center;justify-content:space-between;gap:10px;border:1px solid var(--dk-rule,#e3e3e3);border-radius:8px;padding:7px 10px;font-size:12.5px}
.dock-muted{color:var(--dk-muted);font-size:12.5px}
.dock-hf-text{width:100%;border:1px solid var(--dk-rule,#d8d8d8);border-radius:8px;padding:8px;font:inherit;font-size:13px;resize:vertical}
.dock-hf-check{display:flex;align-items:center;gap:8px;font-size:12.5px}
@media print {
  .dock-top, .dock-titlebar, .dock-tabs, .dock-ribbon, .dock-statusbar, .dock-chat,
  .dock-trans, .dock-pop, .dock-share-modal, .dock-badge, .dock-peers { display: none !important; }
  .dock, .dock-canvas, .dock-pages { position: static !important; overflow: visible !important; background: #fff !important; }
  .dock-page { box-shadow: none !important; margin: 0 !important; page-break-after: always; }
  .dock-pagebody { padding: 0 !important; }
}
.dock-spell-list{display:flex;flex-direction:column;gap:4px;max-height:300px;overflow:auto}
.dock-spell-row{display:flex;justify-content:space-between;align-items:center;gap:10px;border:1px solid var(--dk-rule,#e3e3e3);border-radius:7px;padding:6px 10px;background:#fff;font:inherit;font-size:13px;cursor:pointer;text-align:left}
.dock-spell-row:hover{background:#f3f6fb}
.dock-spell-count{font-size:11px;color:var(--dk-muted)}
.dock-comment-row{display:flex;align-items:center;gap:4px}
.dock-comment-row.resolved{opacity:.55}
.dock-comment-done{border:0;background:transparent;color:#185abd;font-size:11.5px;cursor:pointer;padding:4px 6px;border-radius:4px}
.dock-comment-done:hover{background:#eef2f8}
.dock-peers{display:flex;align-items:center}
.dock-peer{width:22px;height:22px;border-radius:50%;color:#fff;font:600 10.5px/22px var(--dk-ink,inherit);text-align:center;margin-left:-6px;border:2px solid #fff;box-sizing:content-box}
.dock-peer:first-child{margin-left:0}
.dock-outline{min-width:240px;max-height:320px;overflow:auto}
.dock-outline-item{padding:6px 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dock-outline-item[data-level="2"]{font-weight:500}
.dock-flash{background:#fff3c4;transition:background .3s}
.dock-titlebar{display:flex;align-items:center;gap:8px;height:38px;padding:0 10px;background:#fff;flex:0 0 auto}
.dock-appicon{width:20px;height:20px;border-radius:3px;background:var(--dk-blue);color:#fff;display:grid;place-items:center;font-weight:700;font-size:11px;flex:0 0 auto}
.dock-docname{font-weight:600;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:260px}
.dock-savehint{color:var(--dk-muted);font-size:11.5px}
.dock-titlebar .spacer{flex:1}
.dock-search{display:flex;align-items:center;gap:6px;background:#f1f3f4;border-radius:4px;padding:3px 10px;color:var(--dk-muted);font-size:12px;min-width:170px}
.dock-tbtn{display:inline-flex;align-items:center;gap:5px;border:0;background:transparent;color:var(--dk-ink);font:inherit;font-size:12px;padding:4px 8px;border-radius:4px;cursor:pointer;white-space:nowrap;flex-shrink:0}
.dock-tbtn:hover{background:var(--dk-hover)}
.dock-tbtn[aria-pressed="true"]{background:var(--dk-active);color:var(--dk-blue);box-shadow:inset 0 0 0 1px rgba(37,99,235,.28)}
.dock-tbtn.dock-chatbtn{font-weight:600;white-space:nowrap;flex-shrink:0}
.dock-tbtn.dock-chatbtn svg{flex-shrink:0}
.dock-avatar{width:24px;height:24px;border-radius:50%;background:#0f6cbd;color:#fff;display:grid;place-items:center;font-size:11px;font-weight:600}
.dock-tabs{display:flex;align-items:flex-end;gap:2px;padding:0 8px;background:#fff;flex:0 0 auto}
.dock-tab{border:0;background:transparent;font:inherit;font-size:12.5px;color:var(--dk-ink);padding:7px 12px 8px;border-radius:4px 4px 0 0;cursor:pointer;position:relative}
.dock-tab:hover{background:var(--dk-hover)}
.dock-tab[aria-selected="true"]{color:var(--dk-blue);font-weight:600}
.dock-tab[aria-selected="true"]::after{content:"";position:absolute;left:10px;right:10px;bottom:0;height:2px;background:var(--dk-blue);border-radius:2px}
.dock-tab.file{color:#fff;background:var(--dk-blue);margin-right:6px}
.dock-tab.file:hover{background:#12458f}
.dock-ribbon{background:#fff;border-bottom:1px solid var(--dk-line);padding:5px 6px 0;flex:0 0 auto;overflow-x:auto;overflow-y:hidden;position:relative}
.dock-ribbon.has-more{-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent 100%);mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent 100%)}

.dock-ribbon.more{-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 30px),transparent 100%);mask-image:linear-gradient(to right,#000 calc(100% - 30px),transparent 100%)}
.dock-panel{display:none;align-items:stretch;min-height:68px}
.dock-panel.on{display:flex}
.dock-group{display:flex;flex-direction:column;justify-content:space-between;padding:0 7px;border-right:1px solid #e6e8eb;flex:0 0 auto}
.dock-group:last-child{border-right:0}
.dock-grow{display:flex;align-items:center;gap:3px;flex-wrap:nowrap}
.dock-groups{display:flex;flex-direction:column;gap:2px}
.dock-glabel{font-size:10.5px;color:var(--dk-muted);text-align:center;padding:2px 0 4px;white-space:nowrap}
.dock-btn{border:1px solid transparent;background:transparent;color:var(--dk-ink);border-radius:4px;height:26px;min-width:26px;display:inline-flex;align-items:center;justify-content:center;gap:4px;cursor:pointer;font:inherit;font-size:12px;padding:0 5px;flex:0 0 auto}
.dock-btn:hover:not(:disabled){background:var(--dk-hover)}
.dock-btn:disabled{opacity:.4;cursor:default}
.dock-btn[aria-pressed="true"]{background:var(--dk-active);border-color:#c7dbfa}
.dock-btn.sq{width:26px;padding:0}
.dock-btn.wide{padding:0 8px}
.dock-btn .lbl{font-size:11.5px}
.dock-select{height:24px;border:1px solid var(--dk-line);border-radius:3px;background:#fff;font:inherit;font-size:12px;color:var(--dk-ink);padding:0 3px;cursor:pointer;flex:0 0 auto}
.dock-select.size{width:56px}
.dock-select.font{width:128px}
.dock-swatch{display:inline-block;width:10px;height:3px;border-radius:1px;margin-top:2px;margin-left:2px}
.dock-stylewrap{display:grid;grid-template-columns:repeat(4,max-content);gap:3px;align-content:center}
.dock-stylechip{border:1px solid var(--dk-line);background:var(--dk-surface,#fff);color:var(--dk-ink);border-radius:4px;padding:2px 7px;font-size:11.5px;line-height:1.25;cursor:pointer;white-space:nowrap;min-width:54px;text-align:left}
.dock-stylechip:hover{border-color:var(--dk-blue);background:var(--dk-active)}
.dock-stylechip.h1{font-size:12px;font-weight:700;color:var(--dk-blue)}
.dock-stylechip.h2{font-size:11.5px;font-weight:700;color:var(--dk-blue)}
.dock-stylechip.title{font-size:12.5px;font-weight:700}
.dock-canvas{flex:1;overflow:auto;background:var(--dk-wall);padding:14px 24px 26px;position:relative}
.dock-pages{display:flex;flex-direction:column;align-items:center;gap:18px;transform-origin:top center;transition:transform .08s linear}
.dock-page{background:#fff;box-shadow:0 0 0 1px #e3e3e3,0 2px 8px rgba(0,0,0,.10);box-sizing:border-box;position:relative}
.dock-pagebody{position:relative}
.dock-p{margin:0 0 0 0;min-height:1.18em;white-space:pre-wrap;word-wrap:break-word;outline:none;font-family:Calibri,"Segoe UI",Arial,sans-serif;font-size:11pt;line-height:1.35}
.dock-p:empty::before{content:"\\200b"}
.dock-p[data-style="Heading1"]{font-size:16pt;font-weight:700;color:#2f5496;margin-top:12pt;margin-bottom:2pt}
.dock-p[data-style="Heading2"]{font-size:13pt;font-weight:700;color:#2f5496;margin-top:10pt}
.dock-p[data-style="Heading3"]{font-size:12pt;font-weight:700;color:#1f3864;margin-top:8pt}
.dock-p[data-style="Title"]{font-size:28pt;font-weight:700;color:#1f3864;margin:18pt 0 4pt;line-height:1.1}
.dock-p[data-style="Subtitle"]{font-size:14pt;font-style:italic;color:#595959;margin-bottom:10pt}
.dock-p[data-style="NoSpacing"]{margin:0}
.dock-p[data-jc="center"]{text-align:center}
.dock-p[data-jc="right"]{text-align:right}
.dock-p[data-jc="both"]{text-align:justify}
.dock-p[data-break="1"]::before{content:"";display:block;height:0;border-top:1px dashed #c7c7c7;margin:2px 0 14px}
.dock-p[data-style="TOC1"]{margin-left:0}
.dock-p[data-style="TOC2"]{margin-left:18pt}
.dock-p[data-style="TOC3"]{margin-left:36pt}
.dock-header{border-bottom:1px solid #d0d3d7;margin-bottom:10pt;padding-bottom:4pt}
.dock-footer{border-top:1px solid #d0d3d7;margin-top:10pt;padding-top:4pt}
.dock-notes{border-top:1px solid #d0d3d7;margin-top:10pt;padding-top:4pt}
.dock-zone-label{font-size:9pt;color:#80868b;text-transform:uppercase;letter-spacing:.04em}
.dock-fnmark{vertical-align:super;font-size:8pt;color:#2f5496}
.dock-cmark{vertical-align:super;font-size:8pt;color:#8a6d00}
.dock-field{display:none}
.dock-listmark{display:inline-block;min-width:1.2em}
.dock-table{border-collapse:collapse;margin:8pt 0;width:100%;table-layout:fixed}
.dock-td{border:1px solid #b9bcc1;padding:3pt 5pt;vertical-align:top}
.dock-img{max-width:100%;height:auto;vertical-align:middle}
.dock-td .dock-p:last-child{margin-bottom:0}
.dock-ins{background:#dcf5dc;text-decoration:underline;text-decoration-color:#2da44e}
.dock-del{background:#ffe3e3;text-decoration:line-through;text-decoration-color:#cf222e}
.dock-statusbar{flex:0 0 auto;display:flex;align-items:center;gap:14px;height:30px;padding:0 12px;background:#f7f8f9;border-top:1px solid var(--dk-line);font-size:11.5px;color:#444}
.dock-statusbar .spacer{flex:1}
.dock-statusbar .item{white-space:nowrap}
.dock-zoom{display:flex;align-items:center;gap:6px}
.dock-zoom input[type=range]{width:96px;accent-color:var(--dk-blue)}
.dock-pop{position:absolute;z-index:60;background:#fff;border:1px solid #d0d3d7;border-radius:6px;box-shadow:0 8px 28px rgba(0,0,0,.16);padding:8px;display:none}
.dock-pop.on{display:block}
.dock-colors{display:grid;grid-template-columns:repeat(6,22px);gap:4px}
.dock-color{width:22px;height:22px;border-radius:3px;border:1px solid #ccd0d4;cursor:pointer}
.dock-color:hover{outline:2px solid var(--dk-blue);outline-offset:1px}
.dock-menu{display:flex;flex-direction:column;min-width:190px}
.dock-menu button{border:0;background:transparent;text-align:left;padding:7px 9px;border-radius:4px;font:inherit;font-size:12.5px;cursor:pointer}
.dock-menu button:hover{background:var(--dk-hover)}
.dock-template-item{border:0;background:transparent;text-align:left;padding:7px 9px;border-radius:4px;font:inherit;font-size:12.5px;cursor:pointer;display:block;width:100%}
.dock-template-item:hover{background:var(--dk-hover)}
.dock-findmark{background:#ffe58a;border-radius:2px}
.dock-findmark-current{background:#ffb020;outline:1px solid #e07b00}
.dock-find-count{font-size:11.5px;color:var(--dk-muted);min-height:15px;margin:2px 0}
.dock-prompt-input{width:100%;height:30px;border:1px solid var(--dk-line);border-radius:4px;padding:0 8px;font:inherit;font-size:12.5px;margin:8px 0}
.dock-comment-item{display:block;width:100%;border:0;background:transparent;text-align:left;padding:7px 9px;border-radius:4px;font:inherit;font-size:12.5px;cursor:pointer;white-space:normal}
.dock-comment-item:hover{background:var(--dk-hover)}
.dock-comment-input{flex:1;height:30px;border:1px solid var(--dk-line);border-radius:4px;padding:0 8px;font:inherit;font-size:12.5px;min-width:0}
.dock-grid{display:grid;grid-template-columns:repeat(8,18px);gap:2px}
.dock-grid i{width:18px;height:16px;border:1px solid #cfd3d8;border-radius:2px;cursor:pointer}
.dock-grid i.on{background:#cfe0fb;border-color:#8ab4f8}
.dock-dialog{position:absolute;z-index:70;right:18px;top:12px;width:300px;max-width:calc(100% - 24px);box-sizing:border-box;background:#fff;border:1px solid #d0d3d7;border-radius:6px;box-shadow:0 12px 32px rgba(0,0,0,.18);padding:12px;display:none}
.dock-dialog.on{display:block}
.dock-dialog h4{margin:0 0 8px;font-size:13px;font-weight:600}
.dock-dialog label{display:block;font-size:11.5px;color:var(--dk-muted);margin:6px 0 2px}
.dock-dialog input{width:100%;height:26px;box-sizing:border-box;border:1px solid var(--dk-line);border-radius:3px;padding:0 6px;font:inherit;font-size:12.5px;user-select:text}
.dock-dialog .row{display:flex;gap:6px;margin-top:10px;flex-wrap:wrap}
.dock-dialog .primary{background:var(--dk-blue);color:#fff;border:1px solid var(--dk-blue)}
.dock-dialog .primary:hover{background:#12458f}
.dock-modal{position:absolute;inset:0;z-index:80;display:none;place-items:center;background:rgba(15,20,25,.28)}
.dock-modal.on{display:grid}
.dock-modal .card{background:#fff;border-radius:8px;padding:16px 18px;width:min(420px,calc(100% - 32px));min-width:min(280px,calc(100% - 32px));max-height:calc(100% - 32px);overflow:auto;box-sizing:border-box;box-shadow:0 18px 44px rgba(0,0,0,.24)}
.dock-modal h3{margin:0 0 8px;font-size:15px}
.dock-modal p{margin:0;font-size:12.5px;line-height:1.5;color:#3c4043;white-space:pre-line;max-height:220px;overflow:auto}
.dock-modal .row{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
.dock-settings-modal{position:absolute;inset:0;z-index:80;display:none;place-items:center;background:rgba(15,20,25,.28)}
.dock-settings-modal.on{display:grid}
.dock-settings-modal .card{background:#fff;border-radius:8px;padding:16px 18px;width:min(420px,calc(100% - 32px));min-width:min(280px,calc(100% - 32px));max-height:calc(100% - 32px);overflow:auto;box-sizing:border-box;box-shadow:0 18px 44px rgba(0,0,0,.24)}
.dock-settings-modal h3{margin:0 0 8px;font-size:15px}
.dock-settings-modal p{margin:0;font-size:12.5px;line-height:1.5;color:#3c4043;white-space:pre-line;max-height:220px;overflow:auto}
.dock-settings-modal .row{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
.dock-settings .card{max-width:560px;width:min(560px,calc(100% - 32px));background:var(--dk-surface,#fff);color:var(--dk-ink);border:1px solid var(--dk-line)}
.dock-settings-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-bottom:10px;margin-bottom:10px;border-bottom:1px solid var(--dk-line)}
.dock-settings-head h3{margin:0;font-size:15px;font-weight:600;color:var(--dk-ink)}
.dock-settings-close{border:1px solid var(--dk-line);background:transparent;color:var(--dk-muted);width:28px;height:28px;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:15px;line-height:1}
.dock-settings-close:hover{background:var(--dk-hover);color:var(--dk-ink)}
.dock-settings h4{margin:12px 0 6px;font-size:12.5px;font-weight:600;color:var(--dk-ink)}
.dock-settings label:not(.dock-feature-row){display:block;font-size:11.5px;color:var(--dk-muted);margin:8px 0 3px}
.dock-settings input:not(.dock-switch-input),.dock-settings select,.dock-settings textarea{width:100%;height:32px;border:1px solid var(--dk-line);border-radius:6px;padding:0 9px;font:inherit;font-size:12.5px;user-select:text;background:var(--dk-surface,#fff);color:var(--dk-ink);box-sizing:border-box}
.dock-settings textarea{height:auto;padding:8px 9px}
.dock-settings .hint{font-size:11.5px;color:var(--dk-muted);margin:6px 0 0;line-height:1.5}
.dock-settings .result{font-size:12px;margin:10px 0 0;min-height:16px;white-space:pre-line}
.dock-settings .result.ok{color:#137333}
.dock-settings .result.err{color:#b3261e}
.dock-settings .row .spacer{flex:1}
.dock-settings .row .dock-btn{border:1px solid var(--dk-line);background:var(--dk-surface,#fff);color:var(--dk-ink);height:30px;padding:0 12px;border-radius:6px;font-weight:500}
.dock-settings .row .dock-btn:hover:not(:disabled){background:var(--dk-hover);border-color:var(--dk-muted)}
.dock-settings .row .dock-btn.primary{background:var(--dk-blue);border-color:var(--dk-blue);color:#fff;font-weight:600}
.dock-settings .row .dock-btn.primary:hover:not(:disabled){filter:brightness(0.92)}
.dock-ai-tpl.active{border-color:var(--dk-blue);background:var(--dk-active);color:var(--dk-blue);font-weight:600}
.dock-provider-cards{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:8px 0 2px}
.dock-provider-card{text-align:left;border:1px solid var(--dk-line);border-radius:6px;background:#fff;padding:7px 9px;cursor:pointer;font:inherit}
.dock-provider-card:hover{border-color:#8ab4f8}
.dock-provider-card.active{border-color:#1a73e8;background:#f8fbff;box-shadow:inset 0 0 0 1px #1a73e8}
.dock-provider-card .nm{display:block;font-size:12.5px;font-weight:600;color:#202124}
.dock-provider-card .st{display:block;font-size:11px;color:var(--dk-muted);margin-top:1px}
.dock-provider-card.active .st{color:#1a73e8}
.dock-provider-card:disabled{opacity:.55;cursor:default}
.dock-badge{position:absolute;right:12px;top:10px;background:#fce8e6;color:#b3261e;border-radius:10px;font-size:10.5px;padding:2px 8px;display:none;z-index:5}
.dock-badge.on{display:block}
.dock-cloud{display:flex;flex-direction:column;gap:8px;min-width:260px;max-width:320px}
.dock-cloud-title{font-weight:600;font-size:13px;margin-bottom:2px}
.dock-auth{display:flex;flex-direction:column;gap:6px}
.dock-auth-input{height:30px;border:1px solid var(--dk-line);border-radius:4px;padding:0 8px;font:inherit;font-size:12.5px;user-select:text}
.dock-cloud-row{display:flex;gap:6px;align-items:center;margin-top:4px}
.dock-cloud-row .dock-auth-input{flex:1}
.dock-cloud-msg{font-size:11.5px;color:var(--dk-muted);padding:2px 0}
.dock-cloud-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px}
.dock-cloud-who{font-weight:600}
.dock-cloud-list{display:flex;flex-direction:column;gap:6px;max-height:220px;overflow:auto}
.dock-cloud-item{border:1px solid #eceff2;border-radius:4px;padding:6px 8px;background:#fafbfc}
.dock-cloud-item.resolved{opacity:.6}
.dock-cloud-meta{font-size:10.5px;color:var(--dk-muted);margin-bottom:2px}
.dock-cloud-body{font-size:12.5px;color:var(--dk-ink);white-space:pre-wrap;word-break:break-word}
.dock-cloud-actions{display:flex;gap:6px;margin-top:4px}
.dock-cloud-actions .dock-btn{height:22px;padding:0 8px;font-size:11px}

@media (max-width:820px){
  .dock{min-width:0}
  .dock-search,.dock-avatar{display:none}
  .dock-tbtn{display:none}
  .dock-tbtn.dock-chatbtn{display:inline-flex;min-width:var(--dk-touch);min-height:var(--dk-touch);justify-content:center;padding:4px}
  .dock-tbtn.dock-chatbtn span{display:none}
  .dock-titlebar{gap:6px;padding:0 8px;height:48px}
  .dock-docname{max-width:30vw}
  .dock-tabs{overflow-x:auto;scrollbar-width:none}
  .dock-tab{padding:7px 9px 8px;font-size:12px;white-space:nowrap;min-height:var(--dk-touch)}
  .dock-btn{min-height:var(--dk-touch);min-width:var(--dk-touch)}
  .dock-select{height:var(--dk-touch)}
  .dock-stylechip{min-height:var(--dk-touch)}
  .dock-menu button{min-height:var(--dk-touch)}
  .dock-chat-input button{height:var(--dk-touch)}
  .dock-chat-input input{height:var(--dk-touch)}
  .dock-dialog input{height:var(--dk-touch)}
  .dock-statusbar{gap:10px;font-size:11px;height:auto;min-height:var(--dk-touch)}
  .dock-statusbar .item:nth-child(3){display:none}
  .dock-zoom input[type=range]{width:64px}
  .dock-color{width:28px;height:28px}
  .dock-grid i{width:28px;height:28px}
  .dock-canvas{padding:10px 8px 18px}
}
.dock-workspace{flex:1;min-height:0;display:flex;position:relative;overflow:hidden}
.dock-workspace .dock-canvas{flex:1;min-width:0;height:100%}
.dock-chat{position:relative;width:384px;flex:0 0 384px;max-width:100%;height:100%;background:#ffffff;color:var(--dk-ink);
  border-left:1px solid var(--dk-line);z-index:20;
  display:none;flex-direction:column}
.dock-chat.on{display:flex}
@media (max-width:860px){.dock-chat,.dock-inspector{position:absolute;top:0;right:0;bottom:0;width:min(384px,94vw);box-shadow:-8px 0 28px rgba(15,23,42,.22);z-index:45}}
.dock-chat-head{display:flex;align-items:center;gap:6px;height:42px;padding:0 8px 0 12px;border-bottom:1px solid var(--dk-line);font-weight:600;font-size:12.5px;background:#ffffff;flex:0 0 auto}
.dock-chat-agent-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 9px 3px 5px;border-radius:999px;background:#f1f5f9;border:1px solid #e2e8f0;color:#0f172a;font-size:12px;font-weight:600;letter-spacing:-0.01em}
.dock-chat-agent-mark{width:18px;height:18px;border-radius:50%;background:#2563eb;color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;flex:0 0 auto}
.dock-chat-dot{width:6px;height:6px;border-radius:50%;background:#16a34a;flex:0 0 auto}
.dock-chat-tools-pill{display:inline-flex;align-items:center;gap:4px;font:500 11px/1 Inter,system-ui,sans-serif;padding:4px 8px;border-radius:999px;border:1px solid #e2e8f0;background:#ffffff;color:#475569;cursor:pointer;transition:all .14s ease}
.dock-chat-tools-pill:hover{border-color:#93c5fd;color:#1d4ed8;background:#eff6ff}
.dock-chat-head .spacer{flex:1}
.dock-chat-msgs{flex:1;overflow-y:auto;padding:14px 16px 12px;display:flex;flex-direction:column;gap:14px;user-select:text;background:#ffffff;scrollbar-width:thin;scrollbar-color:#cbd5e1 transparent}
.dock-chat-msgs::-webkit-scrollbar,.dock-chat-pop::-webkit-scrollbar{width:6px}
.dock-chat-msgs::-webkit-scrollbar-track,.dock-chat-pop::-webkit-scrollbar-track{background:transparent}
.dock-chat-msgs::-webkit-scrollbar-thumb,.dock-chat-pop::-webkit-scrollbar-thumb{background:rgba(100,116,139,.35);border-radius:999px}
.dock-chat-msgs::-webkit-scrollbar-button,.dock-chat-pop::-webkit-scrollbar-button{display:none;height:0;width:0}
.dock-chat-msg{font-size:13px;line-height:1.58;word-wrap:break-word}
.dock-chat-msg.user{align-self:flex-end;max-width:86%;padding:8px 13px;border-radius:12px 12px 4px 12px;background:#f1f5f9;color:#0f172a;border:1px solid #e2e8f0;white-space:pre-wrap;font-size:13px;line-height:1.48}
.dock-chat-msg.ai{align-self:stretch;width:100%;padding:0;border-radius:0;background:transparent;color:#334155;border:0;box-shadow:none}
.dock-chat-body{display:flex;flex-direction:column;gap:7px}
.dock-chat-body p{margin:0;color:inherit}
.dock-chat-body strong{color:#0f172a;font-weight:600}
.dock-chat-body h4{margin:4px 0 1px;font-size:13px;font-weight:650;color:#0f172a;letter-spacing:-0.01em}
.dock-chat-body ul,.dock-chat-body ol{margin:1px 0 2px;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px}
.dock-chat-body li{position:relative;padding-left:14px}
.dock-chat-body ul li::before{content:'';position:absolute;left:3px;top:9px;width:4px;height:4px;border-radius:50%;background:#64748b;opacity:.75}
.dock-chat-body ol{counter-reset:dk-ol}
.dock-chat-body ol li{counter-increment:dk-ol;padding-left:18px}
.dock-chat-body ol li::before{content:counter(dk-ol) '.';position:absolute;left:0;top:0;font-size:11.5px;font-weight:600;color:#64748b;font-variant-numeric:tabular-nums}
.dock-chat-body code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:1.3;padding:0px 5px;border-radius:4px;background:#f1f5f9;color:#0f172a;border:1px solid #e2e8f0;display:inline-block;vertical-align:baseline}
.dock-chat-body pre{margin:4px 0;padding:8px 10px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.45;color:#0f172a}
.dock-chat-body pre code{border:0;background:transparent;padding:0;font-size:inherit;color:inherit}
.dock-chat-msg.sys{align-self:stretch;background:transparent;color:#64748b;font-size:12px;padding:4px 2px;border:0;text-align:left;line-height:1.5}
.dock-chat-thinking{display:inline-flex;align-items:center;gap:7px;color:#64748b;font-size:12px;padding:2px 0}
.dock-chat-dots{display:inline-flex;gap:3px}
.dock-chat-dots span{width:4px;height:4px;border-radius:50%;background:#3b82f6;animation:dkPulse 1.1s infinite ease-in-out}
.dock-chat-dots span:nth-child(2){animation-delay:.18s}
.dock-chat-dots span:nth-child(3){animation-delay:.36s}
@keyframes dkPulse{0%,80%,100%{opacity:.25;transform:scale(.85)}40%{opacity:1;transform:scale(1)}}
/* Hermes borderless timeline rows */
.dock-chat-timeline{display:flex;flex-direction:column;gap:3px;margin:0 0 8px}
.dock-chat-trow{display:flex;align-items:center;gap:6px;font-size:12px;line-height:1.4;color:#64748b;padding:1px 0;user-select:none}
.dock-chat-trow-ic{width:13px;height:13px;display:inline-flex;align-items:center;justify-content:center;color:#94a3b8;flex:0 0 auto}
.dock-chat-trow-ic.fail{color:#dc2626}
.dock-chat-trow-main{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#475569;font-size:12px}
.dock-chat-trow-main code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;color:#334155;background:transparent;border:0;padding:0}
.dock-chat-trow-meta{flex:0 0 auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#64748b;font-variant-numeric:tabular-nums;margin-left:auto;padding-left:6px}
.dock-chat-tgroup-chev{font-size:10px;color:#64748b;transition:transform .14s ease;flex:0 0 auto;margin-left:2px}
.dock-chat-tgroup[open] .dock-chat-tgroup-chev{transform:rotate(90deg)}
.dock-chat-tgroup-ok{font-size:10.5px;font-weight:700;color:#16a34a;flex:0 0 auto}
.dock-chat-tgroup-ok.fail{color:#dc2626}
.dock-chat-tgroup{margin:0 0 8px}
.dock-chat-tgroup summary{cursor:pointer;list-style:none;display:flex;align-items:center;gap:6px;font-size:12px;line-height:1.4;color:#475569;padding:2px 0;user-select:none;border-radius:5px;transition:color .12s ease}
.dock-chat-tgroup summary:hover{color:#0f172a}
.dock-chat-tgroup summary::-webkit-details-marker{display:none}
.dock-chat-tgroup-list{margin:4px 0 2px 6px;padding:2px 0 2px 11px;border-left:1px solid #e2e8f0;display:flex;flex-direction:column;gap:4px}
.dock-chat-tgroup-item{display:flex;align-items:center;gap:6px;font-size:11.5px;line-height:1.4;color:#475569;min-width:0}
.dock-chat-tgroup-tool{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#334155;font-weight:500;flex:0 0 auto}
.dock-chat-tgroup-sum{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#475569;flex:1}
.dock-chat-verify{padding:0 16px 6px;border-top:0;font-size:11px;font-weight:500;color:#64748b;display:flex;align-items:center;gap:5px;background:#ffffff;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.dock-chat-verify:empty{display:none}
.dock-chat-verify.pass{color:#15803d}
.dock-chat-verify.fail{color:#b91c1c}
/* Hermes floating 2-row composer card + slash/tools popover */
.dock-chat-input{position:relative;padding:8px 12px 14px;border-top:0;background:#ffffff;flex:0 0 auto}
.dock-chat-pop{position:absolute;left:12px;right:12px;bottom:calc(100% + 4px);max-height:312px;overflow-y:auto;background:#ffffff;border:1px solid #cbd5e1;border-radius:12px;box-shadow:0 12px 32px rgba(15,23,42,.18);padding:6px;display:none;flex-direction:column;gap:2px;z-index:35;scrollbar-width:thin;scrollbar-color:#cbd5e1 transparent}
.dock-chat-pop.on{display:flex}
.dock-chat-pop-sec{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#475569;padding:7px 8px 3px}
.dock-chat-pop-sec:not(:first-child){margin-top:4px;border-top:1px solid #e2e8f0;padding-top:8px}
.dock-chat-pop-item{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;border:0;background:transparent;text-align:left;padding:7px 9px;border-radius:8px;cursor:pointer;color:#0f172a;font:inherit;transition:background .1s ease;box-sizing:border-box}
.dock-chat-pop-item:hover,.dock-chat-pop-item.sel{background:#f1f5f9}
.dock-chat-pop-cmd{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;font-weight:600;color:#1d4ed8;flex:0 0 auto}
.dock-chat-pop-desc{font-size:11.5px;line-height:1.35;color:#475569;white-space:normal}
.dock-chat-composer{position:relative;display:flex;flex-direction:column;gap:6px;padding:10px 10px 8px 12px;border:1px solid #cbd5e1;border-radius:14px;background:#f8fafc;transition:border-color .15s ease,background .15s ease,box-shadow .15s ease;overflow:hidden}
.dock-chat-composer::after{content:'';position:absolute;left:0;right:0;bottom:0;height:2px;background:linear-gradient(90deg,#3b82f6 0%,#6366f1 44%,#d97706 80%,#f59e0b 100%);opacity:0;transition:opacity .18s ease;pointer-events:none}
.dock-chat-composer:focus-within{border-color:#94a3b8;background:#ffffff;box-shadow:0 4px 18px rgba(15,23,42,.08)}
.dock-chat-composer:focus-within::after{opacity:1}
.dock-chat-input input.dock-chat-in{width:100%;height:26px;border:0;background:transparent;outline:none;padding:0;font:inherit;font-size:13px;color:#0f172a;user-select:text;min-width:0}
.dock-chat-input input.dock-chat-in::placeholder{color:#94a3b8}
.dock-chat-bar{display:flex;align-items:center;gap:4px}
.dock-chat-bar .spacer{flex:1}
.dock-chat-plus{width:26px;height:26px;border-radius:7px;border:0;background:transparent;color:#475569;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:16px;line-height:1;transition:background .12s ease,color .12s ease;flex:0 0 auto}
.dock-chat-plus:hover,.dock-chat-plus[aria-expanded="true"]{background:#e2e8f0;color:#0f172a}
.dock-chat-meta-btn{height:24px;padding:0 7px;border:0;border-radius:6px;background:transparent;color:#475569;font:500 11.5px/1 Inter,system-ui,sans-serif;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;transition:background .12s ease,color .12s ease;max-width:155px}
.dock-chat-meta-btn:hover{background:#e2e8f0;color:#0f172a}
.dock-chat-meta-btn span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dock-chat-input button.dock-chat-send{width:28px;height:28px;padding:0;border:0;border-radius:50%;background:#cbd5e1;color:#ffffff;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;transition:background .14s ease,transform .1s ease,opacity .12s ease}
.dock-chat-input button.dock-chat-send.ready{background:#2563eb;color:#ffffff}
.dock-chat-input button.dock-chat-send.ready:hover:not(:disabled){background:#1d4ed8}
.dock-chat-input button.dock-chat-send:disabled{opacity:.4;cursor:default}

/* === DockAnything V2 Modern UI, Themes, Ruler, Watermark, Fields, Inspector, Floatbar === */
.dock[data-dock-theme="modern"]{--dk-blue:#2563eb;--dk-ink:#0f172a;--dk-muted:#64748b;--dk-line:#e2e8f0;--dk-wall:#eef2f6;--dk-surface:#ffffff;--dk-hover:#f1f5f9;--dk-active:#eff6ff;border-radius:0;border:0}
.dock[data-dock-theme="modern"] .dock-titlebar{background:#ffffff;border-bottom:1px solid #e2e8f0;padding:0 12px;gap:4px}
.dock[data-dock-theme="modern"] .dock-tabs{background:#ffffff;border-bottom:1px solid #e2e8f0;padding:0 12px}
.dock[data-dock-theme="modern"] .dock-ribbon{background:#f8fafc;border-bottom:1px solid #e2e8f0;scrollbar-width:thin}
.dock[data-dock-theme="modern"] .dock-search{border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc;box-shadow:none}
.dock[data-dock-theme="modern"] .dock-search:focus-within{border-color:var(--dk-blue);background:#fff;box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.dock[data-dock-theme="modern"] .dock-search input{border:0;background:transparent;outline:none;font-size:12.5px}
.dock[data-dock-theme="modern"] .dock-search input:focus{border-color:var(--dk-blue);background:#fff;box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.dock[data-dock-theme="modern"] .dock-page{box-shadow:0 1px 3px rgba(15,23,42,.08),0 8px 24px rgba(15,23,42,.07);border-radius:2px}
.dock[data-dock-theme="modern"] .dock-statusbar{background:#ffffff;border-top:1px solid #e2e8f0}

.dock[data-dock-theme="dark"]{--dk-blue:#60a5fa;--dk-ink:#e2e8f0;--dk-muted:#94a3b8;--dk-line:#334155;--dk-wall:#0b1120;--dk-surface:#1e293b;--dk-hover:#334155;--dk-active:rgba(96,165,250,.18);background:#0b1120;color:#e2e8f0;border-color:#334155;color-scheme:dark}
.dock[data-dock-theme="dark"] .dock-titlebar,.dock[data-dock-theme="dark"] .dock-tabs,.dock[data-dock-theme="dark"] .dock-statusbar{background:#0f172a;color:#e2e8f0;border-color:#1e293b}
.dock[data-dock-theme="dark"] .dock-ribbon,.dock[data-dock-theme="dark"] .dock-ruler{background:#1e293b;color:#e2e8f0;border-color:#334155}
.dock[data-dock-theme="dark"] .dock-btn,.dock[data-dock-theme="dark"] .dock-tab,.dock[data-dock-theme="dark"] .dock-select{color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-select,.dock[data-dock-theme="dark"] .dock-search input{background:#0f172a;border:1px solid #334155;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-style-btn{background:#0f172a;border-color:#334155;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-page{background:#ffffff;color:#0f172a;color-scheme:light;box-shadow:0 12px 36px rgba(0,0,0,.55)}
.dock[data-dock-theme="dark"] .dock-ruler-track{background:#334155}
.dock[data-dock-theme="dark"] .dock-ruler-active{background:#1e293b;border-color:#475569}
.dock[data-dock-theme="dark"] .dock-ruler-tick{color:#94a3b8}
.dock[data-dock-theme="dark"] .dock-inspector{background:#0f172a;border-left-color:#334155;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-insp-card{background:#1e293b;border-color:#334155}
.dock[data-dock-theme="dark"] .dock-insp-input{background:#0f172a;border-color:#475569;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-chat{background:#0b0d14;border-left-color:#1c202e;color:#c4c9d4}
.dock[data-dock-theme="dark"] .dock-chat-head,.dock[data-dock-theme="dark"] .dock-chat-verify,.dock[data-dock-theme="dark"] .dock-chat-input{background:#0b0d14;border-color:#1c202e}
.dock[data-dock-theme="dark"] .dock-chat-agent-pill{background:#131620;border-color:#232736;color:#f0f2f7}
.dock[data-dock-theme="dark"] .dock-chat-tools-pill{background:#141824;border-color:#2b3145;color:#aeb8cc}
.dock[data-dock-theme="dark"] .dock-chat-tools-pill:hover{border-color:#3b82f6;color:#93c5fd;background:#172033}
.dock[data-dock-theme="dark"] .dock-chat-msgs{background:#0b0d14}
.dock[data-dock-theme="dark"] .dock-chat-msg.ai{background:transparent;color:#c4c9d4;border:0;box-shadow:none}
.dock[data-dock-theme="dark"] .dock-chat-msg.user{background:#141722;color:#e6eaf2;border-color:#232736}
.dock[data-dock-theme="dark"] .dock-chat-msg.sys{color:#666e80}
.dock[data-dock-theme="dark"] .dock-chat-body strong,.dock[data-dock-theme="dark"] .dock-chat-body h4{color:#f0f2f7}
.dock[data-dock-theme="dark"] .dock-chat-body code{background:#1a1e2a;border-color:#272c3d;color:#d8deeb}
.dock[data-dock-theme="dark"] .dock-chat-body pre{background:#11141d;border-color:#232736;color:#d8deeb}
.dock[data-dock-theme="dark"] .dock-chat-trow,.dock[data-dock-theme="dark"] .dock-chat-tgroup summary{color:#9aa4b8}
.dock[data-dock-theme="dark"] .dock-chat-tgroup summary:hover{color:#c4c9d4}
.dock[data-dock-theme="dark"] .dock-chat-trow-ic{color:#7e889c}
.dock[data-dock-theme="dark"] .dock-chat-trow-main,.dock[data-dock-theme="dark"] .dock-chat-trow-main code{color:#a5afc2}
.dock[data-dock-theme="dark"] .dock-chat-trow-meta{color:#7f8a9f}
.dock[data-dock-theme="dark"] .dock-chat-tgroup-chev{color:#7f8a9f}
.dock[data-dock-theme="dark"] .dock-chat-tgroup-ok{color:#34d399}
.dock[data-dock-theme="dark"] .dock-chat-tgroup-ok.fail{color:#f87171}
.dock[data-dock-theme="dark"] .dock-chat-tgroup-list{border-left-color:#232736}
.dock[data-dock-theme="dark"] .dock-chat-tgroup-tool{color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-chat-tgroup-sum{color:#94a0b8}
.dock[data-dock-theme="dark"] .dock-chat-composer{background:#11141d;border-color:#232736}
.dock[data-dock-theme="dark"] .dock-chat-composer:focus-within{background:#131722;border-color:#2d3448;box-shadow:0 8px 24px rgba(0,0,0,.45)}
.dock[data-dock-theme="dark"] .dock-chat-input input.dock-chat-in{background:transparent;color:#f0f2f7}
.dock[data-dock-theme="dark"] .dock-chat-input input.dock-chat-in::placeholder{color:#5b6375}
.dock[data-dock-theme="dark"] .dock-chat-plus{color:#9aa4b8}
.dock[data-dock-theme="dark"] .dock-chat-plus:hover,.dock[data-dock-theme="dark"] .dock-chat-plus[aria-expanded="true"]{background:#1c202e;color:#f0f2f7}
.dock[data-dock-theme="dark"] .dock-chat-meta-btn{color:#a5afc2}
.dock[data-dock-theme="dark"] .dock-chat-meta-btn:hover{background:#1c202e;color:#e6eaf2}
.dock[data-dock-theme="dark"] .dock-chat-input button.dock-chat-send{background:#252a3a;color:#7a8294}
.dock[data-dock-theme="dark"] .dock-chat-input button.dock-chat-send.ready{background:#3b82f6;color:#ffffff}
.dock[data-dock-theme="dark"] .dock-chat-input button.dock-chat-send.ready:hover:not(:disabled){background:#2563eb}
.dock[data-dock-theme="dark"] .dock-chat-pop{background:#141824;border-color:#2c3347;box-shadow:0 18px 44px rgba(0,0,0,.72);scrollbar-color:#333c54 transparent}
.dock[data-dock-theme="dark"] .dock-chat-pop-sec{color:#8d97ad}
.dock[data-dock-theme="dark"] .dock-chat-pop-sec:not(:first-child){border-top-color:#23293a}
.dock[data-dock-theme="dark"] .dock-chat-pop-item{color:#e6eaf2}
.dock[data-dock-theme="dark"] .dock-chat-pop-item:hover,.dock[data-dock-theme="dark"] .dock-chat-pop-item.sel{background:#1f2536}
.dock[data-dock-theme="dark"] .dock-chat-pop-cmd{color:#60a5fa}
.dock[data-dock-theme="dark"] .dock-chat-pop-desc{color:#9aa4b8}
.dock[data-dock-theme="dark"] .dock-chat-msgs::-webkit-scrollbar-thumb,.dock[data-dock-theme="dark"] .dock-chat-pop::-webkit-scrollbar-thumb{background:rgba(148,163,184,.28)}
.dock[data-dock-theme="dark"] .dock-ai-tpl{background:#131620;border-color:#232736;color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-ai-tpl:hover{border-color:#60a5fa;background:rgba(59,130,246,.16);color:#e0f2fe}
.dock[data-dock-theme="dark"] .dock-modal .card,.dock[data-dock-theme="dark"] .dock-settings-modal .card{background:#0f172a;color:#e2e8f0;border:1px solid #334155}
.dock[data-dock-theme="dark"] .dock-modal p,.dock[data-dock-theme="dark"] .dock-settings-modal p{color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-provider-card{background:#1e293b;border-color:#334155;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-provider-card .nm{color:#f8fafc}
.dock[data-dock-theme="dark"] .dock-provider-card.active{border-color:#60a5fa;background:rgba(96,165,250,.16);box-shadow:inset 0 0 0 1px #60a5fa}
.dock[data-dock-theme="dark"] .dock-feature-row{background:#1e293b;border-color:#334155}
.dock[data-dock-theme="dark"] .dock-switch{background:#475569}
.dock[data-dock-theme="dark"] .dock-stylechip{background:#0f172a;border-color:#334155;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-tbtn{color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-statusbar .item{color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-search{background:#1e293b;border:1px solid #334155;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-search::placeholder{color:#94a3b8}
.dock[data-dock-theme="dark"] .dock-search:focus{background:#0f172a;border-color:#60a5fa;color:#f1f5f9;outline:none;box-shadow:0 0 0 2px rgba(96,165,250,.2)}
.dock[data-dock-theme="dark"] .dock-tab.file{background:#2563eb;color:#ffffff}
.dock[data-dock-theme="dark"] .dock-tab.file:hover{background:#1d4ed8}
.dock[data-dock-theme="dark"] .dock-tbtn[aria-pressed="true"]{background:rgba(59,130,246,.22);color:#93c5fd;box-shadow:inset 0 0 0 1px rgba(96,165,250,.45)}
.dock[data-dock-theme="dark"] .dock-ribbon,.dock[data-dock-theme="dark"] .dock-canvas,.dock[data-dock-theme="dark"] .dock-chat-msgs,.dock[data-dock-theme="dark"] .dock-insp-body{scrollbar-color:#475569 #0f172a;scrollbar-width:thin}
.dock[data-dock-theme="dark"] .dock-seal-badge.sealed{background:rgba(34,197,94,.16);color:#86efac;border-color:rgba(74,222,128,.35)}
.dock[data-dock-theme="dark"] .dock-seal-badge.tampered{background:rgba(239,68,68,.18);color:#fca5a5;border-color:rgba(248,113,113,.38)}
.dock[data-dock-theme="dark"] .dock-chat-verify.pass{color:#4ade80}
.dock[data-dock-theme="dark"] .dock-chat-verify.fail{color:#f87171}
.dock[data-dock-theme="dark"] .dock-badge{background:#450a0a;color:#fecaca;border:1px solid #991b1b;box-shadow:0 2px 8px rgba(0,0,0,.4)}
.dock[data-dock-theme="dark"] .dock-settings .row .dock-btn{background:#1e293b;border-color:#334155;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-settings .row .dock-btn.primary{background:#3b82f6;border-color:#3b82f6;color:#fff}
.dock-seal-badge{line-height:1.2;padding:2px 8px}
.dock-statusbar,.dock-ruler{font-variant-numeric:tabular-nums}

/* Horizontal Page Ruler */
.dock-ruler{display:flex;justify-content:center;align-items:center;height:24px;flex-shrink:0;background:var(--dk-surface,#f8fafc);border-bottom:1px solid var(--dk-line);overflow:hidden;user-select:none}
.dock-ruler-track{position:relative;height:18px;background:#cbd5e1;border-radius:2px;overflow:hidden}
.dock-ruler-active{position:absolute;top:0;bottom:0;background:#ffffff;border-left:1px solid #94a3b8;border-right:1px solid #94a3b8}
.dock-ruler-tick{position:absolute;top:1px;bottom:0;transform:translateX(-50%);font:500 9px/11px system-ui,-apple-system,sans-serif;color:#64748b;pointer-events:none}
.dock-ruler-tick::after{content:'';position:absolute;left:50%;bottom:0;width:1px;height:4px;background:#94a3b8}

/* Watermark Overlay (behind text, diagonal, zero flow shift) */
.dock-pagebody{position:relative;z-index:1}
.dock-ai-tpls,.dock-ai-models{display:flex;flex-wrap:wrap;gap:5px;margin:6px 0 4px}
.dock-ai-tpl{font:500 11px/1.2 Inter,system-ui,sans-serif;padding:4px 8px;border-radius:6px;border:1px solid var(--dk-line);background:#f8fafc;color:#1e293b;cursor:pointer}
.dock-ai-tpl:hover{border-color:#2563eb;background:#eff6ff;color:#1d4ed8}
.dock-seal-badge{display:none;align-items:center;gap:4px;font:600 11px/1 Inter,system-ui,sans-serif;padding:3px 8px;border-radius:999px;cursor:pointer;border:1px solid transparent}
.dock-seal-badge.sealed{display:inline-flex;background:#ecfdf5;color:#065f46;border-color:#a7f3d0}
.dock-seal-badge.tampered{display:inline-flex;background:#fef2f2;color:#991b1b;border-color:#fecaca}
.dock-mm-list{display:grid;gap:8px;max-height:240px;overflow:auto;margin:8px 0}
.dock-mm-row{display:grid;grid-template-columns:130px 1fr;gap:8px;align-items:center;font-size:12px}
.dock-mm-row input,.dock-mm-json{width:100%;box-sizing:border-box;border:1px solid var(--dk-line);border-radius:6px;padding:6px 8px;font:12.5px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace}
.dock-remote-caret{position:absolute;width:2px;pointer-events:none;z-index:25;border-radius:1px;transition:left .12s,top .12s}
.dock-remote-tag{position:absolute;top:-18px;left:-1px;padding:1px 6px;border-radius:4px 4px 4px 0;color:#fff;font:600 10px/1.3 Inter,system-ui,sans-serif;white-space:nowrap;box-shadow:0 2px 6px rgba(15,23,42,.2)}
.dock-header,.dock-footer{column-span:all;-webkit-column-span:all;transition:outline-color .15s,background .15s;cursor:text}
.dock-header:hover,.dock-footer:hover{outline:1px dashed #93c5fd;border-radius:4px}
.dock-header.dock-hf-editing,.dock-footer.dock-hf-editing{outline:2px solid #2563eb;background:rgba(37,99,235,.04);border-radius:4px}
.dock-img{cursor:pointer;transition:outline .1s}
.dock-img.dock-img-selected{outline:2.5px solid #2563eb;outline-offset:2px}
.dock-img-bar{position:fixed;z-index:60;display:none;align-items:center;gap:4px;background:#0f172a;color:#f8fafc;padding:4px 6px;border-radius:8px;box-shadow:0 8px 24px rgba(15,23,42,.28);font:500 11.5px/1 Inter,system-ui,sans-serif}
.dock-img-bar.on{display:flex}
.dock-img-bar button{background:transparent;color:#e2e8f0;border:1px solid rgba(255,255,255,.15);border-radius:5px;padding:4px 7px;cursor:pointer;font:inherit}
.dock-img-bar button:hover{background:rgba(255,255,255,.14);color:#fff}
.dock-img-handle{position:fixed;z-index:61;display:none;width:12px;height:12px;background:#2563eb;border:2px solid #fff;border-radius:3px;cursor:nwse-resize;box-shadow:0 2px 6px rgba(15,23,42,.35)}
.dock-img-handle.on{display:block}
.dock-watermark{position:absolute;inset:0;display:flex;align-items:flex-start;justify-content:center;padding-top:260px;pointer-events:none;overflow:hidden;z-index:0}
.dock-watermark span{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-weight:700;letter-spacing:.14em;text-transform:uppercase;white-space:nowrap;user-select:none}

/* Content Control (SDT) Field Pill */
.dock-field-badge{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;margin-right:8px;border-radius:4px;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;font:600 10.5px/1.45 system-ui,-apple-system,sans-serif;letter-spacing:.02em;vertical-align:1px;user-select:none}

/* Inline Tracked Changes Polish */
.dock-ins{background:#dcfce7;color:#166534;padding:0 3px;border-radius:2px;text-decoration:underline;text-decoration-color:#22c55e;text-underline-offset:2px}
.dock-del{background:#fee2e2;color:#991b1b;padding:0 3px;margin-right:3px;border-radius:2px;text-decoration:line-through;text-decoration-color:#ef4444}

/* Right-Side Review & Fields Inspector Drawer */
.dock-inspector{display:none;position:relative;width:300px;flex:0 0 300px;max-width:100%;height:100%;z-index:20;background:var(--dk-surface,#ffffff);color:var(--dk-ink);border-left:1px solid var(--dk-line);flex-direction:column}
.dock-inspector.on{display:flex}
.dock-insp-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--dk-line);flex-shrink:0}
.dock-insp-tab{border:0;background:transparent;color:var(--dk-muted);font:600 12.5px/1.2 inherit;padding:6px 10px;border-radius:6px;cursor:pointer}
.dock-insp-tab:hover{background:var(--dk-hover);color:var(--dk-ink)}
.dock-insp-tab.on{background:var(--dk-active);color:var(--dk-blue)}
.dock-insp-body{flex:1;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:8px}
.dock-insp-card{border:1px solid var(--dk-line);border-radius:8px;padding:10px;background:var(--dk-surface,#ffffff);display:flex;flex-direction:column;gap:6px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
.dock-insp-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;color:var(--dk-muted)}
.dock-insp-badge{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;letter-spacing:.01em}
.dock-insp-badge.ins{background:#dcfce7;color:#15803d}
.dock-insp-badge.del{background:#fee2e2;color:#b91c1c}
.dock-insp-badge.fld{background:#eff6ff;color:#1d4ed8}
.dock-insp-actions{display:flex;align-items:center;gap:6px;margin-top:2px}
.dock-insp-btn{border:1px solid var(--dk-line);background:var(--dk-surface,#fff);color:var(--dk-ink);border-radius:6px;padding:4px 10px;font:500 11.5px/1.3 inherit;cursor:pointer;transition:background .12s}
.dock-insp-btn:hover:not(:disabled){background:var(--dk-hover)}
.dock-insp-btn:disabled{opacity:.45;cursor:default}
.dock-insp-btn.ok{border-color:#bbf7d0;background:#f0fdf4;color:#15803d}
.dock-insp-btn.ok:hover:not(:disabled){background:#dcfce7}
.dock-insp-btn.no{border-color:#fecaca;background:#fef2f2;color:#b91c1c}
.dock-insp-btn.no:hover:not(:disabled){background:#fee2e2}
.dock-insp-input{flex:1;width:100%;box-sizing:border-box;padding:5px 8px;border:1px solid var(--dk-line);border-radius:6px;font:inherit;font-size:12px;background:var(--dk-surface,#fff);color:var(--dk-ink)}
.dock-insp-input:focus{outline:none;border-color:var(--dk-blue);box-shadow:0 0 0 2px rgba(37,99,235,.15)}

/* Floating Selection Toolbar */
.dock-floatbar{display:none;position:fixed;z-index:200;align-items:center;gap:2px;padding:4px 6px;border-radius:8px;background:#0f172a;color:#f8fafc;box-shadow:0 8px 24px rgba(15,23,42,.28);border:1px solid rgba(255,255,255,.10)}
.dock-floatbar.on{display:flex}
.dock-floatbar button{border:0;background:transparent;color:#f8fafc;font:600 12px/1 inherit;padding:5px 8px;border-radius:5px;cursor:pointer}
.dock-floatbar button:hover{background:rgba(255,255,255,.14)}
.dock-floatbar .sep{width:1px;height:14px;background:rgba(255,255,255,.2);margin:0 3px}

/* Ruler Draggable Margin Handles */
.dock-ruler-handle{position:absolute;top:0;bottom:0;width:7px;cursor:ew-resize;background:rgba(37,99,235,.22);transition:background .12s;z-index:2}
.dock-ruler-handle:hover{background:rgba(37,99,235,.55)}
.dock-ruler-handle.left{left:-3px;border-radius:2px 0 0 2px}
.dock-ruler-handle.right{right:-3px;border-radius:0 2px 2px 0}
.dock-theme-btn{font-size:12px;min-width:30px;justify-content:center}

/* Interactive SDT Widgets on Page */
.dock-widget{display:inline-flex;align-items:center;gap:6px;vertical-align:middle}
.dock-widget-chk{cursor:pointer;margin-right:6px}
.dock-widget-chk input[type="checkbox"]{width:15px;height:15px;accent-color:var(--dk-blue);cursor:pointer;margin:0}
.dock-widget-select,.dock-widget-input{font:500 12.5px/1.3 system-ui,-apple-system,sans-serif;padding:3px 8px;border:1px solid #bfdbfe;border-radius:6px;background:#f8fafc;color:#0f172a;cursor:pointer}
.dock-widget-select:focus,.dock-widget-input:focus{outline:none;border-color:var(--dk-blue);box-shadow:0 0 0 2px rgba(37,99,235,.15)}
.dock-sig-card{display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:10px 14px;border:1.5px dashed #94a3b8;border-radius:8px;background:#f8fafc;max-width:320px;margin:4px 0}
.dock-sig-card.signed{border-style:solid;border-color:#93c5fd;background:linear-gradient(135deg,#f8fafc,#eff6ff)}
.dock-sig-cursive{font:italic 600 24px/1.2 "Georgia","Times New Roman",serif;color:#1e3a8a;letter-spacing:.02em}
.dock-sig-img{max-height:56px;max-width:260px;object-fit:contain}
.dock-sig-meta{font:500 11px/1.3 system-ui,-apple-system,sans-serif;color:#475569}
.dock-sig-pad{border:1px solid #cbd5e1;border-radius:8px;background:#fff;cursor:crosshair;display:block;width:100%}

/* Threaded Comment Reply Style */
.dock-insp-card.resolved{opacity:.65}
.dock-insp-reply{font-size:12px;padding:5px 8px;border-left:2px solid var(--dk-blue);background:var(--dk-hover);border-radius:0 6px 6px 0}

/* Inline Tracked-Change Popover & Floating Table Bar */
.dock-tc-pop,.dock-tbl-bar{display:none;position:fixed;z-index:210;align-items:center;gap:5px;padding:5px 8px;border-radius:8px;background:#ffffff;border:1px solid #cbd5e1;box-shadow:0 8px 24px rgba(15,23,42,.18);font:500 12px/1.2 system-ui,-apple-system,sans-serif}
.dock-tc-pop.on,.dock-tbl-bar.on{display:flex}
.dock-tc-lbl{font-size:11.5px;color:#475569;padding:0 4px}
.dock-tbl-btn{border:1px solid #e2e8f0;background:#f8fafc;color:#0f172a;border-radius:5px;padding:3px 7px;font:500 11.5px/1.3 inherit;cursor:pointer}
.dock-tbl-btn:hover{background:#eff6ff;border-color:#93c5fd;color:#1d4ed8}

/* Slash Command Palette */
.dock-slash-pop{display:none;position:fixed;z-index:220;width:236px;padding:6px;border-radius:10px;background:#ffffff;border:1px solid #cbd5e1;box-shadow:0 12px 32px rgba(15,23,42,.20);flex-direction:column;gap:2px}
.dock-slash-pop.on{display:flex}
.dock-slash-title{font:600 10.5px/1.3 system-ui,sans-serif;text-transform:uppercase;letter-spacing:.06em;color:#64748b;padding:4px 8px}
.dock-slash-item{display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;color:#0f172a;padding:6px 8px;border-radius:6px;font:500 12.5px/1.3 system-ui,sans-serif;cursor:pointer;text-align:left}
.dock-slash-item:hover{background:#eff6ff;color:#1d4ed8}
.dock-slash-ic{width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;border-radius:5px;background:#f1f5f9;font-size:11.5px;font-weight:700;color:#334155}
@media print { .dock-table thead, .dock-table tr:first-child { break-inside: avoid; } .dock-inspector,.dock-ruler,.dock-floatbar,.dock-tc-pop,.dock-tbl-bar,.dock-slash-pop{display:none !important} }


/* === Microsoft Word (Office 365 / Fluent) Authentic Familiar Polish === */
.dock[data-dock-theme="modern"],
.dock:not([data-dock-theme="dark"]){
  --dk-blue:#185abd;--dk-blue-dark:#12458f;--dk-ink:#242424;--dk-muted:#5c5a58;
  --dk-line:#e1dfdd;--dk-wall:#e8e8e8;--dk-tray:#f3f2f1;--dk-surface:#ffffff;
  --dk-hover:#edebe9;--dk-active:#e5effa;
  background:var(--dk-wall);
}
/* Iconic Word Blue Title Bar (Light / Modern) */
.dock[data-dock-theme="modern"] .dock-titlebar,
.dock:not([data-dock-theme="dark"]) .dock-titlebar{
  background:linear-gradient(180deg,#1a61c7 0%,#185abd 100%);
  color:#ffffff;height:44px;padding:0 12px;gap:4px;border-bottom:0;
}
.dock-titlebar .dock-qat-sep{
  width:1px;height:18px;background:rgba(255,255,255,.24);margin:0 4px;flex:0 0 auto;
}
.dock[data-dock-theme="dark"] .dock-titlebar .dock-qat-sep{background:#334155}
.dock[data-dock-theme="modern"] .dock-appicon,
.dock:not([data-dock-theme="dark"]) .dock-appicon{
  width:26px;height:26px;border-radius:5px;background:rgba(255,255,255,.16);
  border:1px solid rgba(255,255,255,.28);color:#fff;font-weight:800;font-size:12px;
  box-shadow:0 1px 2px rgba(0,0,0,.16);display:inline-flex;align-items:center;justify-content:center;
}
.dock[data-dock-theme="modern"] .dock-docname,
.dock:not([data-dock-theme="dark"]) .dock-docname{
  color:#ffffff;font-weight:600;font-size:13px;letter-spacing:-0.01em;
  padding:3px 7px;border-radius:4px;max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.dock[data-dock-theme="modern"] .dock-docname:hover,
.dock:not([data-dock-theme="dark"]) .dock-docname:hover{background:rgba(255,255,255,.12)}
.dock[data-dock-theme="modern"] .dock-savehint,
.dock:not([data-dock-theme="dark"]) .dock-savehint{color:rgba(255,255,255,.84);font-size:11.5px;margin-right:4px}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-tbtn,
.dock[data-dock-theme="modern"] .dock-titlebar .dock-btn,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-tbtn,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-btn{
  color:rgba(255,255,255,.95);background:transparent;border-color:transparent;
  height:28px;border-radius:5px;font-size:12px;display:inline-flex;align-items:center;gap:5px;
}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-btn:disabled,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-btn:disabled{opacity:.52;color:rgba(255,255,255,.78)}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-tbtn:hover,
.dock[data-dock-theme="modern"] .dock-titlebar .dock-btn:hover:not(:disabled),
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-tbtn:hover,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-btn:hover:not(:disabled){
  background:rgba(255,255,255,.16);color:#ffffff;
}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-tbtn[aria-pressed="true"],
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-tbtn[aria-pressed="true"]{
  background:rgba(255,255,255,.24);color:#ffffff;box-shadow:inset 0 0 0 1px rgba(255,255,255,.38);
}
/* Compact icon-only titlebar utilities so header stays uncluttered like Word */
.dock-titlebar .dock-tb-ic{
  width:28px;min-width:28px;padding:0 !important;justify-content:center;
  font-size:0 !important;line-height:0;position:relative;gap:0 !important;
}
.dock-titlebar .dock-tb-ic::before{
  content:'';width:15px;height:15px;display:block;flex:0 0 auto;
  background-color:currentColor;
  -webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;
  -webkit-mask-position:center;mask-position:center;
  -webkit-mask-size:contain;mask-size:contain;
}
.dock-titlebar .dock-tb-ic.ic-outline::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' d='M2.5 4h11M2.5 8h8M2.5 12h10'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' d='M2.5 4h11M2.5 8h8M2.5 12h10'/%3E%3C/svg%3E");
}
.dock-titlebar .dock-tb-ic.ic-review::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round' d='M3 3h10v10H3zM5.5 6.5h5M5.5 9.5h3.5'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round' d='M3 3h10v10H3zM5.5 6.5h5M5.5 9.5h3.5'/%3E%3C/svg%3E");
}
.dock-titlebar .dock-tb-ic.ic-spell::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round' d='M2.5 9.5L5 3l2.5 6.5M3.3 7.5h3.4M7.5 12l2 2 4-4.5'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round' d='M2.5 9.5L5 3l2.5 6.5M3.3 7.5h3.4M7.5 12l2 2 4-4.5'/%3E%3C/svg%3E");
}
.dock-titlebar .dock-tb-ic.ic-trans::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.35' stroke-linecap='round' stroke-linejoin='round' d='M2.5 4.5h6M5.5 2.5v2M3.5 4.5c.4 2.4 2 4 4 4.8M7.5 4.5c-.5 2.3-2 4-4.5 5M9.5 13.5l2.2-6 2.3 6M10.2 11.5h3'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.35' stroke-linecap='round' stroke-linejoin='round' d='M2.5 4.5h6M5.5 2.5v2M3.5 4.5c.4 2.4 2 4 4 4.8M7.5 4.5c-.5 2.3-2 4-4.5 5M9.5 13.5l2.2-6 2.3 6M10.2 11.5h3'/%3E%3C/svg%3E");
}
.dock-titlebar .dock-tb-ic.ic-hist::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round' d='M3.2 5.2A5.5 5.5 0 1 1 2.7 9M3 2.8v2.8h2.8M8 5.2V8l2 1.3'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round' d='M3.2 5.2A5.5 5.5 0 1 1 2.7 9M3 2.8v2.8h2.8M8 5.2V8l2 1.3'/%3E%3C/svg%3E");
}
.dock-titlebar .dock-tb-ic.ic-settings::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='2.3' fill='none' stroke='%23000' stroke-width='1.4'/%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' d='M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='2.3' fill='none' stroke='%23000' stroke-width='1.4'/%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' d='M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1'/%3E%3C/svg%3E");
}
/* Word signature right-side pills: Comments, Editing ▾, Share ▾ (preserve exact textContent for tests!) */
.dock-titlebar .dock-comments-pill::before,
.dock-titlebar .dock-mode-pill::before,
.dock-titlebar .dock-share-cta::before,
.dock-titlebar .dock-theme-btn::before{
  content:'';width:14px;height:14px;display:inline-block;flex:0 0 auto;background-color:currentColor;
  -webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-position:center;mask-position:center;-webkit-mask-size:contain;mask-size:contain;
}
.dock-titlebar .dock-comments-pill::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linejoin='round' d='M2.5 3.5h11v7.5H7l-3 2.5V11H2.5z'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linejoin='round' d='M2.5 3.5h11v7.5H7l-3 2.5V11H2.5z'/%3E%3C/svg%3E");
}
.dock-titlebar .dock-mode-pill::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round' d='M11.2 2.8l2 2L5.5 12.5 3 13l.5-2.5z'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round' d='M11.2 2.8l2 2L5.5 12.5 3 13l.5-2.5z'/%3E%3C/svg%3E");
}
.dock-titlebar .dock-mode-pill::after,
.dock-titlebar .dock-share-cta::after{
  content:'▾';font-size:10px;opacity:.78;margin-left:1px;line-height:1;
}
.dock-titlebar .dock-share-cta::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.45' stroke-linecap='round' stroke-linejoin='round' d='M9.5 3L13.5 7l-4 4M13 7H7a4 4 0 0 0-4 4v1.5'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.45' stroke-linecap='round' stroke-linejoin='round' d='M9.5 3L13.5 7l-4 4M13 7H7a4 4 0 0 0-4 4v1.5'/%3E%3C/svg%3E");
}
.dock-titlebar .dock-theme-btn::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round' d='M12.5 9.8A5.2 5.2 0 1 1 6.2 3.5a4.2 4.2 0 0 0 6.3 6.3z'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' stroke-linejoin='round' d='M12.5 9.8A5.2 5.2 0 1 1 6.2 3.5a4.2 4.2 0 0 0 6.3 6.3z'/%3E%3C/svg%3E");
}
.dock[data-dock-theme="dark"] .dock-titlebar .dock-theme-btn::before{
  -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='3' fill='none' stroke='%23000' stroke-width='1.4'/%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' d='M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1'/%3E%3C/svg%3E");
  mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='3' fill='none' stroke='%23000' stroke-width='1.4'/%3E%3Cpath fill='none' stroke='%23000' stroke-width='1.4' stroke-linecap='round' d='M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1'/%3E%3C/svg%3E");
}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-chatbtn,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-chatbtn{
  background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.26);
  padding:0 10px;border-radius:999px;font-weight:600;
}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-chatbtn:hover,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-chatbtn:hover{
  background:rgba(255,255,255,.24);
}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-share-cta,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-share-cta{
  background:#ffffff;color:#185abd;font-weight:600;padding:0 11px;border-radius:5px;
  box-shadow:0 1px 3px rgba(0,0,0,.16);
}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-share-cta:hover,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-share-cta:hover{
  background:#eff6ff;color:#12458f;
}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-comments-pill,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-comments-pill{
  background:rgba(255,255,255,.10);border:1px solid rgba(255,255,255,.20);padding:0 9px;
}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-mode-pill,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-mode-pill{
  background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.24);padding:0 9px;
}
/* Centered Word Tell-Me Search box with magnifying glass icon */
.dock[data-dock-theme="modern"] .dock-titlebar .dock-search,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-search{
  background-color:rgba(255,255,255,.18);
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 16 16' fill='none' stroke='rgba(255,255,255,0.88)' stroke-width='1.6' stroke-linecap='round'%3E%3Ccircle cx='7' cy='7' r='4.5'/%3E%3Cpath d='M10.5 10.5L14 14'/%3E%3C/svg%3E");
  background-repeat:no-repeat;background-position:10px center;background-size:13px 13px;
  border:1px solid rgba(255,255,255,.28);
  color:#ffffff;border-radius:6px;height:29px;padding:0 10px 0 30px;width:270px;min-width:170px;max-width:340px;
  transition:background-color .14s ease,color .14s ease,box-shadow .14s ease;
}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-search::placeholder,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-search::placeholder{color:rgba(255,255,255,.86)}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-search:focus,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-search:focus{
  background-color:#ffffff;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 16 16' fill='none' stroke='%23605e5c' stroke-width='1.6' stroke-linecap='round'%3E%3Ccircle cx='7' cy='7' r='4.5'/%3E%3Cpath d='M10.5 10.5L14 14'/%3E%3C/svg%3E");
  color:#242424;border-color:#ffffff;box-shadow:0 2px 10px rgba(0,0,0,.20);outline:none;
}
.dock[data-dock-theme="modern"] .dock-titlebar .dock-search:focus::placeholder,
.dock:not([data-dock-theme="dark"]) .dock-titlebar .dock-search:focus::placeholder{color:#605e5c}
.dock[data-dock-theme="modern"] .dock-avatar,
.dock:not([data-dock-theme="dark"]) .dock-avatar{
  background:rgba(255,255,255,.22);border:1.5px solid rgba(255,255,255,.55);color:#ffffff;
}

/* Update Notification Pill in Titlebar (True Pill + Crisp SVG Arrow, No Emoji) */
.dock-update-pill{
  display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 11px !important;margin:0 4px;
  border-radius:9999px !important;border:1px solid rgba(245,158,11,.65) !important;
  background:linear-gradient(180deg,#fef3c7 0%,#fde68a 100%) !important;
  color:#78350f !important;font-weight:700;font-size:11.5px !important;cursor:pointer;
  box-shadow:0 1px 4px rgba(0,0,0,.18);white-space:nowrap;flex-shrink:0;
}
.dock-update-pill:hover{background:#fcd34d !important;color:#451a03 !important}
.dock-update-pill svg{width:12px;height:12px;flex:0 0 auto;stroke:currentColor}
.dock-update-modal .card{padding:18px 20px;border-radius:10px;border:1px solid #e2e8f0}
.dock-update-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px}
.dock-update-head h3{margin:0;font-size:15.5px;font-weight:700}
.dock-update-x{border:0;background:transparent;color:#64748b;width:26px;height:26px;margin-right:-6px;border-radius:6px;font-size:16px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.dock-update-x:hover{background:#f1f5f9;color:#0f172a}
.dock-update-steps{display:flex;flex-direction:column;gap:9px;margin:12px 0 14px;padding:12px 14px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0}
.dock-update-step{display:flex;align-items:flex-start;gap:10px;font-size:12.5px;line-height:1.4;color:#1e293b}
.dock-update-step .st-ic{width:18px;height:18px;margin-top:1px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:#475569;background:#e2e8f0;border:1px solid #cbd5e1;flex:0 0 auto}
.dock-update-step.done .st-ic{color:#ffffff;background:#16a34a;border-color:#16a34a}
.dock-update-step.run .st-ic{color:#ffffff;background:#185abd;border-color:#185abd}
.dock-update-step.fail .st-ic{color:#ffffff;background:#dc2626;border-color:#dc2626}
.dock-update-modal .row{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:14px}
.dock-update-modal .row button{height:32px;padding:0 14px;border-radius:6px;border:1px solid #cbd5e1;background:#ffffff;color:#1e293b;font:600 12.5px/1 inherit;cursor:pointer;transition:background .12s,border-color .12s}
.dock-update-modal .row button:hover:not(:disabled){background:#f1f5f9;border-color:#94a3b8}
.dock-update-modal .row button.primary{background:#185abd;border-color:#185abd;color:#ffffff;box-shadow:0 1px 2px rgba(24,90,189,.25)}
.dock-update-modal .row button.primary:hover:not(:disabled){background:#12458f;border-color:#12458f}
.dock-update-modal .row button:disabled{opacity:.55;cursor:default}
.dock[data-dock-theme="dark"] .dock-update-modal .card{border-color:#334155}
.dock[data-dock-theme="dark"] .dock-update-x{color:#94a3b8}
.dock[data-dock-theme="dark"] .dock-update-x:hover{background:#1e293b;color:#f8fafc}
.dock[data-dock-theme="dark"] .dock-update-steps{background:#111827;border-color:#334155}
.dock[data-dock-theme="dark"] .dock-update-step{color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-update-step .st-ic{background:#334155;border-color:#475569;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-update-modal .row button{background:#1e293b;border-color:#475569;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-update-modal .row button:hover:not(:disabled){background:#334155}
.dock[data-dock-theme="dark"] .dock-update-modal .row button.primary{background:#2563eb;border-color:#2563eb;color:#ffffff}

/* Fluent Warm Gray Tab Strip + Floating White Ribbon Card (Office 365 style) */
.dock[data-dock-theme="modern"] .dock-tabs,
.dock:not([data-dock-theme="dark"]) .dock-tabs{
  background:var(--dk-tray,#f3f2f1);border-bottom:0;padding:4px 12px 0;gap:2px;
}
.dock[data-dock-theme="modern"] .dock-tab,
.dock:not([data-dock-theme="dark"]) .dock-tab{
  color:#323130;font-size:12.5px;padding:5px 12px 7px;border-radius:5px 5px 0 0;
}
.dock[data-dock-theme="modern"] .dock-tab:hover,
.dock:not([data-dock-theme="dark"]) .dock-tab:hover{background:rgba(0,0,0,.05)}
.dock[data-dock-theme="modern"] .dock-tab[aria-selected="true"],
.dock:not([data-dock-theme="dark"]) .dock-tab[aria-selected="true"]{
  color:#185abd;font-weight:600;background:transparent;
}
.dock[data-dock-theme="modern"] .dock-tab[aria-selected="true"]::after,
.dock:not([data-dock-theme="dark"]) .dock-tab[aria-selected="true"]::after{
  left:10px;right:10px;bottom:0;height:2.5px;background:#185abd;border-radius:2px;
}
.dock[data-dock-theme="modern"] .dock-tab.file,
.dock:not([data-dock-theme="dark"]) .dock-tab.file{
  background:#185abd;color:#ffffff;border-radius:4px;padding:4px 13px 5px;margin-bottom:3px;font-weight:600;
}
.dock[data-dock-theme="modern"] .dock-tab.file:hover,
.dock:not([data-dock-theme="dark"]) .dock-tab.file:hover{background:#12458f}

/* Floating Ribbon Card container — clean zero-scrollbar fit */
.dock-ribbon-tray{
  background:var(--dk-tray,#f3f2f1);padding:2px 10px 7px;border-bottom:1px solid var(--dk-line);
  flex:0 0 auto;position:relative;
}
.dock[data-dock-theme="modern"] .dock-ribbon,
.dock:not([data-dock-theme="dark"]) .dock-ribbon{
  background:#ffffff;border:1px solid #e1dfdd;border-radius:8px;
  box-shadow:0 1px 2px rgba(0,0,0,.06),0 3px 10px rgba(0,0,0,.04);
  padding:5px 32px 2px 8px;scrollbar-width:none;
}
.dock-ribbon::-webkit-scrollbar{height:0;display:none}
.dock-panel.on{width:100%}
.dock-group{padding:0 8px}
.dock-group.dock-g-styles{flex:0 1 470px;min-width:220px;max-width:470px;overflow:hidden}
.dock.dock-ribbon-collapsed .dock-ribbon-tray{padding:0;border-bottom:1px solid var(--dk-line)}
.dock.dock-ribbon-collapsed .dock-ribbon{display:none}
.dock-ribbon-collapse{
  position:absolute;right:16px;bottom:11px;width:22px;height:22px;border:0;border-radius:4px;
  background:transparent;color:var(--dk-muted);cursor:pointer;display:inline-flex;
  align-items:center;justify-content:center;font-size:12px;z-index:5;
}
.dock-ribbon-collapse:hover{background:var(--dk-hover);color:var(--dk-ink)}
.dock.dock-ribbon-collapsed .dock-ribbon-collapse{position:static;margin-left:auto;margin-bottom:3px}

/* Fluent Custom Select Arrows (Replace Ugly Native Browser Arrows) */
.dock-select{
  -webkit-appearance:none;-moz-appearance:none;appearance:none;
  padding:0 22px 0 8px !important;border-radius:4px;height:25px;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 12 12' fill='none' stroke='%23605e5c' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5'/%3E%3C/svg%3E");
  background-repeat:no-repeat;background-position:right 6px center;background-size:10px 10px;
}
.dock[data-dock-theme="dark"] .dock-select{
  background-color:#0f172a;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 12 12' fill='none' stroke='%23cbd5e1' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5'/%3E%3C/svg%3E");
  background-repeat:no-repeat;background-position:right 6px center;background-size:10px 10px;
}
.dock-select.font{width:124px}
.dock-select.size{width:52px}

/* Word Clipboard: Tall Stacked Paste ▾ + Neat Labeled Cut/Copy/Format Painter */
.dock-clip-wrap{display:flex;align-items:stretch;gap:3px}
.dock-btn.dock-paste-big{
  flex-direction:column;height:54px;min-width:50px;padding:4px 7px;gap:2px;border-radius:5px;
}
.dock-btn.dock-paste-big svg{width:20px;height:20px;color:var(--dk-blue)}
.dock-btn.dock-paste-big .lbl{font-size:11px;font-weight:500;line-height:1.1}
.dock-btn.dock-paste-big .lbl::after{content:' ▾';font-size:8.5px;opacity:.65}
.dock-clip-stack{display:flex;flex-direction:column;justify-content:center;gap:1px}
.dock-clip-stack .dock-btn{height:18px;justify-content:flex-start;padding:0 5px;gap:5px;font-size:11px;min-width:68px}
.dock-clip-stack .dock-btn svg{width:13px;height:13px;flex:0 0 auto}

/* Word Font Color, Highlight & Split Carets */
.dock-font-color-ic{display:inline-flex;flex-direction:column;align-items:center;line-height:1;font-weight:700;font-size:12.5px;gap:1px}
.dock-font-color-ic .dock-swatch{width:13px;height:3px;margin:0;border-radius:1px}
.dock-btn.has-caret{padding-right:4px;gap:2px}
.dock-btn.has-caret::after{content:'▾';font-size:8.5px;opacity:.68;line-height:1}
.dock-btn.dock-pilcrow{font-family:Georgia,serif;font-weight:700;font-size:13.5px}

/* Word WYSIWYG Styles Gallery + Right Vertical Scroll/More Control Strip */
.dock-styles-shell{display:flex;align-items:stretch;width:100%;min-width:0;border:1px solid #e1dfdd;border-radius:6px;background:#faf9f8;overflow:hidden}
.dock-stylewrap{
  display:flex !important;flex-wrap:nowrap;align-items:center;gap:4px;
  padding:3px 5px;flex:1 1 auto;min-width:0;overflow-x:auto;scrollbar-width:none;border:0;background:transparent;
}
.dock-stylewrap::-webkit-scrollbar{display:none}
.dock-styles-nav{
  display:flex;flex-direction:column;border-left:1px solid #e1dfdd;background:#f3f2f1;width:18px;flex:0 0 18px;
}
.dock-styles-nav button{
  flex:1;border:0;background:transparent;color:#605e5c;cursor:pointer;padding:0;
  font-size:8px;line-height:1;display:flex;align-items:center;justify-content:center;
}
.dock-styles-nav button:hover{background:#e1dfdd;color:#242424}
.dock-styles-nav button + button{border-top:1px solid #e1dfdd}
.dock-stylechip{
  display:inline-flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;
  min-width:60px;height:46px;padding:3px 6px;border:1px solid #edebe9;border-radius:4px;
  background:#ffffff;color:#605e5c;font-size:9.5px;font-weight:400;line-height:1.15;
  cursor:pointer;flex:0 0 auto;text-align:center;white-space:nowrap;
  box-shadow:0 1px 1px rgba(0,0,0,.04);transition:border-color .12s ease,background .12s ease;
}
.dock-stylechip:hover{border-color:#185abd;background:#f0f6ff}
.dock-stylechip.active{border-color:#185abd !important;background:#e8f1fc !important;box-shadow:inset 0 0 0 1px #185abd}
.dock-stylechip::before{content:"AaBbCc";display:block;font-size:13px;line-height:1.12;font-weight:400;color:#242424;white-space:nowrap}
.dock-stylechip.h1,.dock-stylechip.h2,.dock-stylechip.h3,.dock-stylechip.title,.dock-stylechip.sub{font-size:9.5px;font-weight:400;color:#605e5c}
.dock-stylechip.h1::before{font-size:15px;font-weight:700;color:#2f5496}
.dock-stylechip.h2::before{font-size:13.5px;font-weight:600;color:#2f5496}
.dock-stylechip.h3::before{font-size:12px;font-weight:600;color:#1f3864}
.dock-stylechip.title::before{font-size:16px;font-weight:700;color:#1f3864;letter-spacing:-0.02em}
.dock-stylechip.sub::before{font-size:12px;font-style:italic;color:#595959}

/* Word Editing Group: Stacked Icon + Readable Label */
.dock-edit-stack{display:flex;flex-direction:column;justify-content:center;gap:1px}
.dock-edit-stack .dock-btn{height:18px;justify-content:flex-start;padding:0 6px;gap:5px;font-size:11px;min-width:72px}
.dock-edit-stack .dock-btn svg{width:13px;height:13px;flex-shrink:0}

/* Main Editor Column: Ruler sits directly above Paper Canvas (never floats over AI Chat!) */
.dock-maincol{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;overflow:hidden;position:relative}

/* Authentic Microsoft Word Horizontal Ruler */
.dock-ruler{
  display:flex;align-items:center;justify-content:center;height:25px;flex:0 0 25px;
  background:var(--dk-tray,#f3f2f1);border-bottom:1px solid #d2d0ce;position:relative;overflow:hidden;user-select:none;
}
.dock-ruler-tabbox{
  position:absolute;left:8px;top:3px;width:18px;height:18px;border:1px solid #c8c6c4;border-radius:2px;
  background:#ffffff;color:#323130;display:inline-flex;align-items:center;justify-content:center;
  font-size:11px;font-weight:700;cursor:default;z-index:4;box-shadow:0 1px 1px rgba(0,0,0,.04);
}
.dock-ruler-track{
  position:relative;height:17px;background:#d2d0ce;border-radius:1px;overflow:visible;
  box-shadow:inset 0 1px 0 rgba(0,0,0,.06);
}
.dock-ruler-active{
  position:absolute;top:0;bottom:0;background:#ffffff;border-left:1px solid #b3b0ad;border-right:1px solid #b3b0ad;
}
.dock-ruler-tick{
  position:absolute;top:0;bottom:0;transform:translateX(-50%);pointer-events:none;z-index:2;
}
.dock-ruler-tick.major{
  font:500 9.5px/17px "Segoe UI",system-ui,-apple-system,sans-serif;color:#484644;
}
.dock-ruler-tick.major::after{display:none}
.dock-ruler-tick.half{width:1px;top:5px;bottom:5px;background:#8a8886}
.dock-ruler-tick.quarter{width:1px;top:7px;bottom:7px;background:#a19f9d}
.dock-ruler-tick.in-margin.major{color:#605e5c}
/* Authentic Word Pentagon/Triangle Indent Handles */
.dock-ruler-handle{
  position:absolute;top:-3px;bottom:-3px;width:13px;cursor:ew-resize;background:transparent !important;z-index:5;
  display:flex;align-items:center;justify-content:center;
}
.dock-ruler-handle.left{left:-6.5px}
.dock-ruler-handle.right{right:-6.5px}
.dock-ruler-handle svg{width:11px;height:22px;display:block;filter:drop-shadow(0 1px 1px rgba(0,0,0,.18))}
.dock-ruler-handle:hover svg path,.dock-ruler-handle:hover svg rect{fill:#185abd;stroke:#0f3d85}

/* Realistic Word Paper Canvas & Shadow */
.dock[data-dock-theme="modern"] .dock-canvas,
.dock:not([data-dock-theme="dark"]) .dock-canvas{background:#e8e8e8;padding:20px 24px 36px}
.dock[data-dock-theme="modern"] .dock-page,
.dock:not([data-dock-theme="dark"]) .dock-page{
  background:#ffffff;border-radius:1px;
  box-shadow:0 1px 2px rgba(0,0,0,.09),0 6px 22px rgba(0,0,0,.10),0 0 0 1px rgba(0,0,0,.06);
}
/* Show/Hide Paragraph Marks (Word ¶ toggle) */
.dock.show-marks .dock-p::after{
  content:'¶';color:#185abd;opacity:.48;font-weight:400;font-style:normal;font-size:10pt;margin-left:2px;pointer-events:none;
}
/* Perfectly Aligned Outer Left-Margin Track Changes Revision Bar (uses ::before so ¶ can use ::after!) */
.dock-p:has(.dock-ins),.dock-p:has(.dock-del){position:relative}
.dock-p:has(.dock-ins)::before,.dock-p:has(.dock-del)::before{
  content:'';position:absolute;left:var(--dk-rev-x,-22px);top:2px;bottom:2px;width:2.5px;border-radius:2px;background:#c42b1c;pointer-events:none;
}
/* Refined Word Modern-Markup Track Changes (less blocky than code diff) */
.dock-ins{background:rgba(34,197,94,.12);color:#14532d;padding:0 1px;border-radius:2px;text-decoration:underline;text-decoration-color:#16a34a;text-underline-offset:2px}
.dock-del{background:rgba(239,68,68,.10);color:#991b1b;padding:0 1px;margin-right:2px;border-radius:2px;text-decoration:line-through;text-decoration-color:#dc2626}

/* Word Status Bar + View Switchers + Sleek Fluent Zoom Slider */
.dock[data-dock-theme="modern"] .dock-statusbar,
.dock:not([data-dock-theme="dark"]) .dock-statusbar{
  background:var(--dk-tray,#f3f2f1);border-top:1px solid #d2d0ce;height:28px;color:#323130;font-size:11.5px;gap:6px;padding:0 12px;
}
.dock-statusbar .item{padding:2px 6px;border-radius:4px;transition:background .12s ease;display:inline-flex;align-items:center;gap:4px}
.dock-statusbar .item:hover{background:rgba(0,0,0,.06)}
.dock-proof-ok{color:#185abd;font-weight:700;font-size:11px;display:inline-flex;align-items:center}
.dock-views{display:inline-flex;align-items:center;gap:2px;margin-right:8px;padding-right:10px;border-right:1px solid var(--dk-line)}
.dock-view-btn{
  border:0;background:transparent;color:var(--dk-muted);width:26px;height:22px;border-radius:4px;
  display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;
}
.dock-view-btn:hover{background:var(--dk-hover);color:var(--dk-ink)}
.dock-view-btn[aria-pressed="true"]{background:var(--dk-active);color:var(--dk-blue);box-shadow:inset 0 -2px 0 var(--dk-blue)}
.dock-darkpage-btn{
  display:none;border:0;background:transparent;color:#cbd5e1;height:22px;padding:0 7px;border-radius:4px;
  font:500 11px/1 inherit;cursor:pointer;align-items:center;gap:4px;margin-right:6px;
}
.dock[data-dock-theme="dark"] .dock-darkpage-btn{display:inline-flex}
.dock-darkpage-btn:hover{background:rgba(255,255,255,.10);color:#ffffff}
.dock-darkpage-btn[aria-pressed="true"]{background:rgba(96,165,250,.20);color:#93c5fd}

/* Custom Sleek Fluent Zoom Slider (No Chunky Native Blue Track!) */
.dock-zoom{position:relative;gap:5px}
.dock-zoom .dock-btn.sq{width:20px;height:20px;min-width:20px;border-radius:4px;font-size:13px;padding:0;color:var(--dk-muted)}
.dock-zoom input[type=range]{
  -webkit-appearance:none;appearance:none;width:104px;height:16px;background:transparent;cursor:pointer;margin:0;
}
.dock-zoom input[type=range]::-webkit-slider-runnable-track{
  height:2px;border-radius:2px;
  background:linear-gradient(90deg,#a19f9d 0%,#a19f9d 49%,#605e5c 50%,#a19f9d 51%,#a19f9d 100%);
}
.dock-zoom input[type=range]::-webkit-slider-thumb{
  -webkit-appearance:none;appearance:none;width:11px;height:11px;border-radius:50%;
  background:#ffffff;border:1.5px solid #605e5c;margin-top:-4.5px;box-shadow:0 1px 2px rgba(0,0,0,.18);
  transition:transform .1s ease,border-color .12s ease;
}
.dock-zoom input[type=range]:hover::-webkit-slider-thumb{border-color:#185abd;transform:scale(1.12)}
.dock-zoom input[type=range]::-moz-range-track{height:2px;border-radius:2px;background:#a19f9d}
.dock-zoom input[type=range]::-moz-range-thumb{width:11px;height:11px;border-radius:50%;background:#ffffff;border:1.5px solid #605e5c}

/* View Modes: Read Mode & Web Layout */
.dock[data-dock-view="read"] .dock-tabs,
.dock[data-dock-view="read"] .dock-ribbon-tray,
.dock[data-dock-view="read"] .dock-ruler{display:none}
.dock[data-dock-view="read"] .dock-canvas{padding:24px 32px 40px}
.dock[data-dock-view="web"] .dock-ruler{display:none}
.dock[data-dock-view="web"] .dock-page{width:min(100%,1120px) !important;min-height:auto !important;box-shadow:none !important;border:1px solid var(--dk-line)}
.dock[data-dock-view="web"] .dock-pagebody{padding:24px 36px !important}

/* Dark Mode: WCAG AA Contrast + Surface Harmony + Optional Dark Paper Mode */
.dock[data-dock-theme="dark"] .dock-titlebar{height:44px;padding:0 12px;gap:4px;background:#0f172a;border-bottom:1px solid #1e293b}
.dock[data-dock-theme="dark"] .dock-titlebar .dock-btn:disabled{opacity:.52;color:#94a3b8}
.dock[data-dock-theme="dark"] .dock-titlebar .dock-search{
  background-color:#1e293b;
  background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 16 16' fill='none' stroke='%23cbd5e1' stroke-width='1.6' stroke-linecap='round'%3E%3Ccircle cx='7' cy='7' r='4.5'/%3E%3Cpath d='M10.5 10.5L14 14'/%3E%3C/svg%3E");
  background-repeat:no-repeat;background-position:10px center;background-size:13px 13px;
  border:1px solid #475569;color:#f1f5f9;border-radius:6px;height:29px;padding:0 10px 0 30px;width:270px;min-width:170px;max-width:340px;
}
.dock[data-dock-theme="dark"] .dock-titlebar .dock-search::placeholder{color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-ribbon-tray{background:#0f172a;border-bottom-color:#1e293b}
.dock[data-dock-theme="dark"] .dock-ribbon{background:#1e293b;border:1px solid #334155;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.30);padding:5px 32px 2px 8px;scrollbar-width:none}
.dock[data-dock-theme="dark"] .dock-glabel{color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-group{border-right-color:#334155}
.dock[data-dock-theme="dark"] .dock-styles-shell{background:#0f172a;border-color:#334155}
.dock[data-dock-theme="dark"] .dock-styles-nav{background:#1e293b;border-left-color:#334155}
.dock[data-dock-theme="dark"] .dock-styles-nav button{color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-styles-nav button + button{border-top-color:#334155}
.dock[data-dock-theme="dark"] .dock-styles-nav button:hover{background:#334155;color:#ffffff}
.dock[data-dock-theme="dark"] .dock-stylechip,.dock[data-dock-theme="dark"] .dock-stylechip.h1,.dock[data-dock-theme="dark"] .dock-stylechip.h2,.dock[data-dock-theme="dark"] .dock-stylechip.h3,.dock[data-dock-theme="dark"] .dock-stylechip.title,.dock[data-dock-theme="dark"] .dock-stylechip.sub{background:#1e293b;border-color:#334155;color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-stylechip::before{color:#f8fafc}
.dock[data-dock-theme="dark"] .dock-stylechip.h1::before,.dock[data-dock-theme="dark"] .dock-stylechip.h2::before,.dock[data-dock-theme="dark"] .dock-stylechip.h3::before,.dock[data-dock-theme="dark"] .dock-stylechip.title::before{color:#93c5fd}
.dock[data-dock-theme="dark"] .dock-stylechip.sub::before{color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-stylechip:hover{border-color:#60a5fa;background:#1e3a5f}
.dock[data-dock-theme="dark"] .dock-stylechip.active{border-color:#60a5fa !important;background:#1e3a5f !important;box-shadow:inset 0 0 0 1px #60a5fa}
.dock[data-dock-theme="dark"] .dock-titlebar .dock-share-cta{background:#2563eb;color:#ffffff;font-weight:600;padding:0 11px;border-radius:5px}
.dock[data-dock-theme="dark"] .dock-titlebar .dock-share-cta:hover{background:#1d4ed8}
.dock[data-dock-theme="dark"] .dock-titlebar .dock-mode-pill{background:#1e293b;border:1px solid #334155;padding:0 9px}
.dock[data-dock-theme="dark"] .dock-statusbar .item:hover{background:rgba(255,255,255,.08)}
.dock[data-dock-theme="dark"] .dock-btn.dock-paste-big svg{color:#60a5fa}
.dock[data-dock-theme="dark"] .dock-ruler{background:#0b1220;border-bottom-color:#334155}
.dock[data-dock-theme="dark"] .dock-ruler-tabbox{background:#1e293b;border-color:#475569;color:#f1f5f9}
.dock[data-dock-theme="dark"] .dock-ruler-track{background:#131c2e;box-shadow:inset 0 0 0 1px #334155}
.dock[data-dock-theme="dark"] .dock-ruler-active{background:#253349;border-color:#64748b}
.dock[data-dock-theme="dark"] .dock-ruler-tick.major{color:#f8fafc}
.dock[data-dock-theme="dark"] .dock-ruler-tick.in-margin.major{color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-ruler-tick.half{background:#94a3b8}
.dock[data-dock-theme="dark"] .dock-ruler-tick.quarter{background:#64748b}
.dock[data-dock-theme="dark"] .dock-zoom input[type=range]::-webkit-slider-runnable-track{background:#475569}
.dock[data-dock-theme="dark"] .dock-zoom input[type=range]::-webkit-slider-thumb{background:#e2e8f0;border-color:#94a3b8}
.dock[data-dock-theme="dark"] .dock-page{box-shadow:0 0 0 1px rgba(148,163,184,.28),0 14px 40px rgba(0,0,0,.55)}
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-page{background:#1a2234;color:#f1f5f9;color-scheme:dark;box-shadow:0 0 0 1px #334155,0 14px 40px rgba(0,0,0,.55)}
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody,
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p{color:#e2e8f0 !important}
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p span:not(.dock-ins):not(.dock-del):not(.dock-findmark):not(.dock-fnmark):not(.dock-cmark){color:#e2e8f0 !important}
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p[data-style="Title"],
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p[data-style="Title"] span:not(.dock-ins):not(.dock-del),
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p[data-style="Heading1"],
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p[data-style="Heading1"] span:not(.dock-ins):not(.dock-del),
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p[data-style="Heading2"],
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p[data-style="Heading2"] span:not(.dock-ins):not(.dock-del),
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p[data-style="Heading3"],
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p[data-style="Heading3"] span:not(.dock-ins):not(.dock-del){color:#93c5fd !important}
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p[data-style="Subtitle"],
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-pagebody .dock-p[data-style="Subtitle"] span:not(.dock-ins):not(.dock-del){color:#cbd5e1 !important}
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-listmark{color:#cbd5e1 !important}
.dock[data-dock-theme="dark"][data-dock-darkpage="1"].show-marks .dock-p::after{color:#93c5fd;opacity:.85}
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-ins{background:rgba(34,197,94,.22);color:#86efac !important}
.dock[data-dock-theme="dark"][data-dock-darkpage="1"] .dock-del{background:rgba(239,68,68,.15);color:#fecaca !important}
/* Harmonized Dark Mode AI Chat Surface & WCAG AA Contrast */
.dock[data-dock-theme="dark"] .dock-chat{background:#0f172a;border-left-color:#334155;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-chat-head,.dock[data-dock-theme="dark"] .dock-chat-verify,.dock[data-dock-theme="dark"] .dock-chat-input{background:#0f172a;border-color:#1e293b}
.dock[data-dock-theme="dark"] .dock-chat-msgs{background:#0f172a}
.dock[data-dock-theme="dark"] .dock-chat-msg.sys{color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-chat-agent-pill{background:#1e293b;border-color:#334155;color:#f8fafc}
.dock[data-dock-theme="dark"] .dock-chat-tools-pill{background:#1e293b;border-color:#475569;color:#e2e8f0}
.dock[data-dock-theme="dark"] .dock-chat-composer{background:#1e293b;border-color:#334155}
.dock[data-dock-theme="dark"] .dock-chat-composer:focus-within{background:#1e293b;border-color:#60a5fa}
.dock[data-dock-theme="dark"] .dock-chat-input input.dock-chat-in::placeholder{color:#94a3b8}
.dock[data-dock-theme="dark"] .dock-chat-plus,.dock[data-dock-theme="dark"] .dock-chat-meta-btn{color:#cbd5e1}
.dock[data-dock-theme="dark"] .dock-chat-input button.dock-chat-send{background:#334155;color:#cbd5e1}
`;
    var s = document.createElement('style');
    s.id = 'dock-style';
    s.textContent = css;
    document.head.appendChild(s);
  }

  // --- helpers --------------------------------------------------------------

  function h(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function dispatch(el, name, detail) {
    el.dispatchEvent(new CustomEvent(name, { bubbles: true, detail: detail || {} }));
  }

  function highlightCss(name) {
    var map = {
      yellow: '#fff2a8', green: '#c8f5c8', cyan: '#c8f2f2', magenta: '#f8c8f0',
      red: '#ffc8c8', blue: '#c8dcff', darkBlue: '#a8b8f0', darkRed: '#f0a8a8',
      darkGreen: '#a8e0a8', darkYellow: '#e8d878', gray25: '#e8e8e8', gray50: '#c0c0c0',
    };
    if (!name || name === 'none') return '';
    if (name.charAt(0) === '#') return name;
    return map[name] || '#fff2a8';
  }

  // --- editor ---------------------------------------------------------------

  function mount(target, options) {
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el || el.nodeType !== 1) throw new Error('DockAnything: target not found: ' + target);
    if (el.__dock) return el.__dock;
    injectCss();

    var d = el.dataset;
    var cfg = Object.assign({
      src: d.src || null,
      saveUrl: d.saveUrl || null,
      chatUrl: d.chatUrl || '/api/v1/chat',
      importUrl: d.importUrl || '/api/v1/import',
      settingsUrl: d.settingsUrl || '/api/v1/settings/ai',
      templatesUrl: d.templatesUrl || '/api/v1/templates',
      updateUrl: d.updateUrl === '0' ? false : (d.updateUrl || '/api/v1/update'),
      locale: d.locale || 'en',
      fileName: d.fileName || 'document.docx',
      userName: d.userName || 'DockAnything User',
      document: null,
      documentMode: d.mode || null,
      mode: d.mode || null,
      theme: d.theme || 'modern',
      accentColor: d.accent || null,
      ruler: d.ruler !== '0',
      trackChanges: d.track === '1',
      commentsApi: d.commentsApi || null,
      docId: d.docId || null,
      standalone: d.standalone === '1' || d.standalone === 'true',
    }, options || {});
    if (cfg.document && typeof cfg.document === 'string' && !cfg.src) cfg.src = cfg.document;
    var t = I18N[cfg.locale] || I18N.en;

    el.classList.add('dock');
    el.setAttribute('data-dock-theme', cfg.theme || 'modern');
    if (cfg.accentColor) el.style.setProperty('--dk-blue', cfg.accentColor);
    el.innerHTML = '';
    el.setAttribute('data-dock-state', 'loading');
    el.tabIndex = 0;

    // --- shell ------------------------------------------------------------
    var titlebar = h('div', 'dock-titlebar');
    var appicon = h('div', 'dock-appicon', '');
    appicon.innerHTML = '<svg width="16" height="16" viewBox="0 0 18 18" fill="none"><rect x="1.5" y="2" width="15" height="14" rx="2.5" fill="rgba(255,255,255,0.22)" stroke="currentColor" stroke-width="1.3"/><path d="M5.2 5.8h3.4c2.1 0 3.6 1.3 3.6 3.2s-1.5 3.2-3.6 3.2H5.2V5.8Z" fill="currentColor" opacity=".95"/><path d="M6.8 7.3v3.4h1.6c1.2 0 2-.7 2-1.7s-.8-1.7-2-1.7H6.8Z" fill="#185abd"/></svg>';
    var docname = h('span', 'dock-docname', cfg.fileName.replace(/\.docx$/i, ''));
    var savehint = h('span', 'dock-savehint', '');
    var spacer1 = h('div', 'spacer');
    // A real search field: typing opens Find and jumps live, Enter goes to the
    // next match, Escape closes the dialog.
    var search = document.createElement('input');
    search.type = 'search';
    search.className = 'dock-search';
    search.placeholder = t.search;
    search.setAttribute('aria-label', t.search);
    search.setAttribute('autocomplete', 'off');
    function searchJump() {
      if (typeof findIn === 'undefined' || !findIn) return;
      findIn.value = search.value;
      try { findIn.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) { /* older browsers */ }
      if (search.value && typeof goToMatch === 'function') goToMatch(1);
    }
    search.addEventListener('focus', function () { openFind(); });
    search.addEventListener('click', function () { openFind(); });
    search.addEventListener('input', function () { openFind(); searchJump(); });
    search.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.preventDefault) e.preventDefault();
        if (!search.value) openFind(); else searchJump();
      } else if (e.key === 'Escape') {
        if (typeof closeFind === 'function') closeFind();
        search.blur();
      }
    });
    var commentsBtn = h('button', 'dock-tbtn dock-comments-pill', t.comments);
    commentsBtn.title = t.comments;
    var outlineBtn = h('button', 'dock-tbtn dock-tb-ic ic-outline', t.outline);
    outlineBtn.title = t.outline;
    var outlinePop = popover(function (pop) {
      var list = h('div', 'dock-menu dock-outline');
      var heads = (state.doc ? state.doc.blocks : []).filter(function (b) {
        if (b.type !== 'paragraph') return false;
        if (/^Heading[1-3]$/.test(b.style || '') || b.style === 'Title') return true;
        // Documents typed without styles still deserve an outline: short lines
        // that read like headings (ALL CAPS, Title Case, or bold runs).
        var text = (b.runs || []).map(function (r) { return r.text || ''; }).join('').trim();
        if (!text || text.length > 80 || /[.!?]$/.test(text)) return false;
        var words = text.split(/\s+/).length;
        var caps = text === text.toUpperCase() && /[A-Z]/.test(text) && words <= 8;
        var title = words <= 10 && /^[A-Z]/.test(text) && !/:/.test(text);
        var bold = (b.runs || []).some(function (r) { return r.fmt && r.fmt.b; });
        return caps || bold || title;
      });
      if (!heads.length) {
        var empty = h('div', null, 'Belum ada Heading 1-3');
        empty.style.cssText = 'padding:7px 9px;font-size:12.5px;color:var(--dk-muted)';
        list.appendChild(empty);
      }
      heads.forEach(function (b) {
        var lvl = b.style === 'Title' ? 1 : (Number((b.style || 'Heading1').slice(-1)) || 1);
        var text = (b.runs || []).map(function (r) { return r.text || ''; }).join('') || '(tanpa judul)';
        var item = h('button', 'dock-outline-item', text);
        item.type = 'button';
        item.style.paddingLeft = (8 + (lvl - 1) * 14) + 'px';
        item.setAttribute('data-level', String(lvl));
        item.addEventListener('click', function () {
          outlinePop.close();
          var target = pages.querySelector('[data-block-id="' + b.id + '"]');
          if (!target) return;
          target.scrollIntoView({ block: 'center', behavior: 'smooth' });
          target.classList.add('dock-flash');
          setTimeout(function () { target.classList.remove('dock-flash'); }, 900);
        });
        list.appendChild(item);
      });
      pop.append(list);
    });
    outlineBtn.addEventListener('click', function () { outlinePop.toggle(outlineBtn); });
    var editingBtn = h('button', 'dock-tbtn dock-mode-pill', t.editingMode);
    editingBtn.setAttribute('data-mode', 'editing');
    var shareBtn = h('button', 'dock-tbtn dock-share-cta', t.share);
    var updateBtn = h('button', 'dock-tbtn dock-update-pill', '');
    updateBtn.type = 'button';
    updateBtn.style.display = 'none';
    updateBtn.title = cfg.locale === 'id' ? 'Pembaruan DockAnything tersedia' : 'DockAnything update available';
    var latestUpdateInfo = null;

    function openUpdateModal() {
      var info = latestUpdateInfo || { current: '?', latest: '?', installKind: 'unknown', releaseUrl: 'https://github.com/Maftuuh1922/dock-anything/releases' };
      var isId = cfg.locale === 'id';
      var overlay = h('div', 'dock-modal dock-update-modal on');
      var card = h('div', 'card');
      var head = h('div', 'dock-update-head');
      var title = h('h3', null, isId ? 'Pembaruan DockAnything' : 'Update DockAnything');
      var closeX = h('button', 'dock-update-x', '×');
      closeX.type = 'button';
      closeX.setAttribute('aria-label', isId ? 'Tutup' : 'Close');
      closeX.addEventListener('click', function () { if (!applyBtn.disabled) overlay.remove(); });
      head.append(title, closeX);
      var desc = h('div', 'dock-muted',
        (isId ? 'Versi baru tersedia: ' : 'A new version is available: ') +
        'v' + info.current + ' → v' + info.latest
      );
      var stepsBox = h('div', 'dock-update-steps');
      function mkStep(txt, st) {
        var row = h('div', 'dock-update-step ' + (st || ''));
        var ic = h('span', 'st-ic', st === 'done' ? '✓' : (st === 'run' ? '↻' : '○'));
        var tx = h('span', null, txt);
        row.append(ic, tx);
        return { row: row, set: function (nextSt, nextTxt) {
          row.className = 'dock-update-step ' + (nextSt || '');
          ic.textContent = nextSt === 'done' ? '✓' : (nextSt === 'run' ? '↻' : (nextSt === 'fail' ? '✗' : '○'));
          if (nextTxt) tx.textContent = nextTxt;
        } };
      }
      var s1 = mkStep(isId ? ('Rilis terbaru terdeteksi (v' + info.latest + ')') : ('Latest release detected (v' + info.latest + ')'), 'done');
      var s2 = mkStep(isId ? 'Pasang pembaruan di tempat (dokumen & pengaturan tetap aman)' : 'Install update in-place (documents & settings stay safe)', '');
      var s3 = mkStep(isId ? 'Verifikasi instalasi versi baru' : 'Verify installed version', '');
      var s4 = mkStep(isId ? 'Mulai ulang server & muat ulang editor otomatis' : 'Restart server & reload editor automatically', '');
      stepsBox.append(s1.row, s2.row, s3.row, s4.row);
      var errBox = h('div', 'dock-muted', '');
      errBox.style.color = '#dc2626';
      errBox.style.display = 'none';
      var row = h('div', 'row');
      var link = h('a', null, isId ? 'Lihat catatan rilis' : 'Release notes');
      link.href = info.releaseUrl || 'https://github.com/Maftuuh1922/dock-anything/releases';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.style.cssText = 'font-size:12px;color:var(--dk-blue);margin-right:auto;text-decoration:none';
      var laterBtn = h('button', null, isId ? 'Nanti' : 'Later');
      laterBtn.type = 'button';
      laterBtn.addEventListener('click', function () {
        try { if (typeof localStorage !== 'undefined' && info.latest) localStorage.setItem('dock-dismissed-update', String(info.latest)); } catch (_) {}
        updateBtn.style.display = 'none';
        overlay.remove();
      });
      var applyBtn = h('button', 'primary', isId ? 'Perbarui Sekarang' : 'Update Now');
      applyBtn.type = 'button';
      applyBtn.addEventListener('click', function () {
        applyBtn.disabled = true;
        laterBtn.disabled = true;
        errBox.style.display = 'none';
        s2.set('run');
        var headers = {};
        if (cfg.apiKey) headers['X-API-Key'] = cfg.apiKey;
        fetch(String(cfg.updateUrl).replace(/\/$/, '') + '/apply', { method: 'POST', headers: headers })
          .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
          .then(function (res) {
            if (!res.ok || !res.data || !res.data.ok) {
              var msg = (res.data && res.data.error) || 'Update failed';
              s2.set('fail');
              errBox.textContent = msg + (res.data && res.data.hint ? ' — ' + res.data.hint : '');
              errBox.style.display = 'block';
              applyBtn.disabled = false;
              laterBtn.disabled = false;
              return;
            }
            s2.set('done');
            s3.set('done', (isId ? 'Terverifikasi: v' : 'Verified: v') + (res.data.newVersion || info.latest));
            if (res.data.restarting) {
              s4.set('run', isId ? 'Server sedang dimulai ulang…' : 'Restarting server…');
              var tries = 0;
              var timer = setInterval(function () {
                tries += 1;
                fetch('/api/v1/health', { cache: 'no-store' })
                  .then(function (hr) { return hr.ok ? hr.json() : null; })
                  .then(function (hd) {
                    if (hd && hd.ok) {
                      clearInterval(timer);
                      s4.set('done', isId ? 'Selesai! Memuat ulang editor…' : 'Done! Reloading editor…');
                      setTimeout(function () { if (typeof location !== 'undefined') location.reload(); }, 450);
                    }
                  })
                  .catch(function () {
                    if (tries > 30) {
                      clearInterval(timer);
                      s4.set('done', isId ? 'Pembaruan selesai — muat ulang halaman secara manual.' : 'Update complete — please reload the page.');
                      laterBtn.disabled = false;
                    }
                  });
              }, 700);
            } else {
              s4.set('done', isId ? 'Selesai — silakan muat ulang halaman.' : 'Complete — reload the page to use the new version.');
              laterBtn.disabled = false;
            }
          })
          .catch(function (e) {
            s2.set('fail');
            errBox.textContent = e && e.message ? e.message : 'Network error';
            errBox.style.display = 'block';
            applyBtn.disabled = false;
            laterBtn.disabled = false;
          });
      });
      row.append(link, laterBtn, applyBtn);
      card.append(head, desc, stepsBox, errBox, row);
      overlay.appendChild(card);
      overlay.addEventListener('click', function (ev) { if (ev.target === overlay && !applyBtn.disabled) overlay.remove(); });
      el.appendChild(overlay);
    }
    updateBtn.addEventListener('click', function () { openUpdateModal(); });

    function checkForUpdates(force) {
      if (!cfg.updateUrl || cfg.standalone || typeof fetch !== 'function') return Promise.resolve(null);
      if (typeof location !== 'undefined' && location.protocol !== 'http:' && location.protocol !== 'https:') return Promise.resolve(null);
      var url = String(cfg.updateUrl).replace(/\/$/, '') + '/status' + (force ? '?force=1' : '');
      return fetch(url)
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || !d.ok) return null;
          latestUpdateInfo = d;
          var dismissed = null;
          try { if (typeof localStorage !== 'undefined') dismissed = localStorage.getItem('dock-dismissed-update'); } catch (_) {}
          if (d.available && (force || dismissed !== String(d.latest))) {
            updateBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 12.5V3.5M4 7.2L8 3.2l4 4"/></svg><span>v' + String(d.latest).replace(/[^0-9A-Za-z._-]/g, '') + '</span>';
            updateBtn.title = (cfg.locale === 'id' ? 'Update tersedia: v' : 'Update available: v') + d.current + ' → v' + d.latest;
            updateBtn.style.display = '';
          } else if (!d.available) {
            updateBtn.style.display = 'none';
          }
          return d;
        })
        .catch(function () { return null; });
    }
    var avatar = h('div', 'dock-avatar', (cfg.userName || 'D')[0].toUpperCase());

    // Comments panel: with a comments API the panel is account-bound — the
    // login/signup form when signed out, the shared thread when signed in.
    // Local (document-model) comments remain available as a fallback for
    // builds without an API and through the "Komentar lokal" switch.
    var cloud = cfg.commentsApi
      ? { base: String(cfg.commentsApi).replace(/\/$/, ''), doc: cfg.docId || cfg.fileName || 'document' }
      : null;
    var commentsMode = cloud ? 'cloud' : 'local';
    var cloudUser = null;
    var peers = {};
    var peerId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'c' + Math.random().toString(36).slice(2, 10);
    var presenceSource = null;
    var peerBox = null;
    var collabSource = null;
    var collabSeq = 0;
    var collabTimer = null;
    var collabPending = {};
    var pendingRemote = {};
    var collabBase = {};
    var lastInputAt = {};
    var draftTimer = null;
    function snapshotCollabBase() {
      if (!state.doc || !state.doc.blocks) return;
      state.doc.blocks.forEach(function (b) {
        if (b && b.type === 'paragraph' && collabBase[b.id] == null) {
          collabBase[b.id] = (b.runs || []).map(function (r) { return r.text || ''; }).join('');
        }
      });
    }
    if (el && el.addEventListener) el.addEventListener('dock:ready', snapshotCollabBase);
    var remoteTimer = null;
    var cloudList = [];
    var cloudMsg = '';

    function cloudJson(path, opts) {
      return fetch(cloud.base + path, Object.assign({
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
      }, opts || {})).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          if (!r.ok) { var err = new Error(body.error || ('HTTP ' + r.status)); err.status = r.status; err.body = body; throw err; }
          return body;
        });
      });
    }

    function cloudRender(pop) {
      pop.innerHTML = '';
      var box = h('div', 'dock-cloud');
      pop.appendChild(box);

      if (!cloudUser) {
        var form = h('form', 'dock-auth');
        var title = h('div', 'dock-cloud-title', t.comments);
        var email = h('input', 'dock-auth-input'); email.type = 'email'; email.placeholder = 'email@domain.com'; email.required = true;
        var pass = h('input', 'dock-auth-input'); pass.type = 'password'; pass.placeholder = 'password (min. 8)'; pass.required = true;
        var name = h('input', 'dock-auth-input'); name.type = 'text'; name.placeholder = 'nama tampilan (untuk daftar)';
        var row = h('div', 'dock-cloud-row');
        var loginBtn = h('button', 'dock-btn primary', 'Masuk'); loginBtn.type = 'submit';
        var signupBtn = h('button', 'dock-btn', 'Daftar'); signupBtn.type = 'button';
        var msg = h('div', 'dock-cloud-msg', cloudMsg || '');
        row.append(loginBtn, signupBtn);
        form.append(title, email, pass, name, row, msg);
        function submit(mode) {
          msg.textContent = 'Memproses…';
          var payload = { email: email.value, password: pass.value, name: name.value };
          cloudJson('/auth/' + mode, { method: 'POST', body: JSON.stringify(payload) })
            .then(function (out) {
              cloudUser = out.user;
              cloudMsg = '';
              cloudLoad(pop);
            })
            .catch(function (e) { msg.textContent = e.message; });
        }
        form.addEventListener('submit', function (e) { e.preventDefault(); submit('login'); });
        signupBtn.addEventListener('click', function (e) { e.preventDefault(); submit('signup'); });
        box.appendChild(form);
        // Local comments stay one click away for readers who do not want an
        // account (the pre-account behaviour is the fallback, not a dead end).
        var localLink = h('button', 'dock-btn', 'Komentar lokal');
        localLink.type = 'button';
        localLink.style.alignSelf = 'flex-start';
        localLink.addEventListener('click', function (e) {
          e.preventDefault();
          commentsMode = 'local';
          localRender(pop);
        });
        box.appendChild(localLink);
        return;
      }

      var head = h('div', 'dock-cloud-head');
      var who = h('span', 'dock-cloud-who', cloudUser.name);
      var out = h('button', 'dock-btn', 'Keluar'); out.type = 'button';
      out.addEventListener('click', function () {
        cloudJson('/auth/logout', { method: 'POST' }).catch(function () {});
        cloudUser = null; cloudList = []; cloudRender(pop);
      });
      var localBtn = h('button', 'dock-btn', 'Lokal'); localBtn.type = 'button';
      localBtn.addEventListener('click', function () { commentsMode = 'local'; localRender(pop); });
      head.append(who, localBtn, out);
      box.appendChild(head);

      var list = h('div', 'dock-cloud-list');
      if (!cloudList.length) {
        var empty = h('div', 'dock-cloud-msg', t.noComments);
        list.appendChild(empty);
      }
      cloudList.forEach(function (c) {
        var item = h('div', 'dock-cloud-item' + (c.resolved ? ' resolved' : ''));
        var meta = h('div', 'dock-cloud-meta',
          (c.author || '?') + ' · ' + new Date(c.createdAt).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' }));
        var body = h('div', 'dock-cloud-body', c.body);
        item.append(meta, body);
        if (c.mine) {
          var acts = h('div', 'dock-cloud-actions');
          var toggle = h('button', 'dock-btn', c.resolved ? 'Buka lagi' : 'Selesai'); toggle.type = 'button';
          toggle.addEventListener('click', function () {
            cloudJson('/comments/' + c.id, { method: 'PATCH', body: JSON.stringify({ resolved: !c.resolved }) })
              .then(function () { cloudLoad(pop); }).catch(function (e) { cloudMsg = e.message; cloudRender(pop); });
          });
          var del = h('button', 'dock-btn', 'Hapus'); del.type = 'button';
          del.addEventListener('click', function () {
            cloudJson('/comments/' + c.id, { method: 'DELETE' })
              .then(function () { cloudLoad(pop); }).catch(function (e) { cloudMsg = e.message; cloudRender(pop); });
          });
          acts.append(toggle, del);
          item.appendChild(acts);
        }
        list.appendChild(item);
      });
      box.appendChild(list);

      var addRow = h('form', 'dock-cloud-row');
      var addInput = h('input', 'dock-auth-input');
      addInput.type = 'text';
      addInput.placeholder = t.addComment;
      var addBtn = h('button', 'dock-btn primary', t.add);
      addBtn.type = 'submit';
      addRow.append(addInput, addBtn);
      addRow.addEventListener('submit', function (e) {
        e.preventDefault();
        var text = (addInput.value || '').trim();
        if (!text) return;
        var block = selectedBlock();
        var blockId = block ? block.id : null;
        cloudJson('/comments', { method: 'POST', body: JSON.stringify({ doc: cloud.doc, blockId: blockId, body: text }) })
          .then(function () { addInput.value = ''; cloudLoad(pop); })
          .catch(function (err) { cloudMsg = err.message; cloudRender(pop); });
      });
      box.appendChild(addRow);

      if (cloudMsg) {
        var err = h('div', 'dock-cloud-msg', cloudMsg);
        box.appendChild(err);
      }
    }

    function renderPeers() {
      if (!peerBox) return;
      peerBox.innerHTML = '';
      Object.keys(peers).forEach(function (id) {
        if (id === peerId) return;
        var person = peers[id];
        var chip = h('div', 'dock-peer', ((person.name || '?')[0] || '?').toUpperCase());
        chip.style.background = person.color || '#185abd';
        chip.title = (person.name || 'Tamu') + (person.cursor && person.cursor.blockId ? ' · ' + person.cursor.blockId : '');
        chip.setAttribute('data-peer', id);
        peerBox.appendChild(chip);
      });
      renderRemoteCursors();
    }

    function renderRemoteCursors() {
      if (!pages) return;
      Array.prototype.forEach.call(pages.querySelectorAll('.dock-remote-caret'), function (n) { n.remove(); });
      Object.keys(peers).forEach(function (id) {
        if (id === peerId) return;
        var person = peers[id];
        if (!person || !person.cursor || !person.cursor.blockId) return;
        var pEl = pages.querySelector('.dock-p[data-block-id="' + person.cursor.blockId + '"]');
        if (!pEl) return;
        var pageBody = pEl.closest ? pEl.closest('.dock-pagebody') : null;
        if (!pageBody) return;
        var caret = h('div', 'dock-remote-caret');
        caret.style.background = person.color || '#2563eb';
        caret.style.height = Math.max(16, Math.min(28, pEl.offsetHeight || 20)) + 'px';
        var topPx = pEl.offsetTop || 0;
        var leftPx = pEl.offsetLeft || 0;
        var off = Number(person.cursor.offset || 0);
        if (off > 0) leftPx += Math.min((pEl.offsetWidth || 400) - 4, Math.round(off * 7.2));
        caret.style.top = topPx + 'px';
        caret.style.left = leftPx + 'px';
        var tag = h('div', 'dock-remote-tag', (person.name || 'Peer') + (person.mode && person.mode !== 'editing' ? ' · ' + person.mode : ''));
        tag.style.background = person.color || '#2563eb';
        caret.appendChild(tag);
        pageBody.appendChild(caret);
      });
    }

    function presenceStart() {
      if (!cloud || typeof EventSource === 'undefined' || presenceSource) return;
      var url = cloud.base + '/presence/' + encodeURIComponent(cloud.doc) +
        '?id=' + encodeURIComponent(peerId) + '&name=' + encodeURIComponent(cfg.userName || 'Tamu');
      presenceSource = new EventSource(url);
      presenceSource.addEventListener('presence', function (ev) {
        var data = JSON.parse(ev.data || '{}');
        peers = {};
        (data.people || []).forEach(function (p) { peers[p.id] = p; });
        renderPeers();
      });
      presenceSource.addEventListener('cursor', function (ev) {
        var p = JSON.parse(ev.data || '{}');
        if (p && p.id) { peers[p.id] = p; renderPeers(); }
      });
      presenceSource.addEventListener('join', function (ev) {
        var data = JSON.parse(ev.data || '{}');
        peers = {};
        (data.people || []).forEach(function (p) { peers[p.id] = p; });
        renderPeers();
      });
      presenceSource.addEventListener('leave', function (ev) {
        var d = JSON.parse(ev.data || '{}');
        if (d && d.id) { delete peers[d.id]; renderPeers(); }
      });
    }

    // --- live block collaboration ----------------------------------------
    // The server keeps the last accepted runs per block; a client only applies
    // a remote block it is not currently typing in, and patches that one node
    // instead of re-rendering the page, so the local caret never moves.
    function setCaretOffset(pEl, offset) {
      var sel = window.getSelection && window.getSelection();
      if (!sel) return;
      var range = document.createRange();
      var acc = 0;
      var done = false;
      (function walk(node) {
        if (done) return;
        if (node.nodeType === 3) {
          var len = node.nodeValue.length;
          if (acc + len >= offset) { range.setStart(node, Math.max(0, offset - acc)); done = true; return; }
          acc += len;
        } else if (node.nodeType === 1 && node.tagName === 'IMG') {
          acc += 1;
        } else {
          for (var i = 0; i < node.childNodes.length; i++) { walk(node.childNodes[i]); if (done) return; }
        }
      })(pEl);
      if (!done) { range.selectNodeContents(pEl); range.collapse(false); }
      else range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }

    function shiftCaret(oldText, newText, offset) {
      if (offset == null) return null;
      var i = 0;
      var max = Math.min(oldText.length, newText.length);
      while (i < max && oldText.charAt(i) === newText.charAt(i)) i++;
      if (offset <= i) return offset;
      return Math.max(i, Math.min(newText.length, offset + (newText.length - oldText.length)));
    }

    function applyRemoteBlocks(list) {
      var focused = currentParagraphEl();
      var focusedId = focused && focused.dataset.blockId;
      var caret = null;
      var changed = false;
      list.forEach(function (rec) {
        var block = DK.ops.findBlockDeep(state.doc, rec.id);
        if (!block || block.type !== 'paragraph') return;
        if ((block._rev || 0) >= rec.rev) return;
        if (block.id === focusedId) {
          // Never rewrite the paragraph under the caret: remember that a remote
          // version arrived and reconcile through the server once the user pauses.
          block._remotePending = true;
          pendingRemote[block.id] = true;
          return;
        }
        block.runs = rec.runs || [];
        block._rev = rec.rev;
        block._syncText = block.runs.map(function (r) { return r.text || ''; }).join('');
        var node = pages.querySelector('[data-block-id="' + block.id + '"]');
        if (node) node.replaceWith(renderParagraph(block));
        changed = true;
      });
      if (changed) { updateStatus(); setDirty(true); }
    }

    function syncBlock(id) {
      if (!cloud || !collabSource || !id) return;
      fetch(cloud.base + '/collab/' + encodeURIComponent(cloud.doc) + '/block/' + encodeURIComponent(id), { credentials: 'same-origin' })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (remote) {
          if (!remote || remote.text == null) return;
          var target = DK.ops.findBlockDeep(state.doc, id);
          if (!target || target.type !== 'paragraph') return;
          var localText = (target.runs || []).map(function (r) { return r.text || ''; }).join('');
          if (localText === remote.text) { target._rev = remote.rev; target._syncText = remote.text; return; }
          var focusedNow = currentParagraphEl();
          var wasFocused = focusedNow && focusedNow.dataset.blockId === id;
          var caret = null;
          if (wasFocused) { var offs = selectionOffsets(focusedNow); caret = offs ? offs.start : null; }
          var node = pages.querySelector('[data-block-id="' + id + '"]');
          target.runs = remote.runs || target.runs;
          target._rev = remote.rev;
          target._syncText = remote.text;
          if (node) {
            var fresh = renderParagraph(target);
            node.replaceWith(fresh);
            if (wasFocused) {
              fresh.focus();
              setCaretOffset(fresh, caret == null ? remote.text.length : Math.min(remote.text.length, caret));
            }
          }
          updateStatus();
          setDirty(true);
        }).catch(function () {});
    }

    function queueOffline(body) {
      try {
        var q = JSON.parse(localStorage.getItem('dock.collab.queue') || '[]');
        q.push(body);
        localStorage.setItem('dock.collab.queue', JSON.stringify(q.slice(-200)));
      } catch (e) { /* quota */ }
    }
    function flushOfflineQueue() {
      var q = [];
      try { q = JSON.parse(localStorage.getItem('dock.collab.queue') || '[]'); } catch (e) { return; }
      if (!q.length) return;
      try { localStorage.setItem('dock.collab.queue', '[]'); } catch (e) { /* quota */ }
      q.forEach(function (body) {
        fetch(cloud.base + '/collab/' + encodeURIComponent(cloud.doc), {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).catch(function () { /* keep going */ });
      });
    }
    if (typeof window !== 'undefined') window.addEventListener('online', function () { flushOfflineQueue(); });

    function sendBlock(id) {
      if (!cloud || !collabSource || !id) return;
      var block = DK.ops.findBlockDeep(state.doc, id);
      if (!block || block.type !== 'paragraph') return;
      var el0 = pages.querySelector('[data-block-id="' + id + '"]');
      if (!el0) return;
      var baseText = block._syncText != null ? block._syncText : (collabBase[block.id] != null ? collabBase[block.id] : (block._origText != null ? block._origText : ''));
      var runs = readParagraphEl(el0, block.runs);
      var baseRev = block._rev || 0;
      block.runs = runs;
      var rev = Date.now() * 1000 + (++collabSeq % 1000);
      block._rev = rev;
      block._syncText = runs.map(function (r) { return r.text || ''; }).join('');
      collabPending[id] = null;
      pendingRemote[id] = false;
      var payload = {
        id: peerId, baseRev: baseRev,
        blocks: [{ id: block.id, runs: runs, text: runs.map(function (r) { return r.text || ''; }).join(''), baseRev: baseRev, baseText: baseText, rev: rev }],
      };
      if ((typeof navigator !== 'undefined' && navigator.onLine === false) || featureOn('offline')) {
        queueOffline(payload);
        collabPending[id] = null;
        pendingRemote[id] = false;
        return;
      }
      fetch(cloud.base + '/collab/' + encodeURIComponent(cloud.doc), {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }).then(function () {
        // Adopt the server's merged version after the writer pauses, so two
        // people in one paragraph both end up with the combined text.
        setTimeout(function () {
          if (Date.now() - (lastInputAt[id] || 0) > 900) syncBlock(id);
        }, 1200);
      }).catch(function () {});
    }

    var collabBound = false;

    function collabStart() {
      if (!cloud || typeof EventSource === 'undefined' || collabSource) return;
      if (!collabBound) {
        collabBound = true;
        var seedPoll = setInterval(function () {
          if (!state.doc) return;
          seedCollabTexts();
      renderRemoteCursors();
      if (typeof updateSealBadge === 'function') updateSealBadge();
          clearInterval(seedPoll);
        }, 80);
        canvas.addEventListener('input', function (e) {
          if (!collabSource) return;
          var pEl = e.target && e.target.closest ? e.target.closest('.dock-p') : null;
          if (!pEl || !pEl.dataset.blockId) return;
          var id = pEl.dataset.blockId;
          lastInputAt[id] = Date.now();
          clearTimeout(draftTimer);
          draftTimer = setTimeout(function () { if (featureOn('drafts')) saveDraft(true); }, 2000);
          collabPending[id] = true;
          clearTimeout(collabTimer);
          collabTimer = setTimeout(function () {
            Object.keys(collabPending).forEach(function (key) { if (collabPending[key]) sendBlock(key); });
            Object.keys(pendingRemote).forEach(function (key) {
              if (pendingRemote[key]) { pendingRemote[key] = false; sendBlock(key); }
            });
          }, 350);
          // While a remote version is waiting, reconcile after a pause so the
          // merge happens without the user having to leave the paragraph.
          clearTimeout(remoteTimer);
          remoteTimer = setTimeout(function () {
            Object.keys(pendingRemote).forEach(function (key) {
              if (pendingRemote[key]) { pendingRemote[key] = false; syncBlock(key); }
            });
          }, 1500);
        });
        canvas.addEventListener('focusout', function (e) {
          var pEl = e.target && e.target.closest ? e.target.closest('.dock-p') : null;
          if (!pEl || !pEl.dataset.blockId) return;
          var id = pEl.dataset.blockId;
          if (pendingRemote[id]) { pendingRemote[id] = false; syncBlock(id); }
        });
      }
      var url = cloud.base + '/collab/' + encodeURIComponent(cloud.doc) + '?id=' + encodeURIComponent(peerId);
      collabSource = new EventSource(url);
      collabSource.addEventListener('init', function (ev) {
        if (!state.doc) return;
        var data = JSON.parse(ev.data || '{}');
        (data.blocks || []).forEach(function (rec) {
          var block = DK.ops.findBlockDeep(state.doc, rec.id);
          if (block) block._rev = rec.rev;
        });
      });
      collabSource.addEventListener('update', function (ev) {
        var data = JSON.parse(ev.data || '{}');
        if (!data || data.by === peerId) return;
        applyRemoteBlocks(data.blocks || []);
      });
      collabSource.addEventListener('presence', function (ev) {
        var data = JSON.parse(ev.data || '{}');
        var list = data.users || data.people || [];
        if (Array.isArray(list)) {
          peers = {};
          list.forEach(function (p) { if (p && (p.userId || p.id)) peers[p.userId || p.id] = Object.assign({ id: p.userId || p.id }, p); });
          renderPeers();
        }
      });
      collabSource.addEventListener('event', function (ev) {
        var data = JSON.parse(ev.data || '{}');
        if (!data || data.by === peerId || !state.doc) return;
        dispatch(el, 'dock:collab-event', data);
        if (data.type === 'watermark' && data.payload && DK.api) {
          if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
          if (data.payload.text) docApiSession.watermark.set(data.payload);
          else docApiSession.watermark.remove();
        } else if (data.type === 'comment' || data.type === 'field' || data.type === 'redline') {
          if (inspectorEl && inspectorEl.classList.contains('on')) renderInspector();
        }
      });
    }

    var lastPresenceAt = 0;
    document.addEventListener('selectionchange', function () {
      if (!cloud || !presenceSource) return;
      var now = Date.now();
      if (now - lastPresenceAt < 400) return;
      lastPresenceAt = now;
      var block = currentParagraphEl();
      if (!block) return;
      var cursor = { blockId: block.dataset.blockId };
      var offs = selectionOffsets(block);
      if (offs) cursor.offset = offs.start;
      fetch(cloud.base + '/presence/' + encodeURIComponent(cloud.doc), {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: peerId, name: cfg.userName || 'Tamu', cursor: cursor }),
      }).catch(function () {});
    });

    function cloudLoad(pop) {
      cloudJson('/auth/me').then(function (out) {
        cloudUser = out.user;
        return cloudJson('/comments?doc=' + encodeURIComponent(cloud.doc));
      }).then(function (out) {
        cloudList = out.comments || [];
        cloudRender(pop);
      }).catch(function (e) {
        if (e.status === 401) {
          // Signed out is the normal first paint: the form is already on
          // screen. Only redraw when a previously signed-in thread expired,
          // so a slow probe cannot wipe credentials being typed.
          var hadUser = !!cloudUser;
          cloudUser = null;
          if (hadUser) cloudRender(pop);
          return;
        }
        cloudMsg = e.message;
        cloudRender(pop);
      });
    }

    // The pre-account comment list, kept as the local fallback. Same
    // behaviour as before: read the document's own comments, jump to one,
    // resolve it, add a new one at the caret/last paragraph.
    function localRender(pop) {
      pop.innerHTML = '';
      var list = h('div', 'dock-menu');
      var comments = state.doc ? (state.doc.comments || []) : [];
      if (!comments.length) {
        var empty = h('div', null, t.noComments);
        empty.style.cssText = 'padding:7px 9px;font-size:12.5px;color:var(--dk-muted)';
        list.appendChild(empty);
      } else {
        comments.forEach(function (c) {
          var row = h('div', 'dock-comment-row' + (c.resolved ? ' resolved' : ''));
          var item = h('button', 'dock-comment-item',
            (c.author || 'Lokal') + ': ' + (DK.ops.commentText(state.doc, c.id) || ''));
          item.type = 'button';
          item.addEventListener('click', function () {
            commentsPop.close();
            jumpToComment(c.id);
          });
          var done = h('button', 'dock-comment-done', c.resolved ? 'Buka lagi' : 'Selesai');
          done.type = 'button';
          done.addEventListener('click', function (ev) {
            ev.stopPropagation();
            c.resolved = !c.resolved;
            commentsPop.close();
            commentsPop.toggle(commentsBtn);
            setDirty(true);
          });
          row.append(item, done);
          list.appendChild(row);
        });
      }
      var addRow = h('div', 'row');
      var addInput = h('input', 'dock-comment-input');
      addInput.type = 'text';
      addInput.placeholder = t.addComment;
      var addBtn = h('button', 'dock-btn primary', t.add);
      addBtn.type = 'button';
      addBtn.addEventListener('click', function () {
        var text = (addInput.value || '').trim();
        if (!text) return;
        flush();
        var block = selectedBlock();
        if (!block) {
          var all = DK.ops.allParagraphs(state.doc);
          block = all.length ? all[all.length - 1].block : null;
        }
        if (!block) return;
        snap();
        DK.ops.addComment(state.doc, block.id, text, cfg.userName, {});
        rerender();
        setDirty(true);
        commentsPop.close();
        dispatch(el, 'dock:change', { reason: 'comment' });
      });
      addRow.append(addInput, addBtn);
      pop.append(list, addRow);
      if (cloud) {
        var swap = h('button', 'dock-btn', 'Komentar akun');
        swap.type = 'button';
        swap.style.marginTop = '6px';
        swap.addEventListener('click', function () {
          commentsMode = 'cloud';
          cloudRender(pop);
          cloudLoad(pop);
        });
        pop.appendChild(swap);
      }
    }

    var commentsPop = popover(function (pop) {
      if (cloud && commentsMode === 'cloud') { cloudRender(pop); cloudLoad(pop); return; }
      localRender(pop);
    });
    commentsBtn.addEventListener('click', function () { commentsPop.toggle(commentsBtn); });

    // Editing mode: Editing (track off) / Reviewing (track on). Shares the
    // setter with the Review tab's Track Changes button.
    var editingPop = popover(function (pop) {
      var menu = h('div', 'dock-menu');
      [
        [t.editingMode, 'editing'],
        [t.reviewingMode + ' / ' + (t.suggestingMode || 'Suggesting'), 'suggesting'],
        [t.viewingMode || 'Viewing', 'viewing'],
      ].forEach(function (o) {
        var curMode = state.mode || (state.track ? 'suggesting' : 'editing');
        var b = h('button', null, (curMode === o[1] ? '✓ ' : '') + o[0]);
        b.type = 'button';
        b.addEventListener('click', function () {
          setMode(o[1]);
          editingPop.close();
        });
        menu.appendChild(b);
      });
      pop.appendChild(menu);
    });
    editingBtn.addEventListener('click', function () { editingPop.toggle(editingBtn); });

    // Share: copy the page link; when the clipboard is unavailable, show
    // the link so it can be copied by hand.
    shareBtn.addEventListener('click', function () {
      if (cloud) { openShare(); return; }
      var here = (typeof location !== 'undefined' && location.href) ? location.href : '';
      showModal(t.share, here || cfg.fileName);
      return;
      var url = (typeof location !== 'undefined' && location.href) ? location.href : '';
      if (cloud) {
        cloudJson('/docs/' + encodeURIComponent(cloud.doc) + '/shares', { method: 'POST' })
          .then(function (out) {
            var base = cfg.shareBase || ((typeof location !== 'undefined') ? location.origin + location.pathname : '');
            var link = base + (base.indexOf('?') === -1 ? '?' : '&') + 'share=' + out.share.token;
            if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(link).then(function () { setStatusHint(t.linkCopied); },
                function () { showModal(t.share, link); });
            } else showModal(t.share, link);
          })
          .catch(function (e) {
            if (e.status === 401) setStatusHint('Masuk dulu untuk membuat tautan');
            else showModal(t.share, e.message);
          });
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () {
          setStatusHint(t.linkCopied);
        }, function () {
          showModal(t.share, url || cfg.fileName);
        });
      } else {
        showModal(t.share, url || cfg.fileName);
      }
    });

    function jumpToComment(id) {
      var found = null;
      DK.ops.allParagraphs(state.doc).forEach(function (e) {
        if (found) return;
        if ((e.block.runs || []).some(function (r) { return r.commentId === id; })) found = e.block;
      });
      if (!found) return;
      var node = pages.querySelector('.dock-p[data-block-id="' + found.id + '"]');
      if (node) {
        node.scrollIntoView({ block: 'center', behavior: 'smooth' });
        node.focus();
      }
      restoreSelection(found.id, 0, 0);
    }

    peerBox = h('div', 'dock-peers');
    var spellBtn = h('button', 'dock-btn dock-tb-ic ic-spell', t.spellcheck || 'Spellcheck');
    spellBtn.type = 'button';
    spellBtn.title = t.spellcheck || 'Spellcheck';
    var translateBtn = h('button', 'dock-btn dock-tb-ic ic-trans', t.translate || 'Translate');
    translateBtn.type = 'button';
    translateBtn.title = t.translate || 'Translate';
    var versionsBtn = h('button', 'dock-btn dock-tb-ic ic-hist', t.history || 'History');
    versionsBtn.type = 'button';
    versionsBtn.title = t.history || 'Version history';
    versionsBtn.addEventListener('click', function () { openVersions(); });
    var settingsBtn = h('button', 'dock-btn dock-tb-ic ic-settings', t.settings || 'Settings');
    settingsBtn.type = 'button';
    settingsBtn.title = t.settings || 'Settings';
    settingsBtn.style.display = 'none';
    settingsBtn.addEventListener('click', function () { settingsOpen(); });
    var draftsBtn = textBtn(IC.template, t.drafts || 'Drafts', t.drafts || 'Saved drafts', function () {});
    var offlineBadge = h('span', 'dock-offline-badge', 'Offline');
    offlineBadge.style.display = 'none';
    var inspectorBtn = h('button', 'dock-btn dock-tb-ic ic-review', t.reviewPanel || 'Review');
    inspectorBtn.type = 'button';
    inspectorBtn.title = t.reviewPanel ? (t.reviewPanel + ' (Tracked changes & fields)') : 'Tracked changes & template fields';
    var themeBtn = h('button', 'dock-btn wide dock-theme-btn', cfg.locale === 'id' ? 'Gelap' : 'Dark');
    themeBtn.type = 'button';
    themeBtn.title = t.theme || (cfg.locale === 'id' ? 'Ubah tema Gelap / Terang' : 'Switch Dark / Light theme');
    themeBtn.addEventListener('click', function () {
      var next = (el.getAttribute('data-dock-theme') === 'dark') ? 'modern' : 'dark';
      setTheme(next);
    });
    var qatSep = h('span', 'dock-qat-sep');
    var spacerR = h('div', 'spacer');
    titlebar.append(appicon, qatSep, docname, savehint, offlineBadge, spacer1, search, spacerR, outlineBtn, inspectorBtn, spellBtn, translateBtn, versionsBtn, settingsBtn, themeBtn, commentsBtn, editingBtn, updateBtn, shareBtn, peerBox, avatar);

    var tabs = h('div', 'dock-tabs');
    var TAB_KEYS = [['file', t.file], ['home', t.home], ['insert', t.insert],
      ['layout', t.layout], ['review', t.review], ['help', t.help]];
    var tabButtons = {};
    TAB_KEYS.forEach(function (pair) {
      var b = h('button', 'dock-tab' + (pair[0] === 'file' ? ' file' : ''), pair[1]);
      b.type = 'button';
      b.dataset.tab = pair[0];
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', pair[0] === 'home' ? 'true' : 'false');
      tabs.appendChild(b);
      tabButtons[pair[0]] = b;
    });

    var ribbonTray = h('div', 'dock-ribbon-tray');
    var ribbon = h('div', 'dock-ribbon');
    var panels = {};
    ['file', 'home', 'insert', 'layout', 'review', 'help'].forEach(function (k) {
      var p = h('div', 'dock-panel' + (k === 'home' ? ' on' : ''));
      p.dataset.panel = k;
      panels[k] = p;
      ribbon.appendChild(p);
    });
    var ribbonCollapseBtn = h('button', 'dock-ribbon-collapse', '⌃');
    ribbonCollapseBtn.type = 'button';
    ribbonCollapseBtn.title = cfg.locale === 'id' ? 'Ciutkan / bentangkan pita (Ribbon)' : 'Collapse / expand Ribbon';
    ribbonCollapseBtn.setAttribute('aria-label', ribbonCollapseBtn.title);
    ribbonCollapseBtn.addEventListener('click', function () {
      var collapsed = el.classList.toggle('dock-ribbon-collapsed');
      ribbonCollapseBtn.textContent = collapsed ? '⌄' : '⌃';
      if (collapsed) tabs.appendChild(ribbonCollapseBtn);
      else ribbonTray.appendChild(ribbonCollapseBtn);
    });
    ribbonTray.append(ribbon, ribbonCollapseBtn);

    var rulerBar = h('div', 'dock-ruler');
    var rulerTabBox = h('div', 'dock-ruler-tabbox', '└');
    rulerTabBox.title = cfg.locale === 'id' ? 'Tabulasi Kiri (Left Tab)' : 'Left Tab';
    var rulerTrack = h('div', 'dock-ruler-track');
    var rulerActive = h('div', 'dock-ruler-active');
    var rulerHandleL = h('div', 'dock-ruler-handle left');
    rulerHandleL.title = cfg.locale === 'id' ? 'Geser margin kiri (First Line / Left Indent)' : 'Drag left margin';
    rulerHandleL.innerHTML = '<svg viewBox="0 0 12 24" fill="none"><path d="M1 1h10v4.5L6 9.5 1 5.5V1Z" fill="#ffffff" stroke="#605e5c" stroke-width="1.2"/><path d="M6 12.5l5 4V20H1v-3.5l5-4Z" fill="#ffffff" stroke="#605e5c" stroke-width="1.2"/><rect x="1" y="20" width="10" height="3" fill="#ffffff" stroke="#605e5c" stroke-width="1.2"/></svg>';
    var rulerHandleR = h('div', 'dock-ruler-handle right');
    rulerHandleR.title = cfg.locale === 'id' ? 'Geser margin kanan (Right Indent)' : 'Drag right margin';
    rulerHandleR.innerHTML = '<svg viewBox="0 0 12 24" fill="none"><path d="M6 12.5l5 4V21H1v-4.5l5-4Z" fill="#ffffff" stroke="#605e5c" stroke-width="1.2"/></svg>';
    rulerActive.append(rulerHandleL, rulerHandleR);
    rulerTrack.appendChild(rulerActive);
    function bindRulerDrag(handle, side) {
      handle.addEventListener('mousedown', function (ev) {
        if (!state.doc) return;
        if (!state.doc.page) state.doc.page = {};
        ev.preventDefault();
        var startX = ev.clientX;
        var origTwips = side === 'left'
          ? (state.doc.page.left != null ? state.doc.page.left : (state.doc.page.marginLeft || 1440))
          : (state.doc.page.right != null ? state.doc.page.right : (state.doc.page.marginRight || 1440));
        var z = state.zoom || 1;
        function onMove(mv) {
          var dxPx = (mv.clientX - startX) / z;
          var deltaTwips = Math.round((side === 'left' ? dxPx : -dxPx) * 15);
          var next = Math.max(360, Math.min(3600, origTwips + deltaTwips));
          if (side === 'left') { state.doc.page.left = next; state.doc.page.marginLeft = next; }
          else { state.doc.page.right = next; state.doc.page.marginRight = next; }
          updateRuler();
        }
        function onUp() {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          rerender();
          setDirty(true);
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });
    }
    bindRulerDrag(rulerHandleL, 'left');
    bindRulerDrag(rulerHandleR, 'right');
    rulerBar.append(rulerTabBox, rulerTrack);
    if (cfg.ruler === false) rulerBar.style.display = 'none';
    var canvas = h('div', 'dock-canvas');
    var pages = h('div', 'dock-pages');
    canvas.appendChild(pages);
    var badge = h('div', 'dock-badge', '');
    canvas.appendChild(badge);

    var statusbar = h('div', 'dock-statusbar');
    var stPage = h('span', 'item', '');
    var stWords = h('span', 'item', '');
    var stLang = h('span', 'item', t.language);
    var spacer2 = h('div', 'spacer');
    var zoomWrap = h('div', 'dock-zoom');
    var zoomOut = h('button', 'dock-btn sq', '−');
    var zoomRange = document.createElement('input');
    zoomRange.type = 'range';
    zoomRange.min = String(ZOOM_MIN * 100); zoomRange.max = String(ZOOM_MAX * 100); zoomRange.step = '5'; zoomRange.value = '100';
    var zoomIn = h('button', 'dock-btn sq', '+');
    var zoomPct = h('span', 'item', '100%');
    zoomWrap.append(zoomOut, zoomRange, zoomIn, zoomPct);
    // The zoom label doubles as the fit-to-width reset: click it (or focus
    // it and press Enter/Space) to drop a manual zoom and fit the page to
    // the canvas again.
    zoomPct.style.cursor = 'pointer';
    zoomPct.title = t.fitToWidth;
    zoomPct.setAttribute('role', 'button');
    zoomPct.setAttribute('tabindex', '0');
    zoomPct.addEventListener('click', function () { fitToWidth(); });
    zoomPct.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fitToWidth(); }
    });
    var viewWrap = h('div', 'dock-views');
    var currentViewMode = 'print';
    var viewButtons = {};
    function setViewMode(vm) {
      currentViewMode = vm;
      el.setAttribute('data-dock-view', vm);
      Object.keys(viewButtons).forEach(function (k) {
        viewButtons[k].setAttribute('aria-pressed', k === vm ? 'true' : 'false');
      });
      if (vm === 'print') updateRuler();
    }
    [
      ['read', cfg.locale === 'id' ? 'Mode Baca' : 'Read Mode', '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M2 3.5h4.5a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 0-1.5-1.5H2V3.5Z"/><path d="M14 3.5H9.5A1.5 1.5 0 0 0 8 5v8.5a1.5 1.5 0 0 1 1.5-1.5H14V3.5Z"/></svg>'],
      ['print', cfg.locale === 'id' ? 'Tata Letak Cetak' : 'Print Layout', '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="3" y="2" width="10" height="12" rx="1"/><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3.5"/></svg>'],
      ['web', cfg.locale === 'id' ? 'Tata Letak Web' : 'Web Layout', '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 5.5h12M6 5.5v8"/></svg>'],
    ].forEach(function (spec) {
      var vb = h('button', 'dock-view-btn', '');
      vb.type = 'button';
      vb.title = spec[1];
      vb.setAttribute('aria-label', spec[1]);
      vb.setAttribute('aria-pressed', spec[0] === 'print' ? 'true' : 'false');
      vb.innerHTML = spec[2];
      vb.addEventListener('click', function () { setViewMode(spec[0]); });
      viewButtons[spec[0]] = vb;
      viewWrap.appendChild(vb);
    });
    el.setAttribute('data-dock-view', 'print');
    var stProof = h('span', 'item dock-proof-ok', '✓');
    stProof.title = cfg.locale === 'id' ? 'Tidak ada kesalahan ejaan terdeteksi' : 'No proofing errors';
    var darkPageBtn = h('button', 'dock-darkpage-btn', cfg.locale === 'id' ? 'Halaman Gelap' : 'Dark Page');
    darkPageBtn.type = 'button';
    darkPageBtn.setAttribute('aria-pressed', 'false');
    darkPageBtn.title = cfg.locale === 'id' ? 'Ganti warna kertas putih / gelap (Mode Gelap)' : 'Switch white / dark page canvas';
    darkPageBtn.addEventListener('click', function () {
      var on = el.getAttribute('data-dock-darkpage') === '1';
      el.setAttribute('data-dock-darkpage', on ? '0' : '1');
      darkPageBtn.setAttribute('aria-pressed', on ? 'false' : 'true');
      darkPageBtn.textContent = on
        ? (cfg.locale === 'id' ? 'Halaman Gelap' : 'Dark Page')
        : (cfg.locale === 'id' ? 'Halaman Putih' : 'White Page');
    });
    statusbar.append(stPage, stWords, stProof, stLang, spacer2, darkPageBtn, viewWrap, zoomWrap);

    var workspace = h('div', 'dock-workspace');
    var mainCol = h('div', 'dock-maincol');
    mainCol.append(rulerBar, canvas);
    workspace.appendChild(mainCol);
    el.append(titlebar, tabs, ribbonTray, workspace, statusbar);
    if (typeof window !== 'undefined' && !cfg.standalone) setTimeout(function () { checkForUpdates(false); }, 1200);

    // --- AI chat panel ----------------------------------------------------
    // Toggleable sidebar (title-bar button). Sends the current document as
    // base64 DOCX to POST cfg.chatUrl and reloads the returned DOCX bytes
    // through loadDoc(); the verify result is shown under the messages.
    var chatPanel = h('div', 'dock-chat');
    var chatHead = h('div', 'dock-chat-head');
    var chatAgentPill = h('div', 'dock-chat-agent-pill');
    var chatAgentMark = h('span', 'dock-chat-agent-mark', 'D');
    var chatTitle = h('span', null, 'DockAnything');
    var chatDot = h('span', 'dock-chat-dot');
    chatAgentPill.append(chatAgentMark, chatTitle, chatDot);
    var chatToolsPill = h('button', 'dock-chat-tools-pill', '44 tools');
    chatToolsPill.type = 'button';
    chatToolsPill.title = cfg.locale === 'id' ? 'Lihat 44 tool & 5 skill agen' : 'Browse 44 agent tools & 5 skills';
    var chatHeadSpacer = h('div', 'spacer');
    var chatClear = h('button', 'dock-btn sq', '');
    chatClear.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
    chatClear.type = 'button';
    chatClear.title = cfg.locale === 'id' ? 'Percakapan baru' : 'New chat';
    chatClear.setAttribute('aria-label', chatClear.title);
    var chatSettings = h('button', 'dock-btn sq dock-settings-btn', '');
    chatSettings.type = 'button';
    chatSettings.title = t.settings;
    chatSettings.setAttribute('aria-label', t.settings);
    chatSettings.innerHTML = IC.gear;
    chatSettings.addEventListener('click', function () { settingsOpen(); });
    var chatClose = h('button', 'dock-btn sq', '✕');
    chatClose.type = 'button';
    chatClose.title = t.close;
    chatClose.setAttribute('aria-label', t.close);
    chatHead.append(chatAgentPill, chatToolsPill, chatHeadSpacer, chatClear, chatSettings, chatClose);
    var chatMsgs = h('div', 'dock-chat-msgs');
    var chatVerify = h('div', 'dock-chat-verify', '');
    var chatInputRow = h('div', 'dock-chat-input');
    var chatPop = h('div', 'dock-chat-pop');
    var chatComposer = h('div', 'dock-chat-composer');
    var chatInput = document.createElement('input');
    chatInput.type = 'text';
    chatInput.className = 'dock-chat-in';
    chatInput.placeholder = cfg.locale === 'id' ? 'Tanya atau perintah apa saja · ketik / untuk tools' : 'Ask DockAnything anything · type / for tools';
    chatInput.setAttribute('aria-label', t.aiChat);
    var chatBar = h('div', 'dock-chat-bar');
    var chatPlusBtn = h('span', 'dock-chat-plus', '+');
    chatPlusBtn.setAttribute('role', 'button');
    chatPlusBtn.tabIndex = 0;
    chatPlusBtn.title = cfg.locale === 'id' ? 'Perintah cepat, Skill & Tools (/)' : 'Quick actions, Skills & Tools (/)';
    chatPlusBtn.setAttribute('aria-expanded', 'false');
    var chatBrainBtn = h('span', 'dock-chat-meta-btn', '');
    chatBrainBtn.setAttribute('role', 'button');
    chatBrainBtn.tabIndex = 0;
    chatBrainBtn.title = cfg.locale === 'id' ? 'Ganti model / konektor AI' : 'Switch AI model / provider';
    var chatBrainPill = h('span', null, cfg.standalone ? 'Offline Agent ⌄' : 'Agent ⌄');
    chatBrainBtn.appendChild(chatBrainPill);
    chatBrainBtn.addEventListener('click', function () { settingsOpen(); });
    var chatEffortLevel = 'Med';
    var chatEffortBtn = h('span', 'dock-chat-meta-btn', '');
    chatEffortBtn.setAttribute('role', 'button');
    chatEffortBtn.tabIndex = 0;
    chatEffortBtn.title = cfg.locale === 'id' ? 'Tingkat penalaran agen (Low / Med / High)' : 'Agent reasoning effort (Low / Med / High)';
    var chatEffortLbl = h('span', null, 'Med ⌄');
    chatEffortBtn.appendChild(chatEffortLbl);
    chatEffortBtn.addEventListener('click', function () {
      var order = ['Low', 'Med', 'High'];
      chatEffortLevel = order[(order.indexOf(chatEffortLevel) + 1) % order.length];
      chatEffortLbl.textContent = chatEffortLevel + ' ⌄';
    });
    var chatBarSpacer = h('div', 'spacer');
    var chatSend = h('button', 'dock-chat-send', '');
    chatSend.type = 'button';
    chatSend.setAttribute('aria-label', t.send);
    chatSend.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
    chatBar.append(chatPlusBtn, chatBrainBtn, chatEffortBtn, chatBarSpacer, chatSend);
    chatComposer.append(chatInput, chatBar);
    chatInputRow.append(chatPop, chatComposer);
    chatPanel.append(chatHead, chatMsgs, chatVerify, chatInputRow);
    workspace.appendChild(chatPanel);

    var chatHistory = [];

    // --- feature switches -------------------------------------------------
    var FEATURE_KEY = 'dock.features.v1';
    var isIdUi = cfg.locale === 'id';
    var FEATURES = isIdUi ? [
      { id: 'ai', label: 'Chat AI', desc: 'Panel asisten di sisi kanan' },
      { id: 'comments', label: 'Komentar', desc: 'Tombol dan panel komentar' },
      { id: 'outline', label: 'Navigasi', desc: 'Panel daftar judul / outline' },
      { id: 'presence', label: 'Kehadiran', desc: 'Avatar siapa yang membuka dokumen' },
      { id: 'collab', label: 'Co-editing', desc: 'Sinkron ketikan antar pengguna' },
      { id: 'drafts', label: 'Draf otomatis', desc: 'Simpan draf lokal saat mengetik' },
      { id: 'emptyState', label: 'Panduan kanvas', desc: 'Kartu bantuan saat dokumen kosong' },
      { id: 'spellcheck', label: 'Spellcheck browser', desc: 'Garis merah ejaan dari browser' },
      { id: 'dictionary', label: 'Kamus', desc: 'Bahasa kamus + kata kustom' },
      { id: 'offline', label: 'Mode offline', desc: 'Blokir panggilan jaringan, pakai data lokal' },
      { id: 'autoserver', label: 'Autosave server', desc: 'Simpan versi ke server tiap 3 detik idle' },
    ] : [
      { id: 'ai', label: 'AI Chat', desc: 'Assistant side panel on the right' },
      { id: 'comments', label: 'Comments', desc: 'Comment button and thread panel' },
      { id: 'outline', label: 'Navigation', desc: 'Document heading outline panel' },
      { id: 'presence', label: 'Presence', desc: 'Avatars of active viewers' },
      { id: 'collab', label: 'Co-editing', desc: 'Sync edits across sessions' },
      { id: 'drafts', label: 'Auto-drafts', desc: 'Save local drafts as you type' },
      { id: 'emptyState', label: 'Canvas guide', desc: 'Starter actions on blank docs' },
      { id: 'spellcheck', label: 'Spellcheck', desc: 'Browser red-underline spelling' },
      { id: 'dictionary', label: 'Dictionary', desc: 'Spellcheck locale & custom words' },
      { id: 'offline', label: 'Offline mode', desc: 'Block network calls, local only' },
      { id: 'autoserver', label: 'Server autosave', desc: 'Save version snapshots on idle' },
    ];
    function loadFeatures() {
      var out = {};
      try {
        var raw = JSON.parse(localStorage.getItem(FEATURE_KEY) || '{}');
        FEATURES.forEach(function (f) { out[f.id] = raw[f.id] !== undefined ? raw[f.id] !== false : f.id !== 'offline'; });
      } catch (e) {
        FEATURES.forEach(function (f) { out[f.id] = f.id !== 'offline'; });
      }
      return out;
    }
    var flags = loadFeatures();
    var DICT_KEY = 'dock.dictionary.v1';
    function dictSettings() {
      try { return Object.assign({ lang: 'id', words: '' }, JSON.parse(localStorage.getItem(DICT_KEY) || '{}')); }
      catch (e) { return { lang: 'id', words: '' }; }
    }
    function dictionaryLang() { return dictSettings().lang || 'id'; }
    var offlineBadge = h('span', 'dock-offline-badge', 'Offline');
    offlineBadge.style.display = 'none';
    function featureOn(id) { return flags[id] !== false; }
    function setFeature(id, on) {
      flags[id] = !!on;
      try { localStorage.setItem(FEATURE_KEY, JSON.stringify(flags)); } catch (e) { /* quota */ }
      applyFeatures();
    }
    function applyFeatures() {
      if (commentsBtn) commentsBtn.style.display = featureOn('comments') ? '' : 'none';
      if (outlineBtn) outlineBtn.style.display = featureOn('outline') ? '' : 'none';
      if (peerBox) peerBox.style.display = featureOn('presence') ? '' : 'none';
      if (chatBtn) chatBtn.style.display = featureOn('ai') ? '' : 'none';
      if (!featureOn('ai') && chatPanel.classList.contains('on')) chatToggle(false);
      if (typeof presenceSource !== 'undefined' && !featureOn('presence') && presenceSource) {
        try { presenceSource.close(); } catch (e) { /* ignore */ }
        presenceSource = null;
        if (peerBox) peerBox.innerHTML = '';
      }
      if (typeof collabSource !== 'undefined' && !featureOn('collab') && collabSource) {
        try { collabSource.close(); } catch (e) { /* ignore */ }
        collabSource = null;
      }
      if (featureOn('presence') && cloud && typeof presenceStart === 'function') presenceStart();
      if (featureOn('collab') && cloud && typeof collabStart === 'function') collabStart();
      if (!featureOn('emptyState')) {
        var card = pages.querySelector('.dock-empty');
        if (card) card.remove();
      } else if (typeof renderEmptyState === 'function') {
        renderEmptyState();
      }
      var spellOn = featureOn('spellcheck') || featureOn('dictionary');
      Array.prototype.forEach.call(pages.querySelectorAll('.dock-p'), function (node) {
        node.spellcheck = spellOn;
      });
      try { document.documentElement.lang = dictionaryLang(); } catch (e) { /* no document */ }
      if (offlineBadge) offlineBadge.style.display = featureOn('offline') ? '' : 'none';
      if (featureOn('offline')) {
        if (presenceSource) { try { presenceSource.close(); } catch (e) {} presenceSource = null; }
        if (collabSource) { try { collabSource.close(); } catch (e) {} collabSource = null; }
      }
    }
    function buildFeatureSettings(card) {
      var box = h('div', 'dock-features');
      var head = h('h4', null, isIdUi ? 'Fitur' : 'Editor Features');
      box.appendChild(head);
      var grid = h('div', 'dock-feature-grid');
      box.appendChild(grid);
      FEATURES.forEach(function (f) {
        var row = h('label', 'dock-feature-row');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'dock-switch-input';
        cb.checked = featureOn(f.id);
        cb.setAttribute('data-feature', f.id);
        cb.addEventListener('change', function () { setFeature(f.id, cb.checked); });
        var txt = h('span', 'dock-feature-text');
        var name = h('b', null, f.label);
        var desc = h('span', 'dock-feature-desc', f.desc);
        txt.append(name, desc);
        var sw = h('span', 'dock-switch');
        row.append(cb, sw, txt);
        grid.appendChild(row);
      });
      // Dictionary: language + custom words, stored locally.
      var dict = h('div', 'dock-dict');
      var dictHead = h('h4', null, isIdUi ? 'Kamus' : 'Dictionary');
      var dictLang = document.createElement('select');
      [['en', 'English'], ['id', 'Bahasa Indonesia']].forEach(function (pair) {
        var o = document.createElement('option'); o.value = pair[0]; o.textContent = pair[1]; dictLang.appendChild(o);
      });
      dictLang.value = dictSettings().lang || (isIdUi ? 'id' : 'en');
      var dictWords = document.createElement('textarea');
      dictWords.rows = 2;
      dictWords.placeholder = isIdUi ? 'Kata kustom, pisahkan dengan koma atau baris baru' : 'Custom words, separated by commas or new lines';
      dictWords.value = dictSettings().words || '';
      function saveDict() {
        try { localStorage.setItem(DICT_KEY, JSON.stringify({ lang: dictLang.value, words: dictWords.value })); } catch (e) { /* quota */ }
        applyFeatures();
      }
      dictLang.addEventListener('change', saveDict);
      dictWords.addEventListener('change', saveDict);
      dict.append(dictHead, dictLang, dictWords);
      // Append Features & Dictionary BELOW AI Assistant so AI Connectors are visible immediately on open!
      card.appendChild(box);
      card.appendChild(dict);
    }
    // Hermes Slash-Command & Skill Palette (replaces crowded stacked chips)
    var SLASH_ITEMS = (cfg.locale === 'id') ? [
      { sec: 'Skills (Playbook Agen)', cmd: '/review', desc: 'Audit kontrak 4-role (Legal, Fact, Style, Drafter)', prompt: '/review' },
      { sec: 'Skills (Playbook Agen)', cmd: '/skill mail-merge-seal', desc: 'Pipeline Mail-Merge, setujui revisi & segel Ed25519', prompt: '/skill mail-merge-seal' },
      { sec: 'Skills (Playbook Agen)', cmd: '/skill executive-polish', desc: 'Rapikan tabel Executive, perbarui TOC & verifikasi', prompt: '/skill executive-polish' },
      { sec: 'Aksi Dokumen Cepat', cmd: '/audit', desc: 'Inspeksi penuh kata, tabel, tag, field, segel & verifikasi', prompt: 'audit dokumen ini' },
      { sec: 'Aksi Dokumen Cepat', cmd: '/watermark', desc: 'Pasang watermark CONFIDENTIAL diagonal OOXML', prompt: 'pasang watermark CONFIDENTIAL' },
      { sec: 'Aksi Dokumen Cepat', cmd: '/sign', desc: 'Tambahkan blok tanda tangan interaktif', prompt: 'tambah tanda tangan Authorized Signatory' },
      { sec: 'Aksi Dokumen Cepat', cmd: '/accept', desc: 'Setujui semua tracked changes', prompt: 'setujui semua perubahan' },
      { sec: 'Aksi Dokumen Cepat', cmd: '/seal', desc: 'Segel kriptografis Ed25519 + SHA-256', prompt: 'segel dokumen atas nama Hermes Legal' },
      { sec: 'Aksi Dokumen Cepat', cmd: '/toc', desc: 'Buat / perbarui Daftar Isi (TOC) otomatis', prompt: '/toc' },
      { sec: 'Aksi Dokumen Cepat', cmd: '/pdf', desc: 'Ekspor Pure-JS PDF 1.4 offline', prompt: 'ekspor pdf' },
      { sec: 'Toolkit Agen', cmd: '/tools', desc: 'Tampilkan seluruh 44 tools & 5 skills yang tersedia', prompt: '/tools' },
    ] : [
      { sec: 'Agent Skills (Playbooks)', cmd: '/review', desc: 'Run 4-role Contract & Legal Review (Legal, Fact, Style, Drafter)', prompt: '/review' },
      { sec: 'Agent Skills (Playbooks)', cmd: '/skill mail-merge-seal', desc: 'Mail-Merge, accept revisions & Ed25519 cryptographic seal', prompt: '/skill mail-merge-seal' },
      { sec: 'Agent Skills (Playbooks)', cmd: '/skill executive-polish', desc: 'Executive table styling, rebuild TOC & verify structure', prompt: '/skill executive-polish' },
      { sec: 'Quick Document Ops', cmd: '/audit', desc: 'Deep inspect words, tables, tags, fields, seal & verify', prompt: 'audit this document' },
      { sec: 'Quick Document Ops', cmd: '/watermark', desc: 'Apply diagonal OOXML CONFIDENTIAL watermark', prompt: 'set watermark CONFIDENTIAL' },
      { sec: 'Quick Document Ops', cmd: '/sign', desc: 'Insert interactive Signature field block', prompt: 'add signature Authorized Signatory' },
      { sec: 'Quick Document Ops', cmd: '/accept', desc: 'Accept all pending tracked changes', prompt: 'accept all changes' },
      { sec: 'Quick Document Ops', cmd: '/seal', desc: 'Sign tamper-evident Ed25519 + SHA-256 audit seal', prompt: 'seal document by Hermes Legal' },
      { sec: 'Quick Document Ops', cmd: '/toc', desc: 'Insert or rebuild Table of Contents from headings', prompt: '/toc' },
      { sec: 'Quick Document Ops', cmd: '/pdf', desc: 'Export offline Pure-JS PDF 1.4', prompt: 'export pdf' },
      { sec: 'Agent Toolkit', cmd: '/tools', desc: 'List all 44 agent tools & 5 built-in skills', prompt: '/tools' },
    ];

    function closeChatPop() {
      chatPop.classList.remove('on');
      chatPlusBtn.setAttribute('aria-expanded', 'false');
    }
    function renderChatPop(filter) {
      var q = String(filter || '').toLowerCase().replace(/^\//, '');
      chatPop.innerHTML = '';
      var matched = SLASH_ITEMS.filter(function (it) {
        return !q || it.cmd.toLowerCase().includes(q) || it.desc.toLowerCase().includes(q);
      });
      if (!matched.length) { closeChatPop(); return; }
      var lastSec = '';
      matched.forEach(function (it, idx) {
        if (it.sec !== lastSec) {
          lastSec = it.sec;
          chatPop.appendChild(h('div', 'dock-chat-pop-sec', it.sec));
        }
        var row = h('div', 'dock-chat-pop-item' + (idx === 0 ? ' sel' : ''), '');
        row.setAttribute('role', 'menuitem');
        row.tabIndex = 0;
        row.dataset.prompt = it.prompt;
        row.append(h('span', 'dock-chat-pop-cmd', it.cmd), h('span', 'dock-chat-pop-desc', it.desc));
        row.addEventListener('click', function () {
          closeChatPop();
          sendChatMessage(it.prompt);
        });
        chatPop.appendChild(row);
      });
      chatPop.classList.add('on');
      chatPlusBtn.setAttribute('aria-expanded', 'true');
    }
    chatPlusBtn.addEventListener('click', function () {
      if (chatPop.classList.contains('on')) closeChatPop();
      else renderChatPop('');
    });
    chatToolsPill.addEventListener('click', function () {
      if (chatPop.classList.contains('on')) closeChatPop();
      else renderChatPop('');
    });
    chatInput.addEventListener('input', function () {
      var val = chatInput.value || '';
      chatSend.classList.toggle('ready', val.trim().length > 0);
      if (val.startsWith('/')) renderChatPop(val);
      else closeChatPop();
    });

    var STANDALONE_AI_KEY = 'dock:ai-standalone';
    function readStandaloneAi() {
      try {
        var raw = localStorage.getItem(STANDALONE_AI_KEY);
        return raw ? JSON.parse(raw) : {};
      } catch (e) { return {}; }
    }
    function writeStandaloneAi(obj) {
      try { localStorage.setItem(STANDALONE_AI_KEY, JSON.stringify(obj || {})); } catch (e) { /* ignore */ }
    }

    var BROWSER_SKILLS = {
      'contract-review': { name: 'contract-review', title: 'Contract Risk & Clause Audit', description: '4-role Legal, Fact, Style & Drafter clause review.' },
      'mail-merge-seal': { name: 'mail-merge-seal', title: 'Mail-Merge, Seal & PDF Pipeline', description: 'Inspect template tags, accept revisions, apply Ed25519 seal, verify.' },
      'executive-polish': { name: 'executive-polish', title: 'Executive Formatting & TOC', description: 'Apply executive table preset, rebuild TOC, verify structure.' },
      'compliance-audit': { name: 'compliance-audit', title: 'Compliance & Cryptographic Audit', description: 'Verify integrity, Ed25519 seal, SDT fields, comments & watermark.' },
      'table-analytics': { name: 'table-analytics', title: 'Table Inspection & Verification', description: 'Enumerate all tables, check empty cells & header structure.' },
    };

    function runBrowserEditorialReview() {
      var snap = buildBrowserDocSnapshot();
      var fullText = DK.ops.docText(state.doc);
      var lower = fullText.toLowerCase();
      var findings = [];
      if (snap.blanks > 0) findings.push({ role: 'fact', severity: 'high', issue: snap.blanks + ' unresolved blank placeholder(s) (___) must be filled before signing' });
      if (snap.templateTags.length > 0) findings.push({ role: 'drafter', severity: 'medium', issue: snap.templateTags.length + ' unrendered Mail-Merge tag(s): ' + snap.templateTags.slice(0, 6).map(function (x) { return '`' + x + '`'; }).join(', ') });
      if (snap.trackedChanges > 0) findings.push({ role: 'style', severity: 'medium', issue: snap.trackedChanges + ' pending tracked revision(s) require accept/reject' });
      if (!snap.seal.sealed) findings.push({ role: 'legal', severity: 'low', issue: 'No cryptographic audit seal yet — run `/seal` before sharing' });
      if (/(agreement|contract|perjanjian|kontrak|pasal|clause|services|nda|msa)/i.test(lower)) {
        [
          ['Confidentiality / NDA', /(confidential|kerahasiaan|rahasia)/i],
          ['Payment / Fee terms', /(payment|invoice|fee|pembayaran|harga|biaya|net\s*\d+)/i],
          ['Termination clause', /(terminat|pengakhiran|pemutusan)/i],
          ['Governing law / Jurisdiction', /(governing law|jurisdiction|hukum|indonesia|arbitra)/i],
          ['Limitation of Liability', /(liability|indemnif|tanggung jawab|ganti rugi)/i],
        ].forEach(function (pair) {
          if (!pair[1].test(fullText)) findings.push({ role: 'legal', severity: 'medium', issue: 'Missing standard clause: **' + pair[0] + '**' });
        });
      }
      if (!findings.length) findings.push({ role: 'board', severity: 'info', issue: 'All automated Legal, Fact, Style, and Drafter checks passed cleanly.' });
      var score = Math.max(40, 100 - findings.filter(function (f) { return f.severity === 'high'; }).length * 20 - findings.filter(function (f) { return f.severity === 'medium'; }).length * 8 - findings.filter(function (f) { return f.severity === 'low'; }).length * 4);
      return { score: score, findings: findings };
    }

    function applyBrowserAiActions(actions) {
      if (!Array.isArray(actions) || !actions.length || !state.doc) return [];
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      var applied = [];
      snap();
      actions.forEach(function (a) {
        if (!a || !a.op) return;
        var args = Object.assign({}, a, (a.args && typeof a.args === 'object') ? a.args : {});
        switch (a.op) {
          case 'replace':
            if (typeof args.find === 'string' && typeof args.replace === 'string') {
              var n = DK.ops.replaceInDoc(state.doc, args.find, args.replace, {
                all: args.all !== false, trackInsert: true, trackDelete: true, author: 'dock-chat',
              });
              applied.push({ op: 'replace', replacements: n });
            }
            break;
          case 'insert_paragraph':
            if (typeof args.text === 'string') {
              var p = DK.ops.insertParagraph(state.doc, args.after_block_id || null, args.text, args.style || null);
              (p.runs || []).forEach(function (r) { r.insAuthor = 'dock-chat'; r.insDate = new Date().toISOString(); });
              applied.push({ op: 'insert_paragraph', id: p.id });
            }
            break;
          case 'format': {
            var hit = DK.ops.allParagraphs(state.doc).find(function (e) { return e.block.id === args.paragraph_id; });
            if (hit) {
              DK.ops.formatRange(hit.block, Number(args.start) || 0, Number(args.end) || 0, args);
              applied.push({ op: 'format', paragraph_id: args.paragraph_id });
            }
            break;
          }
          case 'clear_formatting': {
            var hitC = DK.ops.allParagraphs(state.doc).find(function (e) { return e.block.id === args.block_id; });
            if (hitC) { DK.ops.clearFormatting(hitC.block); applied.push({ op: 'clear_formatting', block_id: args.block_id }); }
            break;
          }
          case 'set_paragraph':
            if (args.block_id) {
              var pattrs = {};
              if (args.align) pattrs.jc = args.align;
              if (args.style !== undefined) pattrs.style = args.style === 'Normal' ? null : args.style;
              if (args.shading !== undefined) pattrs.shading = args.shading;
              if (args.indent_left !== undefined) pattrs.ind = { left: args.indent_left };
              if (args.line_spacing !== undefined) pattrs.spacing = { line: Math.round(args.line_spacing * 240), lineRule: 'auto' };
              DK.ops.setParagraphFormat(state.doc, args.block_id, pattrs);
              applied.push({ op: 'set_paragraph', block_id: args.block_id });
            }
            break;
          case 'set_list':
            if (args.block_id) {
              DK.ops.toggleList(state.doc, args.block_id, args.kind === 'none' ? null : (args.kind || 'bullet'));
              applied.push({ op: 'set_list', block_id: args.block_id });
            }
            break;
          case 'insert_table': {
            var rows = Math.max(1, Math.min(30, Number(args.rows) || 2));
            var cols = Math.max(1, Math.min(12, Number(args.cols) || 2));
            DK.ops.insertTable(state.doc, args.after_block_id || null, rows, cols, args.cells || '[cell]');
            applied.push({ op: 'insert_table', rows: rows, cols: cols });
            break;
          }
          case 'update_table_cell':
            if (docApiSession) {
              var tlist1 = docApiSession.tables.list();
              var tid1 = args.table_id || (tlist1[0] && tlist1[0].id);
              if (tid1) { docApiSession.tables.setCell({ tableId: tid1, row: Number(args.row) || 0, col: Number(args.col) || 0, text: String(args.text || ''), changeMode: 'tracked' }); applied.push({ op: 'update_table_cell' }); }
            }
            break;
          case 'add_table_row':
            if (docApiSession) {
              var tlist2 = docApiSession.tables.list();
              var tid2 = args.table_id || (tlist2[0] && tlist2[0].id);
              if (tid2) { docApiSession.tables.addRow({ tableId: tid2, cells: args.cells, afterRow: args.after_row }); applied.push({ op: 'add_table_row' }); }
            }
            break;
          case 'delete_table_row':
            if (docApiSession) {
              var tlist3 = docApiSession.tables.list();
              var tid3 = args.table_id || (tlist3[0] && tlist3[0].id);
              if (tid3) { docApiSession.tables.deleteRow({ tableId: tid3, row: Number(args.row) || 0 }); applied.push({ op: 'delete_table_row' }); }
            }
            break;
          case 'add_table_column':
            if (docApiSession) {
              var tlist4 = docApiSession.tables.list();
              var tid4 = args.table_id || (tlist4[0] && tlist4[0].id);
              if (tid4) { docApiSession.tables.addColumn({ tableId: tid4, cells: args.cells, afterCol: args.after_col }); applied.push({ op: 'add_table_column' }); }
            }
            break;
          case 'delete_block':
            if (args.block_id) { DK.ops.deleteBlock(state.doc, args.block_id); applied.push({ op: 'delete_block' }); }
            break;
          case 'insert_page_break':
            DK.ops.insertPageBreak(state.doc, args.after_block_id || null);
            applied.push({ op: 'insert_page_break' });
            break;
          case 'set_watermark':
            if (docApiSession && args.text) { docApiSession.watermark.set({ text: String(args.text), color: args.color || '#94a3b8', opacity: 0.22, diagonal: true }); applied.push({ op: 'set_watermark' }); }
            break;
          case 'remove_watermark':
            if (docApiSession) { docApiSession.watermark.remove(); applied.push({ op: 'remove_watermark' }); }
            break;
          case 'add_comment':
            if (docApiSession && args.text) {
              var paras = DK.ops.allParagraphs(state.doc);
              var bid = args.block_id || (paras[0] && paras[0].block.id);
              if (bid) { docApiSession.comments.add({ blockId: bid, text: String(args.text), author: args.author || 'dock-chat' }); applied.push({ op: 'add_comment' }); }
            }
            break;
          case 'reply_comment':
            if (docApiSession && args.text) {
              var c0 = state.doc.comments && state.doc.comments[0];
              var cid1 = args.comment_id !== undefined ? Number(args.comment_id) : (c0 ? c0.id : 0);
              docApiSession.comments.reply({ commentId: cid1, text: String(args.text), author: args.author || 'dock-chat' });
              applied.push({ op: 'reply_comment' });
            }
            break;
          case 'resolve_comment':
            if (docApiSession) {
              var c1 = state.doc.comments && state.doc.comments[0];
              var cid2 = args.comment_id !== undefined ? Number(args.comment_id) : (c1 ? c1.id : 0);
              docApiSession.comments.resolve({ commentId: cid2, resolved: args.resolved !== false });
              applied.push({ op: 'resolve_comment' });
            }
            break;
          case 'add_footnote':
            if (args.text) {
              var pf = DK.ops.allParagraphs(state.doc);
              var fbid = args.block_id || (pf[0] && pf[0].block.id);
              if (fbid) { DK.ops.addFootnote(state.doc, fbid, String(args.text)); applied.push({ op: 'add_footnote' }); }
            }
            break;
          case 'add_bookmark':
            if (docApiSession && args.name) {
              var pb = DK.ops.allParagraphs(state.doc);
              var bbid = args.block_id || (pb[0] && pb[0].block.id);
              if (bbid) { docApiSession.bookmarks.add({ blockId: bbid, name: String(args.name) }); applied.push({ op: 'add_bookmark' }); }
            }
            break;
          case 'update_toc':
            if (state.doc.toc) DK.ops.updateToc(state.doc);
            else DK.ops.insertToc(state.doc, args.after_block_id || null);
            applied.push({ op: 'update_toc' });
            break;
          case 'set_page_setup':
            DK.ops.setPage(state.doc, {
              orientation: args.orientation,
              size: args.size,
              marginTop: args.margin_top,
              marginBottom: args.margin_bottom,
              marginLeft: args.margin_left,
              marginRight: args.margin_right,
            });
            applied.push({ op: 'set_page_setup' });
            break;
          case 'create_field':
            if (docApiSession) {
              var ps = DK.ops.allParagraphs(state.doc);
              var targetId = args.block_id || (ps[ps.length - 1] && ps[ps.length - 1].block.id);
              var tag = String(args.tag || ('fld_' + Date.now().toString(36)));
              var ft = args.field_type || args.fieldType || 'text';
              docApiSession.fields.create({ blockId: targetId, tag: tag, alias: args.alias || tag, fieldType: ft, value: args.value, checked: args.checked, options: args.options });
              if (ft === 'signature' && args.signer) docApiSession.fields.set(tag, { signer: args.signer });
              applied.push({ op: 'create_field', tag: tag });
            }
            break;
          case 'set_field':
            if (docApiSession && args.tag) {
              docApiSession.fields.set(args.tag, args.signer ? { signer: args.signer } : (args.checked !== undefined ? Boolean(args.checked) : args.value));
              applied.push({ op: 'set_field', tag: args.tag });
            }
            break;
          case 'render_template':
            if (docApiSession && args.data) { docApiSession.renderTemplate(args.data); applied.push({ op: 'render_template' }); }
            break;
          case 'seal_document':
            if (docApiSession) { docApiSession.seal.sign({ signer: args.signer || cfg.author || 'DockAnything', note: args.note || 'Sealed via AI Chat' }); applied.push({ op: 'seal_document' }); }
            break;
          case 'accept_changes':
            DK.ops.acceptChanges(state.doc); applied.push({ op: 'accept_changes' });
            break;
          case 'reject_changes':
            DK.ops.rejectChanges(state.doc); applied.push({ op: 'reject_changes' });
            break;
          case 'set_header':
            if (args.text) { DK.docx.setHeaderFooter(state.doc, 'header', 'default', String(args.text)); applied.push({ op: 'set_header' }); }
            break;
          case 'set_footer':
            if (args.text) { DK.docx.setHeaderFooter(state.doc, 'footer', 'default', String(args.text), { pageNumber: true }); applied.push({ op: 'set_footer' }); }
            break;
          case 'style_table':
            if (docApiSession) {
              var tbls = docApiSession.tables.list();
              var tid = args.table_id || (tbls[0] && tbls[0].id);
              if (tid) { docApiSession.tables.applyStyle({ tableId: tid, style: args.style || 'executive' }); applied.push({ op: 'style_table' }); }
            }
            break;
        }
      });
      if (applied.length) {
        rerender();
        setDirty(true);
        if (typeof updateSealBadge === 'function') updateSealBadge();
        if (inspectorEl && inspectorEl.classList.contains('on')) renderInspector();
        dispatch(el, 'dock:change', { reason: 'chat' });
      }
      return applied;
    }

    function splitBrowserCompoundClauses(message) {
      var str = String(message || '').trim();
      if (!str) return [];
      if (/^(?:tambah(?:kan)?\s+paragraf|insert\s+paragraph|add\s+paragraph|tambah(?:kan)?\s+komentar|add\s+comment)\s*[:：]/i.test(str)) {
        return [str];
      }
      var parts = [];
      var cur = '';
      var quote = null;
      for (var i = 0; i < str.length; i++) {
        var ch = str[i];
        if (quote) {
          cur += ch;
          if (ch === quote) quote = null;
          continue;
        }
        if (ch === '"' || ch === "'" || ch === '“') {
          quote = ch === '“' ? '”' : ch;
          cur += ch;
          continue;
        }
        var rest = str.slice(i);
        var sep = /^(?:;\s*|\s*&&\s*|,\s*(?:lalu|kemudian|dan|then|and\s+then|and)\s+|\s+(?:lalu|kemudian|and\s+then)\s+|,\s+(?=(?:pasang|hapus|setujui|terima|tolak|segel|verifikasi|cek|tambah|ganti|ubah|atur|rapikan|audit|periksa|ringkas|ekspor|set|add|remove|accept|reject|seal|verify|check|replace|insert|style|audit|review|summarize|export)\b)|\s+(?:dan|and)\s+(?=(?:pasang|hapus|setujui|terima|tolak|segel|verifikasi|cek|tambah|ganti|ubah|atur|rapikan|audit|periksa|ringkas|ekspor|set|add|remove|accept|reject|seal|verify|check|replace|insert|style|audit|review|summarize|export)\b))/i.exec(rest);
        if (sep && cur.trim()) {
          parts.push(cur.trim());
          cur = '';
          i += sep[0].length - 1;
          continue;
        }
        cur += ch;
      }
      if (cur.trim()) parts.push(cur.trim());
      return parts.length ? parts : [str];
    }

    function buildBrowserDocSnapshot() {
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      var wc = DK.ops.wordCount(state.doc);
      var paras = DK.ops.allParagraphs(state.doc);
      var fullText = DK.ops.docText(state.doc);
      var st = docApiSession ? docApiSession.stats() : {};
      var seal = docApiSession ? docApiSession.seal.verify() : { sealed: false, valid: false };
      var wm = docApiSession ? docApiSession.watermark.get() : null;
      var fields = docApiSession ? docApiSession.fields.list() : [];
      var blanks = (fullText.match(/_{3,}/g) || []).length;
      var tags = (fullText.match(/\{\{[^}]+\}\}/g) || []).filter(function (v, idx, a) { return a.indexOf(v) === idx; });
      return {
        words: wc.words,
        chars: wc.chars,
        paragraphs: paras.length,
        tables: st.tables || 0,
        trackedChanges: st.trackedChanges || 0,
        comments: (state.doc.comments || []).length,
        fields: fields,
        watermark: wm && wm.text ? wm.text : null,
        seal: seal,
        blanks: blanks,
        templateTags: tags,
        structure: paras.map(function (e, i) {
          return { index: i, id: e.block.id, style: e.block.style || 'Normal', text: DK.ops.paragraphText(e.block).slice(0, 260) };
        }),
      };
    }

    function runOfflineBrowserIntentSingle(text) {
      var t0 = Date.now();
      var msg = String(text || '').trim();
      var lower = msg.toLowerCase();
      var isId = /\b(ringkas|jumlah|kata|struktur|daftar|cari|ganti|tambah|pasang|hapus|setujui|tolak|segel|verifikasi|ekspor|paragraf|dokumen|periksa|rapikan)\b/.test(lower);
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      var wc = DK.ops.wordCount(state.doc);
      var paras = DK.ops.allParagraphs(state.doc);
      var elapsed = function () { return Math.max(1, Date.now() - t0); };

      if (/^\/(?:tools|help|bantuan)\b|^(?:list|daftar)\s+tools/i.test(msg)) {
        var cats = {};
        BROWSER_AGENT_TOOLS.forEach(function (tDef) {
          var c = tDef.category || 'core';
          if (!cats[c]) cats[c] = [];
          cats[c].push('`' + tDef.name + '`');
        });
        var linesT = [
          '### DockAnything Agent Toolkit (' + BROWSER_AGENT_TOOLS.length + ' tools · ' + Object.keys(BROWSER_SKILLS).length + ' skills)',
        ];
        Object.keys(cats).forEach(function (c) {
          linesT.push('• **' + c + '** (' + cats[c].length + '): ' + cats[c].join(', '));
        });
        linesT.push('• **skills**: ' + Object.keys(BROWSER_SKILLS).map(function (k) { return '`' + k + '`'; }).join(', '));
        return {
          reply: linesT.join('\n'),
          actions: [],
          trace: [{ step: 1, tool: 'list_tools', ok: true, summary: BROWSER_AGENT_TOOLS.length + ' tools · 5 skills', duration_ms: elapsed() }],
        };
      }
      if (/^(?:\/review|editorial\s+review|legal\s+review|review\s+kontrak|audit\s+kontrak)/i.test(msg)) {
        var rev = runBrowserEditorialReview();
        var linesR = ['### Editorial & Legal Review — **' + rev.score + '/100**'];
        rev.findings.forEach(function (f) {
          linesR.push('• **[' + f.role.toUpperCase() + ' · ' + f.severity + ']** ' + f.issue);
        });
        return {
          reply: linesR.join('\n'),
          actions: [],
          trace: [
            { step: 1, tool: 'load_skill', kind: 'skill', ok: true, summary: 'contract-review', duration_ms: 2 },
            { step: 2, tool: 'editorial_review', ok: true, summary: 'score ' + rev.score + '/100 · ' + rev.findings.length + ' findings', duration_ms: Math.max(3, elapsed()) },
          ],
        };
      }
      var skM = /^(?:\/skill\s+|load\s+skill\s+|pakai\s+skill\s+)([a-z0-9_-]+)/i.exec(msg);
      if (skM && BROWSER_SKILLS[skM[1].toLowerCase()]) {
        var skName = skM[1].toLowerCase();
        var skObj = BROWSER_SKILLS[skName];
        if (skName === 'mail-merge-seal') {
          return {
            reply: '**' + skObj.title + '** completed — accepted tracked revisions and applied Ed25519 + SHA-256 audit seal.',
            actions: [{ op: 'accept_changes', args: {} }, { op: 'seal_document', args: { signer: 'Hermes Legal' } }],
            trace: [
              { step: 1, tool: 'load_skill', kind: 'skill', ok: true, summary: skName, duration_ms: 2 },
              { step: 2, tool: 'accept_changes', ok: true, summary: 'tracked revisions accepted', duration_ms: 3 },
              { step: 3, tool: 'seal_document', ok: true, summary: 'Ed25519+SHA-256 · Hermes Legal', duration_ms: 5 },
            ],
          };
        }
        if (skName === 'executive-polish') {
          return {
            reply: '**' + skObj.title + '** completed — applied `executive` table style and rebuilt Table of Contents.',
            actions: [{ op: 'style_table', args: { style: 'executive' } }, { op: 'update_toc', args: {} }],
            trace: [
              { step: 1, tool: 'load_skill', kind: 'skill', ok: true, summary: skName, duration_ms: 2 },
              { step: 2, tool: 'style_table', ok: true, summary: 'executive preset', duration_ms: 3 },
              { step: 3, tool: 'update_toc', ok: true, summary: 'headings synced', duration_ms: 4 },
            ],
          };
        }
        var rev2 = runBrowserEditorialReview();
        return {
          reply: ['### ' + skObj.title + ' (`' + skName + '`)', skObj.description].concat(rev2.findings.map(function (f) { return '• **[' + f.role.toUpperCase() + ']** ' + f.issue; })).join('\n'),
          actions: [],
          trace: [
            { step: 1, tool: 'load_skill', kind: 'skill', ok: true, summary: skName, duration_ms: 2 },
            { step: 2, tool: 'editorial_review', ok: true, summary: 'score ' + rev2.score + '/100', duration_ms: Math.max(3, elapsed()) },
          ],
        };
      }
      if (/^(?:\/toc|update\s+toc|perbarui\s+(?:daftar\s+isi|toc)|buat\s+daftar\s+isi)/i.test(msg)) {
        return { reply: isId ? 'Daftar isi (TOC) diperbarui dari heading dokumen.' : 'Table of Contents rebuilt from document headings.', actions: [{ op: 'update_toc', args: {} }] };
      }
      if (/^(?:\/audit|audit|periksa|review|cek\s+(?:kualitas|dokumen|lengkap)|inspect\s+doc)/i.test(msg)) {
        var snap = buildBrowserDocSnapshot();
        var tagList = snap.templateTags.length ? snap.templateTags.map(function (tg) { return '`' + tg + '`'; }).join(' ') : (isId ? 'tidak ada' : 'none');
        var lines = isId
          ? [
              '**Audit Dokumen** (' + snap.words + ' kata · ' + snap.paragraphs + ' paragraf · ' + snap.tables + ' tabel)',
              '• **Placeholder kosong:** `' + snap.blanks + '` · **Mail-Merge:** ' + tagList,
              '• **Revisi tracked:** `' + snap.trackedChanges + '` · **Komentar:** `' + snap.comments + '` · **Field:** `' + snap.fields.length + '`',
              '• **Watermark:** ' + (snap.watermark ? '`' + snap.watermark + '`' : 'tidak ada') + ' · **Segel:** ' + (snap.seal.sealed ? (snap.seal.valid ? '**VALID** (`' + snap.seal.signer + '`)' : '**TIDAK VALID**') : 'belum disegel'),
            ]
          : [
              '**Document Audit** (' + snap.words + (snap.words === 1 ? ' word · ' : ' words · ') + snap.paragraphs + (snap.paragraphs === 1 ? ' paragraph · ' : ' paragraphs · ') + snap.tables + (snap.tables === 1 ? ' table)' : ' tables)'),
              '• **Blank placeholders:** `' + snap.blanks + '` · **Mail-Merge tags:** ' + tagList,
              '• **Tracked changes:** `' + snap.trackedChanges + '` · **Comments:** `' + snap.comments + '` · **Fields:** `' + snap.fields.length + '`',
              '• **Watermark:** ' + (snap.watermark ? '`' + snap.watermark + '`' : 'none') + ' · **Audit seal:** ' + (snap.seal.sealed ? (snap.seal.valid ? '**VALID** (`' + snap.seal.signer + '`)' : '**INVALID**') : 'unsealed'),
            ];
        return {
          reply: lines.join('\n'),
          actions: [],
          trace: [{ step: 1, tool: 'inspect_document', ok: true, summary: snap.words + 'w · ' + snap.tables + ' tbl · ' + snap.trackedChanges + ' tracked', duration_ms: elapsed() }],
        };
      }
      var stM = /^(?:rapikan|format|style)\s+(?:tabel|table)(?:\s+(executive|minimal|striped|accent))?$/i.exec(msg);
      if (stM) {
        var stName = (stM[1] || 'executive').toLowerCase();
        return { reply: isId ? 'Gaya tabel `' + stName + '` diterapkan.' : 'Applied `' + stName + '` style to table.', actions: [{ op: 'style_table', args: { style: stName } }] };
      }
      if (/^(?:\/pdf|(?:ekspor|export)\s+pdf)\b/i.test(msg)) {
        doExportPdf();
        return {
          reply: isId ? 'PDF native (**Pure-JS PDF 1.4**) berhasil dibuat dan diunduh secara offline.' : 'Native **Pure-JS PDF 1.4** generated and downloaded offline.',
          actions: [],
          trace: [{ step: 1, tool: 'export_pdf', ok: true, summary: 'Pure-JS PDF 1.4 offline', duration_ms: elapsed() }],
        };
      }
      if (/^(?:hapus|remove|clear|delete)\s+watermark\b/i.test(msg)) {
        return { reply: isId ? 'Watermark dihapus.' : 'Watermark removed.', actions: [{ op: 'remove_watermark', args: {} }] };
      }
      var wmM = /^(?:\/watermark|pasang|tambah(?:kan)?|atur|set|add)\s+watermark\s*[:：]?\s*(.+)$/i.exec(msg);
      if (wmM && wmM[1]) {
        var wt = wmM[1].trim().replace(/^["“”'‘’]|["“”'‘’]$/g, '');
        return { reply: isId ? 'Watermark `' + wt + '` diterapkan.' : 'Applied `' + wt + '` watermark.', actions: [{ op: 'set_watermark', args: { text: wt } }] };
      }
      if (/^(?:\/accept|(?:setujui|terima|accept)\s+(?:(?:semua|all)\s+)?(?:perubahan|revisi|tracked\s*changes?|changes?))/i.test(msg)) {
        return { reply: isId ? 'Semua tracked changes disetujui.' : 'All tracked changes accepted.', actions: [{ op: 'accept_changes', args: {} }] };
      }
      if (/^(?:tolak|reject)\s+(?:(?:semua|all)\s+)?(?:perubahan|revisi|tracked\s*changes?|changes?)/i.test(msg)) {
        return { reply: isId ? 'Semua tracked changes ditolak.' : 'All tracked changes rejected.', actions: [{ op: 'reject_changes', args: {} }] };
      }
      if (/^(?:verifikasi|cek|verify|check)\s+(?:segel|seal)/i.test(msg)) {
        var v = docApiSession ? docApiSession.seal.verify() : { sealed: false };
        return {
          reply: v.sealed
            ? (v.valid ? (isId ? 'Segel **VALID** (`' + v.algorithm + '`, digest `' + v.expectedDigest.slice(0, 16) + '…`). Dokumen utuh.' : 'Seal **VALID** (`' + v.algorithm + '`, digest `' + v.expectedDigest.slice(0, 16) + '…`). Document intact.') : ('**ALERT:** ' + v.summary))
            : (isId ? 'Dokumen belum disegel. Ketik `/seal` untuk menandatangani.' : 'Document not sealed yet. Type `/seal` to sign.'),
          actions: [],
          trace: [{ step: 1, tool: 'verify_seal', ok: Boolean(v.valid), summary: v.sealed ? (v.valid ? 'VALID' : 'TAMPERED') : 'unsealed', duration_ms: elapsed() }],
        };
      }
      var sealM = /^(?:\/seal|(?:segel|seal)(?:\s+dokumen|\s+document)?)(?:\s+(?:atas\s+nama|oleh|by|as)\s+(.+))?$/i.exec(msg);
      if (sealM) {
        var sn = (sealM[1] || '').trim().replace(/^["“”'‘’]|["“”'‘’]$/g, '') || cfg.author || 'DockAnything Legal';
        return { reply: isId ? 'Dokumen disegel secara kriptografis atas nama **' + sn + '**.' : 'Document cryptographically sealed by **' + sn + '**.', actions: [{ op: 'seal_document', args: { signer: sn } }] };
      }
      var cmtM = /^(?:tambah(?:kan)?\s+komentar|add\s+comment|komentar)\s*[:：]\s*(.+)$/i.exec(msg);
      if (cmtM && cmtM[1]) {
        return { reply: isId ? 'Komentar ditambahkan.' : 'Comment added.', actions: [{ op: 'add_comment', args: { text: cmtM[1].trim() } }] };
      }
      var fnM = /^(?:tambah(?:kan)?\s+catatan\s+kaki|add\s+footnote)\s*[:：]\s*(.+)$/i.exec(msg);
      if (fnM && fnM[1]) {
        return { reply: isId ? 'Catatan kaki ditambahkan.' : 'Footnote added.', actions: [{ op: 'add_footnote', args: { text: fnM[1].trim() } }] };
      }
      var sigM = /^(?:\/sign|(?:tambah(?:kan)?\s+(?:blok\s+)?tanda\s+tangan|add\s+signature(?:\s+block)?))(?:\s*[:：]?\s*(.+))?$/i.exec(msg);
      if (sigM) {
        var who = (sigM[1] || '').trim().replace(/^["“”'‘’]|["“”'‘’]$/g, '') || 'Authorized Signatory';
        return { reply: isId ? 'Blok tanda tangan ditambahkan untuk **' + who + '**.' : 'Added signature block for **' + who + '**.', actions: [{ op: 'create_field', args: { tag: 'sig_' + Date.now().toString(36), alias: who, field_type: 'signature', signer: who } }] };
      }
      var repM = /(?:ganti|replace|ubah)\s+(?:["“”'‘’]([^"“”'‘’]+)["“”'‘’]|(\S+))\s+(?:dengan|menjadi|with|to)\s+(?:["“”'‘’]([^"“”'‘’]+)["“”'‘’]|(.+?))\s*$/i.exec(msg);
      if (repM) {
        var f = (repM[1] || repM[2] || '').trim();
        var r = (repM[3] || repM[4] || '').trim();
        if (f && r) return { reply: isId ? 'Mengganti `' + f + '` → `' + r + '` (tracked change).' : 'Replacing `' + f + '` → `' + r + '` (tracked change).', actions: [{ op: 'replace', args: { find: f, replace: r, all: true } }] };
      }
      var tblM = /(?:tambah(?:kan)?\s+tabel|insert\s+table|add\s+table)\s+(\d+)\s*[x×]\s*(\d+)/i.exec(msg);
      if (tblM) {
        return { reply: isId ? 'Tabel `' + tblM[1] + 'x' + tblM[2] + '` disisipkan.' : 'Inserted `' + tblM[1] + 'x' + tblM[2] + '` table.', actions: [{ op: 'insert_table', args: { rows: Number(tblM[1]), cols: Number(tblM[2]) } }] };
      }
      var insM = /(?:tambah(?:kan)?(?:\s+paragraf|\s+kalimat)?|insert(?:\s+a)?\s+paragraph|add(?:\s+a)?\s+paragraph)\s*[:：]?\s*(.+)$/i.exec(msg);
      if (insM && insM[1] && insM[1].trim().length > 1) {
        return { reply: isId ? 'Paragraf baru ditambahkan (tracked).' : 'Added new paragraph (tracked).', actions: [{ op: 'insert_paragraph', args: { text: insM[1].trim() } }] };
      }
      if (/(jumlah kata|hitung kata|word ?count|how many words)/i.test(lower)) {
        return { reply: isId ? ('Dokumen memiliki **' + wc.words + ' kata**, ' + wc.chars + ' karakter, ' + paras.length + ' paragraf.') : ('Document has **' + wc.words + ' words**, ' + wc.chars + ' chars, ' + paras.length + ' paragraphs.'), actions: [] };
      }
      if (/(struktur|structure|outline)/i.test(lower)) {
        var lines2 = paras.slice(0, 12).map(function (e, i) { return (i + 1) + '. `' + (e.block.style || 'Normal') + '` ' + DK.ops.paragraphText(e.block).slice(0, 80); });
        return { reply: (isId ? '**Struktur dokumen:**\n' : '**Document structure:**\n') + lines2.join('\n'), actions: [] };
      }
      if (/(ringkas|summary|summar|apa isi|describe)/i.test(lower)) {
        var heads = paras.filter(function (e) { return /^(Title|Heading)/.test(e.block.style || ''); }).map(function (e) { return '• ' + DK.ops.paragraphText(e.block); });
        var st2 = docApiSession ? docApiSession.stats() : {};
        return {
          reply: (isId ? '**Ringkasan:** ' : '**Summary:** ') + wc.words + (isId ? ' kata, ' : ' words, ') + paras.length + (isId ? ' paragraf, ' : ' paragraphs, ') + (st2.tables || 0) + (isId ? ' tabel, ' : ' tables, ') + (st2.trackedChanges || 0) + ' tracked changes.' + (heads.length ? '\n' + heads.join('\n') : ''),
          actions: [],
        };
      }
      return {
        reply: isId
          ? 'Ketik `/` atau klik `+` untuk menjalankan **44 tools & 5 skills** — atau beri perintah berantai seperti: `pasang watermark CONFIDENTIAL, setujui semua perubahan, dan segel dokumen`.'
          : 'Type `/` or click `+` to run **44 agent tools & 5 skills** — or chain commands like `set watermark CONFIDENTIAL, accept all changes, and seal document`.',
        actions: [],
      };
    }

    function runOfflineBrowserIntent(text) {
      var clauses = splitBrowserCompoundClauses(text);
      if (clauses.length > 1) {
        var replies = [];
        var actions = [];
        var trace = [];
        clauses.forEach(function (clause) {
          var t0 = Date.now();
          var sub = runOfflineBrowserIntentSingle(clause);
          var ms = Math.max(2, Date.now() - t0);
          if (sub.reply) replies.push(sub.reply);
          (sub.actions || []).forEach(function (act) {
            actions.push(act);
            trace.push({ step: trace.length + 1, tool: act.op, ok: true, summary: clause.slice(0, 48), duration_ms: ms });
          });
          if (!sub.actions || !sub.actions.length) {
            (sub.trace || [{ tool: 'inspect_document', ok: true, summary: clause.slice(0, 48), duration_ms: ms }]).forEach(function (tr) {
              trace.push({ step: trace.length + 1, tool: tr.tool, kind: tr.kind, ok: tr.ok !== false, summary: tr.summary, duration_ms: tr.duration_ms || ms });
            });
          }
        });
        return { reply: replies.join('\n'), actions: actions, trace: trace };
      }
      return runOfflineBrowserIntentSingle(text);
    }

    var BROWSER_AGENT_TOOLS = [
      // Inspect & Search (9)
      { name: 'inspect_document', category: 'inspect', description: 'Inspect words, tables, tracked changes, fields, watermark, seal, template tags.', parameters: { type: 'object', properties: {} } },
      { name: 'read_document', category: 'inspect', description: 'Read paragraph text by block_id or slice.', parameters: { type: 'object', properties: { block_id: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } } } },
      { name: 'search_document', category: 'inspect', description: 'Search text or regex across paragraphs.', parameters: { type: 'object', properties: { query: { type: 'string' }, regex: { type: 'boolean' } }, required: ['query'] } },
      { name: 'verify_document', category: 'inspect', description: 'Check unresolved placeholders, empty cells, and tracked changes.', parameters: { type: 'object', properties: {} } },
      { name: 'verify_seal', category: 'inspect', description: 'Verify Ed25519 + SHA-256 cryptographic seal.', parameters: { type: 'object', properties: {} } },
      { name: 'list_fields', category: 'inspect', description: 'List all interactive SDT form fields.', parameters: { type: 'object', properties: {} } },
      { name: 'list_comments', category: 'inspect', description: 'List review comment threads.', parameters: { type: 'object', properties: {} } },
      { name: 'list_tracked_changes', category: 'inspect', description: 'List pending tracked insertions/deletions.', parameters: { type: 'object', properties: {} } },
      { name: 'list_tables', category: 'inspect', description: 'List all tables and dimensions.', parameters: { type: 'object', properties: {} } },
      // Write & Format (13)
      { name: 'replace', category: 'write', description: 'Tracked find-and-replace.', parameters: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' }, all: { type: 'boolean' } }, required: ['find', 'replace'] } },
      { name: 'insert_paragraph', category: 'write', description: 'Insert a tracked paragraph.', parameters: { type: 'object', properties: { text: { type: 'string' }, after_block_id: { type: 'string' }, style: { type: 'string' } }, required: ['text'] } },
      { name: 'delete_block', category: 'write', description: 'Delete block by block_id.', parameters: { type: 'object', properties: { block_id: { type: 'string' } }, required: ['block_id'] } },
      { name: 'format', category: 'write', description: 'Format text range (bold, italic, underline, color, size).', parameters: { type: 'object', properties: { paragraph_id: { type: 'string' }, start: { type: 'number' }, end: { type: 'number' }, bold: { type: 'boolean' }, italic: { type: 'boolean' }, color: { type: 'string' } }, required: ['paragraph_id', 'start', 'end'] } },
      { name: 'clear_formatting', category: 'write', description: 'Clear direct inline formatting on a block.', parameters: { type: 'object', properties: { block_id: { type: 'string' } }, required: ['block_id'] } },
      { name: 'set_paragraph', category: 'write', description: 'Set alignment, style, shading, or spacing.', parameters: { type: 'object', properties: { block_id: { type: 'string' }, align: { type: 'string' }, style: { type: 'string' }, shading: { type: 'string' } }, required: ['block_id'] } },
      { name: 'set_list', category: 'write', description: 'Toggle bullet/number/none list style.', parameters: { type: 'object', properties: { block_id: { type: 'string' }, kind: { type: 'string' } }, required: ['block_id', 'kind'] } },
      { name: 'insert_table', category: 'write', description: 'Insert a table with optional 2D cells.', parameters: { type: 'object', properties: { rows: { type: 'number' }, cols: { type: 'number' }, cells: { type: 'array', items: { type: 'array', items: { type: 'string' } } } }, required: ['rows', 'cols'] } },
      { name: 'style_table', category: 'write', description: 'Style a table (executive, minimal, striped, accent).', parameters: { type: 'object', properties: { table_id: { type: 'string' }, style: { type: 'string' } } } },
      { name: 'update_table_cell', category: 'write', description: 'Update a cell in a table.', parameters: { type: 'object', properties: { table_id: { type: 'string' }, row: { type: 'number' }, col: { type: 'number' }, text: { type: 'string' } }, required: ['row', 'col', 'text'] } },
      { name: 'add_table_row', category: 'write', description: 'Append or insert a row in a table.', parameters: { type: 'object', properties: { table_id: { type: 'string' }, cells: { type: 'array', items: { type: 'string' } } } } },
      { name: 'delete_table_row', category: 'write', description: 'Delete a row from a table.', parameters: { type: 'object', properties: { table_id: { type: 'string' }, row: { type: 'number' } }, required: ['row'] } },
      { name: 'add_table_column', category: 'write', description: 'Add a column to a table.', parameters: { type: 'object', properties: { table_id: { type: 'string' }, cells: { type: 'array', items: { type: 'string' } } } } },
      // Parts & Layout (7)
      { name: 'set_header', category: 'layout', description: 'Set document header text.', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      { name: 'set_footer', category: 'layout', description: 'Set document footer text.', parameters: { type: 'object', properties: { text: { type: 'string' }, page_number: { type: 'boolean' } }, required: ['text'] } },
      { name: 'add_footnote', category: 'layout', description: 'Attach an OOXML footnote.', parameters: { type: 'object', properties: { block_id: { type: 'string' }, text: { type: 'string' } }, required: ['text'] } },
      { name: 'add_bookmark', category: 'layout', description: 'Add a named bookmark.', parameters: { type: 'object', properties: { block_id: { type: 'string' }, name: { type: 'string' } }, required: ['name'] } },
      { name: 'update_toc', category: 'layout', description: 'Insert or rebuild Table of Contents.', parameters: { type: 'object', properties: { after_block_id: { type: 'string' } } } },
      { name: 'set_page_setup', category: 'layout', description: 'Set orientation, paper size, or margins.', parameters: { type: 'object', properties: { orientation: { type: 'string' }, size: { type: 'string' } } } },
      { name: 'insert_page_break', category: 'layout', description: 'Insert a page break.', parameters: { type: 'object', properties: { after_block_id: { type: 'string' } } } },
      // Review & Governance (6)
      { name: 'add_comment', category: 'review', description: 'Add a review comment.', parameters: { type: 'object', properties: { text: { type: 'string' }, block_id: { type: 'string' } }, required: ['text'] } },
      { name: 'reply_comment', category: 'review', description: 'Reply to an existing comment.', parameters: { type: 'object', properties: { comment_id: { type: 'number' }, text: { type: 'string' } }, required: ['text'] } },
      { name: 'resolve_comment', category: 'review', description: 'Resolve or reopen a comment thread.', parameters: { type: 'object', properties: { comment_id: { type: 'number' }, resolved: { type: 'boolean' } } } },
      { name: 'accept_changes', category: 'review', description: 'Accept all tracked changes.', parameters: { type: 'object', properties: {} } },
      { name: 'reject_changes', category: 'review', description: 'Reject all tracked changes.', parameters: { type: 'object', properties: {} } },
      { name: 'editorial_review', category: 'review', description: 'Run 4-role Editorial & Legal Board review.', parameters: { type: 'object', properties: {} } },
      // Enterprise, Templates & Security (6)
      { name: 'set_watermark', category: 'enterprise', description: 'Set page watermark text.', parameters: { type: 'object', properties: { text: { type: 'string' }, color: { type: 'string' } }, required: ['text'] } },
      { name: 'remove_watermark', category: 'enterprise', description: 'Remove page watermark.', parameters: { type: 'object', properties: {} } },
      { name: 'create_field', category: 'enterprise', description: 'Add interactive field (text, checkbox, dropdown, date, signature).', parameters: { type: 'object', properties: { tag: { type: 'string' }, alias: { type: 'string' }, field_type: { type: 'string' }, signer: { type: 'string' }, value: { type: 'string' } }, required: ['tag', 'field_type'] } },
      { name: 'set_field', category: 'enterprise', description: 'Fill or sign an existing field by tag.', parameters: { type: 'object', properties: { tag: { type: 'string' }, value: { type: 'string' }, signer: { type: 'string' } }, required: ['tag'] } },
      { name: 'render_template', category: 'enterprise', description: 'Run Mail-Merge with JSON data.', parameters: { type: 'object', properties: { data: { type: 'object' } }, required: ['data'] } },
      { name: 'seal_document', category: 'enterprise', description: 'Sign & seal document cryptographically.', parameters: { type: 'object', properties: { signer: { type: 'string' }, note: { type: 'string' } } } },
      // Hermes Meta-Tools (3)
      { name: 'load_skill', category: 'agent', description: 'Load a built-in document playbook skill.', parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
      { name: 'todo_plan', category: 'agent', description: 'Create a structured multi-step workflow plan.', parameters: { type: 'object', properties: { steps: { type: 'array', items: { type: 'string' } } }, required: ['steps'] } },
      { name: 'list_tools', category: 'agent', description: 'List all 44 tools & 5 built-in skills.', parameters: { type: 'object', properties: {} } },
    ];

    function runStandaloneBrowserChat(text) {
      var saved = readStandaloneAi();
      var baseUrl = String(saved.baseUrl || '').replace(/\/+$/, '');
      var model = String(saved.model || '');
      var apiKey = String(saved.apiKey || '');
      var isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|::1)/i.test(baseUrl);
      if (baseUrl && model && (apiKey || isLocal)) {
        var snap = buildBrowserDocSnapshot();
        var maxTurns = chatEffortLevel === 'High' ? 8 : (chatEffortLevel === 'Low' ? 3 : 6);
        var sysPrompt = 'You are DockAnything AI (Hermes-class agent) inside a DOCX editor with 44 native document tools and 5 skills. Call tools directly to inspect, edit, review, and seal the document. If tools are unavailable, reply with JSON ONLY: {"reply":"...","actions":[{"op":"...","args":{...}}]}.';
        var usrMsg = 'Document snapshot: ' + JSON.stringify({ words: snap.words, tables: snap.tables, trackedChanges: snap.trackedChanges, watermark: snap.watermark, seal: snap.seal.sealed, templateTags: snap.templateTags }) + '\nStructure: ' + JSON.stringify(snap.structure) + '\nUser request: ' + text;
        var hdrs = { 'Content-Type': 'application/json' };
        if (apiKey) hdrs.Authorization = 'Bearer ' + apiKey;
        if (/openrouter\.ai/i.test(baseUrl)) { hdrs['HTTP-Referer'] = window.location.origin || 'https://dockanything.dev'; hdrs['X-Title'] = 'DockAnything'; }
        var toolsPayload = BROWSER_AGENT_TOOLS.map(function (tDef) { return { type: 'function', function: { name: tDef.name, description: tDef.description, parameters: tDef.parameters } }; });
        var messages = [{ role: 'system', content: sysPrompt }].concat(chatHistory.slice(-6), [{ role: 'user', content: usrMsg }]);
        var trace = [];
        var allApplied = [];
        var useTools = true;
        var turns = 0;

        function nextTurn() {
          turns++;
          var bodyObj = { model: model, temperature: 0.2, messages: messages };
          if (useTools) { bodyObj.tools = toolsPayload; bodyObj.tool_choice = 'auto'; }
          return fetch(baseUrl + '/chat/completions', {
            method: 'POST',
            headers: hdrs,
            body: JSON.stringify(bodyObj),
          }).then(function (r) {
            if (!r.ok) {
              if (useTools && (r.status === 400 || r.status === 422)) {
                useTools = false;
                turns--;
                return nextTurn();
              }
              throw new Error('HTTP ' + r.status);
            }
            return r.json();
          }).then(function (data) {
            if (data && data.ok !== undefined && data.reply !== undefined) return data;
            var msgObj = data && data.choices && data.choices[0] && data.choices[0].message;
            var tcs = msgObj && Array.isArray(msgObj.tool_calls) && msgObj.tool_calls.length ? msgObj.tool_calls : null;
            if (tcs && turns < maxTurns) {
              messages.push({ role: 'assistant', content: msgObj.content || '', tool_calls: tcs });
              tcs.forEach(function (tc) {
                var t0 = Date.now();
                var fnName = tc.function && tc.function.name;
                var fnArgs = {};
                try { fnArgs = typeof tc.function.arguments === 'string' ? JSON.parse(tc.function.arguments || '{}') : (tc.function.arguments || {}); } catch (e) { fnArgs = {}; }
                var resObj;
                var kind = 'tool';
                var sumTxt = 'ok';
                var okFlag = true;
                if (fnName === 'inspect_document') {
                  var s2 = buildBrowserDocSnapshot();
                  resObj = { words: s2.words, paragraphs: s2.paragraphs, tables: s2.tables, trackedChanges: s2.trackedChanges, watermark: s2.watermark, seal: s2.seal, blanks: s2.blanks, templateTags: s2.templateTags };
                  sumTxt = s2.words + 'w · ' + s2.trackedChanges + ' tracked';
                } else if (fnName === 'read_document') {
                  var ps2 = DK.ops.allParagraphs(state.doc);
                  var slice2 = ps2.slice(Number(fnArgs.offset) || 0, (Number(fnArgs.offset) || 0) + (Number(fnArgs.limit) || 25)).map(function (e, i) { return { id: e.block.id, text: DK.ops.paragraphText(e.block) }; });
                  resObj = { total: ps2.length, paragraphs: slice2 };
                  sumTxt = slice2.length + '/' + ps2.length + ' paragraphs';
                } else if (fnName === 'search_document') {
                  var q2 = String(fnArgs.query || '').toLowerCase();
                  var m2 = DK.ops.allParagraphs(state.doc).filter(function (e) { return DK.ops.paragraphText(e.block).toLowerCase().includes(q2); }).map(function (e) { return { id: e.block.id, text: DK.ops.paragraphText(e.block).slice(0, 120) }; });
                  resObj = { count: m2.length, matches: m2 };
                  sumTxt = m2.length + ' match(es)';
                } else if (fnName === 'editorial_review') {
                  resObj = runBrowserEditorialReview();
                  sumTxt = 'score ' + resObj.score + '/100';
                } else if (fnName === 'load_skill') {
                  kind = 'skill';
                  var skKey = String(fnArgs.name || '').toLowerCase();
                  resObj = BROWSER_SKILLS[skKey] || { error: 'unknown skill', available: Object.keys(BROWSER_SKILLS) };
                  okFlag = Boolean(BROWSER_SKILLS[skKey]);
                  sumTxt = skKey;
                } else if (fnName === 'verify_seal') {
                  resObj = docApiSession ? docApiSession.seal.verify() : { sealed: false };
                  sumTxt = resObj.sealed ? (resObj.valid ? 'VALID' : 'TAMPERED') : 'unsealed';
                } else if (fnName === 'list_fields') {
                  resObj = { fields: docApiSession ? docApiSession.fields.list() : [] };
                  sumTxt = resObj.fields.length + ' field(s)';
                } else if (fnName === 'list_comments') {
                  resObj = { comments: docApiSession ? docApiSession.comments.list() : [] };
                  sumTxt = resObj.comments.length + ' comment(s)';
                } else if (fnName === 'list_tracked_changes') {
                  resObj = { changes: docApiSession ? docApiSession.trackChanges.list() : [] };
                  sumTxt = resObj.changes.length + ' revision(s)';
                } else if (fnName === 'list_tables') {
                  resObj = { tables: docApiSession ? docApiSession.tables.list() : [] };
                  sumTxt = resObj.tables.length + ' table(s)';
                } else if (fnName === 'list_tools') {
                  resObj = { total: BROWSER_AGENT_TOOLS.length, tools: BROWSER_AGENT_TOOLS.map(function (x) { return x.name; }), skills: Object.keys(BROWSER_SKILLS) };
                  sumTxt = BROWSER_AGENT_TOOLS.length + ' tools';
                } else if (fnName === 'todo_plan') {
                  resObj = { steps: fnArgs.steps || [] };
                  sumTxt = (resObj.steps.length || 0) + ' steps';
                } else {
                  var appliedNow = applyBrowserAiActions([{ op: fnName, args: fnArgs }]);
                  allApplied = allApplied.concat(appliedNow);
                  okFlag = appliedNow.length > 0;
                  resObj = { ok: okFlag, applied: appliedNow };
                  sumTxt = okFlag ? 'applied' : 'no-op';
                }
                trace.push({ step: trace.length + 1, tool: fnName, kind: kind, ok: okFlag, summary: sumTxt, duration_ms: Math.max(1, Date.now() - t0) });
                messages.push({ role: 'tool', tool_call_id: tc.id || ('call_' + trace.length), name: fnName, content: JSON.stringify(resObj) });
              });
              return nextTurn();
            }
            var raw = (msgObj && msgObj.content) || '';
            var clean = String(raw).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^\`\`\`(?:json)?\s*|\s*\`\`\`$/g, '').trim();
            var parsed = null;
            try { parsed = JSON.parse(clean); } catch (e) {
              var m = /\{[\s\S]*\}/.exec(clean);
              if (m) { try { parsed = JSON.parse(m[0]); } catch (e2) { /* plain text */ } }
            }
            if (parsed && typeof parsed.reply === 'string') {
              var applied2 = applyBrowserAiActions(parsed.actions || []);
              allApplied = allApplied.concat(applied2);
              if (!trace.length && applied2.length) {
                trace = applied2.map(function (a, i) { return { step: i + 1, tool: a.op, ok: true, summary: 'applied', duration_ms: 2 }; });
              }
              return { ok: true, mode: 'provider', reply: parsed.reply, actions_applied: allApplied, trace: trace, turns: turns, verify: { ok: true, checks: [] } };
            }
            return { ok: true, mode: 'provider', reply: clean || 'Done.', actions_applied: allApplied, trace: trace, turns: turns, verify: { ok: true, checks: [] } };
          });
        }
        return nextTurn();
      }
      var tStart = Date.now();
      var local = runOfflineBrowserIntent(text);
      var applied = applyBrowserAiActions(local.actions || []);
      var msTotal = Math.max(1, Date.now() - tStart);
      var tr = local.trace && local.trace.length
        ? local.trace
        : applied.map(function (a, i) { return { step: i + 1, tool: a.op, ok: true, summary: 'applied', duration_ms: msTotal }; });
      return Promise.resolve({ ok: true, mode: 'local', reply: local.reply, actions_applied: applied, trace: tr, turns: 1, verify: { ok: true, checks: [] } });
    }

    var chatBusy = false;

    function syncChatBrainPill() {
      if (!chatBrainPill) return;
      if (cfg.standalone) {
        var sv = readStandaloneAi();
        if (sv && sv.model && (sv.apiKey || /^https?:\/\/(localhost|127\.0\.0\.1|::1)/i.test(sv.baseUrl || ''))) {
          chatBrainPill.textContent = String(sv.model).split('/').pop().slice(0, 18) + ' ⌄';
          return;
        }
        chatBrainPill.textContent = 'Offline Agent ⌄';
      }
    }
    syncChatBrainPill();

    function appendInlineMd(parent, line) {
      var re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
      var last = 0;
      var m;
      while ((m = re.exec(line))) {
        if (m.index > last) parent.appendChild(document.createTextNode(line.slice(last, m.index)));
        var tok = m[0];
        if (tok.startsWith('**')) {
          var strong = document.createElement('strong');
          strong.textContent = tok.slice(2, -2);
          parent.appendChild(strong);
        } else {
          var code = document.createElement('code');
          code.textContent = tok.slice(1, -1);
          parent.appendChild(code);
        }
        last = m.index + tok.length;
      }
      if (last < line.length) parent.appendChild(document.createTextNode(line.slice(last)));
    }

    function renderChatRichBody(text) {
      var body = h('div', 'dock-chat-body');
      var lines = String(text || '').split(/\r?\n/);
      var ul = null;
      var ol = null;
      var inCode = false;
      var codeBuf = [];
      lines.forEach(function (rawLine) {
        var trimmed = rawLine.trim();
        if (trimmed.startsWith('```')) {
          if (inCode) {
            var pre = document.createElement('pre');
            var cEl = document.createElement('code');
            cEl.textContent = codeBuf.join('\n');
            pre.appendChild(cEl);
            body.appendChild(pre);
            codeBuf = [];
            inCode = false;
          } else {
            ul = null; ol = null; inCode = true;
          }
          return;
        }
        if (inCode) { codeBuf.push(rawLine); return; }
        if (!trimmed) { ul = null; ol = null; return; }
        var headM = /^#{1,4}\s+(.+)$/.exec(trimmed);
        if (headM) {
          ul = null; ol = null;
          var h4 = document.createElement('h4');
          appendInlineMd(h4, headM[1]);
          body.appendChild(h4);
          return;
        }
        var bulletM = /^(?:[•\-*])\s+(.+)$/.exec(trimmed);
        if (bulletM) {
          ol = null;
          if (!ul) { ul = document.createElement('ul'); body.appendChild(ul); }
          var li = document.createElement('li');
          appendInlineMd(li, bulletM[1]);
          ul.appendChild(li);
          return;
        }
        var numM = /^\d+\.\s+(.+)$/.exec(trimmed);
        if (numM) {
          ul = null;
          if (!ol) { ol = document.createElement('ol'); body.appendChild(ol); }
          var oli = document.createElement('li');
          appendInlineMd(oli, numM[1]);
          ol.appendChild(oli);
          return;
        }
        ul = null; ol = null;
        var p = document.createElement('p');
        appendInlineMd(p, trimmed);
        body.appendChild(p);
      });
      return body;
    }

    function fmtMs(ms) {
      var n = Number(ms);
      if (!n || n < 1) return '1ms';
      if (n >= 1000) return (n / 1000).toFixed(1) + 's';
      return Math.round(n) + 'ms';
    }

    var TRACE_IC_TERM = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>';
    var TRACE_IC_SKILL = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>';

    function renderHermesTrace(trace) {
      var wrap = h('div', 'dock-chat-timeline');
      var skills = trace.filter(function (st) { return st.kind === 'skill' || st.tool === 'load_skill'; });
      var tools = trace.filter(function (st) { return st.kind !== 'skill' && st.tool !== 'load_skill'; });

      skills.forEach(function (sk) {
        var row = h('div', 'dock-chat-trow');
        var ic = h('span', 'dock-chat-trow-ic' + (sk.ok === false ? ' fail' : ''));
        ic.innerHTML = TRACE_IC_SKILL;
        var main = h('span', 'dock-chat-trow-main', '');
        main.append(document.createTextNode('Loaded skill: '), h('code', null, sk.summary || sk.tool));
        var meta = h('span', 'dock-chat-trow-meta', fmtMs(sk.duration_ms || 2));
        row.append(ic, main, meta);
        wrap.appendChild(row);
      });

      if (tools.length) {
        var det = document.createElement('details');
        det.className = 'dock-chat-tgroup';
        var sum = document.createElement('summary');
        var allOk = tools.every(function (st) { return st.ok !== false; });
        var ic2 = h('span', 'dock-chat-trow-ic' + (allOk ? '' : ' fail'));
        ic2.innerHTML = TRACE_IC_TERM;
        var totalMs = tools.reduce(function (acc, st) { return acc + (Number(st.duration_ms) || 2); }, 0);
        var firstTool = tools[0];
        var main2 = h('span', 'dock-chat-trow-main', '');
        main2.append(document.createTextNode('Ran '), h('code', null, firstTool.tool));
        if (tools.length > 1) {
          main2.append(document.createTextNode(' + ' + (tools.length - 1) + (tools.length === 2 ? ' tool' : ' tools')));
        } else if (firstTool.summary && firstTool.summary !== 'applied') {
          main2.append(document.createTextNode(' · ' + firstTool.summary));
        }
        var chev = h('span', 'dock-chat-tgroup-chev', '▸');
        var meta2 = h('span', 'dock-chat-trow-meta', fmtMs(totalMs));
        sum.append(ic2, main2, chev, meta2);
        det.appendChild(sum);
        var list = h('div', 'dock-chat-tgroup-list');
        tools.forEach(function (step) {
          var item = h('div', 'dock-chat-tgroup-item');
          item.append(
            h('span', 'dock-chat-tgroup-ok' + (step.ok === false ? ' fail' : ''), step.ok === false ? '✗' : '✓'),
            h('span', 'dock-chat-tgroup-tool', step.tool),
            h('span', 'dock-chat-tgroup-sum', '· ' + (step.summary || (step.ok === false ? 'failed' : 'ok'))),
            h('span', 'dock-chat-trow-meta', fmtMs(step.duration_ms || 2)),
          );
          list.appendChild(item);
        });
        det.appendChild(list);
        wrap.appendChild(det);
      }
      return wrap;
    }

    function chatAddThinking() {
      var m = h('div', 'dock-chat-msg ai');
      var row = h('div', 'dock-chat-thinking');
      var dots = h('span', 'dock-chat-dots');
      dots.append(document.createElement('span'), document.createElement('span'), document.createElement('span'));
      row.append(dots, document.createTextNode(cfg.locale === 'id' ? 'Menjalankan agen…' : 'Running agent…'));
      m.appendChild(row);
      chatMsgs.appendChild(m);
      chatMsgs.scrollTop = chatMsgs.scrollHeight;
      return m;
    }

    function chatAddMsg(text, cls, trace) {
      var m = h('div', 'dock-chat-msg ' + cls);
      if (cls === 'ai') {
        if (Array.isArray(trace) && trace.length) {
          m.appendChild(renderHermesTrace(trace));
        }
        m.appendChild(renderChatRichBody(text));
      } else {
        m.textContent = text;
      }
      chatMsgs.appendChild(m);
      chatMsgs.scrollTop = chatMsgs.scrollHeight;
      return m;
    }

    chatClear.addEventListener('click', function () {
      chatHistory = [];
      chatMsgs.innerHTML = '';
      chatVerify.textContent = '';
      chatVerify.className = 'dock-chat-verify';
      chatAddMsg(t.chatEmpty, 'sys');
      chatInput.focus();
    });
    chatAddMsg(t.chatEmpty, 'sys');

    function chatToggle(force) {
      var show = force !== undefined ? force : !chatPanel.classList.contains('on');
      if (show && typeof inspectorEl !== 'undefined' && inspectorEl) inspectorEl.classList.remove('on');
      chatPanel.classList.toggle('on', show);
      if (chatBtn) chatBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
      if (!state.zoomManual) setTimeout(function () { try { fitToWidth(); } catch (e) {} }, 20);
      if (show) chatInput.focus();
      return show;
    }
    chatClose.addEventListener('click', function () { chatToggle(false); });

    var chatBtn = h('button', 'dock-tbtn dock-chatbtn', '');
    chatBtn.type = 'button';
    chatBtn.title = t.aiChat;
    chatBtn.innerHTML = IC.chat + '<span>' + t.aiChat + '</span>';
    chatBtn.addEventListener('click', function () { chatToggle(); });
    titlebar.insertBefore(chatBtn, spacer1);

    function bytesToB64(bytes) {
      var bin = '';
      var chunk = 0x8000;
      for (var i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      return btoa(bin);
    }
    function b64ToBytes(b64) {
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    }

    function sendChatMessage(message) {
      var text = String(message != null ? message : chatInput.value || '').trim();
      if (!text || chatBusy || !state.doc) return Promise.resolve(null);
      chatBusy = true;
      chatSend.disabled = true;
      chatAddMsg(text, 'user');
      chatInput.value = '';
      chatSend.classList.remove('ready');
      closeChatPop();
      var thinking = chatAddThinking();
      flush();
      if (cfg.standalone) {
        return runStandaloneBrowserChat(text).then(function (json) {
          thinking.remove();
          chatHistory.push({ role: 'user', content: text });
          chatHistory.push({ role: 'assistant', content: json.reply || '' });
          chatAddMsg(json.reply || '', 'ai', json.trace);
          syncChatBrainPill(); chatVerify.textContent = '';
          chatVerify.className = 'dock-chat-verify pass';
          return json;
        }).catch(function (err) {
          thinking.remove();
          chatAddMsg(t.engineError + ': ' + err.message, 'sys');
          dispatch(el, 'dock:error', { phase: 'chat', error: err });
          return null;
        }).then(function (out) {
          chatBusy = false;
          chatSend.disabled = false;
          return out;
        });
      }
      return DK.docx.serializeDocx(state.doc).then(function (bytes) {
        return fetch(cfg.chatUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ docx_base64: bytesToB64(bytes), message: text, history: chatHistory }),
        });
      }).then(function (res) {
        return res.json().then(function (json) {
          if (!res.ok) throw new Error((json && json.error) || ('HTTP ' + res.status));
          return json;
        });
      }).then(function (json) {
        thinking.remove();
        chatHistory.push({ role: 'user', content: text });
        chatHistory.push({ role: 'assistant', content: json.reply || '' });
        chatAddMsg(json.reply || '', 'ai', json.trace);
        if (json.verify) {
          var v = json.verify;
          var failed = (v.checks || []).filter(function (c) { return !c.ok; });
          chatVerify.textContent = t.chatVerify + ': ' + (v.ok ? 'PASS'
            : 'FAIL — ' + failed.map(function (c) { return c.name; }).join('; '));
          chatVerify.className = 'dock-chat-verify ' + (v.ok ? 'pass' : 'fail');
        }
        if (json.docx_base64) {
          return DK.docx.parseDocx(b64ToBytes(json.docx_base64)).then(function (doc) {
            api.loadDoc(doc);
            setDirty(true);
            dispatch(el, 'dock:change', { reason: 'chat' });
            return json;
          });
        }
        return json;
      }).catch(function (err) {
        thinking.remove();
        chatAddMsg(t.engineError + ': ' + err.message, 'sys');
        dispatch(el, 'dock:error', { phase: 'chat', error: err });
        return null;
      }).then(function (out) {
        chatBusy = false;
        chatSend.disabled = false;
        return out;
      });
    }
    chatSend.addEventListener('click', function () { sendChatMessage(); });
    chatInput.addEventListener('keydown', function (e) {
      if (chatPop.classList.contains('on')) {
        var items = Array.prototype.slice.call(chatPop.querySelectorAll('.dock-chat-pop-item'));
        var curIdx = items.findIndex(function (el2) { return el2.classList.contains('sel'); });
        if (e.key === 'Escape') { e.preventDefault(); closeChatPop(); e.stopPropagation(); return; }
        if (e.key === 'ArrowDown' && items.length) {
          e.preventDefault();
          items.forEach(function (el2) { el2.classList.remove('sel'); });
          var nxt = items[(curIdx + 1) % items.length];
          nxt.classList.add('sel');
          if (nxt.scrollIntoView) nxt.scrollIntoView({ block: 'nearest' });
          e.stopPropagation();
          return;
        }
        if (e.key === 'ArrowUp' && items.length) {
          e.preventDefault();
          items.forEach(function (el2) { el2.classList.remove('sel'); });
          var prv = items[(curIdx - 1 + items.length) % items.length];
          prv.classList.add('sel');
          if (prv.scrollIntoView) prv.scrollIntoView({ block: 'nearest' });
          e.stopPropagation();
          return;
        }
        if (e.key === 'Enter' && items.length && curIdx >= 0 && chatInput.value.trim().startsWith('/')) {
          e.preventDefault();
          var chosen = items[curIdx].dataset.prompt;
          closeChatPop();
          if (chosen) sendChatMessage(chosen);
          e.stopPropagation();
          return;
        }
      }
      if (e.key === 'Enter') { e.preventDefault(); sendChatMessage(); }
      e.stopPropagation();
    });

    // --- Settings modal ---------------------------------------------------
    // Settings → AI: one click connects by itself. Each provider is a
    // card; clicking it probes the provider first (POST settingsUrl +
    // '/test' with {provider} only — the server resolves that
    // provider's stored base URL / model / key) and only switches the
    // brain when the probe passes. A failed probe leaves the old brain
    // active and says why; an unreachable local server is also marked
    // on the card itself, and the provider's run command is shown next
    // to the error. A provider that needs a key it does not have asks
    // for the key once, inline below; typing or pasting the key, or
    // pressing Enter in the key field, then connects automatically, no
    // extra click. The detail form below the cards edits the selected
    // model / key (Save), and Test connection probes what the form
    // shows. Test / Save stay as secondary options. The key is never
    // stored in localStorage and never returned by the server — the key
    // field is always empty on open, and it is sent only when the user typed
    // a new one (save without a key keeps the stored one).
    // The settings modal is its own overlay class (dock-settings-modal),
    // not dock-modal: the confirm modal owns .dock-modal, and the two
    // must stay distinguishable by querySelector. The styling is the
    // same modal styling, duplicated for the new class below.
    var settingsModal = h('div', 'dock-settings-modal dock-settings');
    var settingsCard = h('div', 'card');
    var settingsHead = h('div', 'dock-settings-head');
    var settingsTitle = h('h3', null, t.settings);
    var settingsX = h('button', 'dock-settings-close', '×');
    settingsX.type = 'button';
    settingsX.setAttribute('aria-label', t.close || 'Close');
    settingsHead.append(settingsTitle, settingsX);
    var settingsAiHead = h('h4', null, t.aiSection);
    var settingsProviderLabel = h('label', null, t.provider);
    var settingsCards = h('div', 'dock-provider-cards');
    var settingsBaseLabel = h('label', null, t.baseUrl);
    var settingsBase = document.createElement('input');
    settingsBase.type = 'text';
    settingsBase.setAttribute('aria-label', t.baseUrl);
    var settingsModelLabel = h('label', null, t.model);
    var settingsModel = document.createElement('input');
    settingsModel.type = 'text';
    settingsModel.setAttribute('aria-label', t.model);
    var settingsKeyLabel = h('label', null, t.apiKey);
    var settingsKey = document.createElement('input');
    settingsKey.type = 'password';
    settingsKey.placeholder = t.apiKeyKeep;
    settingsKey.setAttribute('aria-label', t.apiKey);
    settingsKey.setAttribute('autocomplete', 'off');
    var settingsHint = h('div', 'hint', '');
    var settingsEnvNote = h('div', 'hint', t.envOverrideNote);
    var settingsResult = h('div', 'result', '');
    var settingsRow = h('div', 'row');
    var settingsTest = h('button', 'dock-btn', t.testConnection);
    settingsTest.type = 'button';
    var settingsSaveBtn = h('button', 'dock-btn primary', t.save);
    settingsSaveBtn.type = 'button';
    var settingsClose = h('button', 'dock-btn', t.close);
    settingsClose.type = 'button';
    var settingsRowSpacer = h('div', 'spacer');
    settingsRow.append(settingsTest, settingsRowSpacer, settingsSaveBtn, settingsClose);
    var QUICK_AI_TEMPLATES = [
      { id: 'gemini', name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', hint: 'Google Gemini (aistudio.google.com/apikey)' },
      { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', hint: 'OpenRouter — 200+ models with one key (openrouter.ai/keys)' },
      { id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', hint: 'Groq ultra-fast inference (console.groq.com/keys)' },
      { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: 'DeepSeek API (platform.deepseek.com)' },
      { id: 'ollama', name: 'Ollama (Local)', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2', hint: 'Local Ollama (http://127.0.0.1:11434/v1) — no API key needed!' },
      { id: 'lmstudio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model', hint: 'Local LM Studio server — no API key needed!' },
    ];
    var settingsQuickLabel = h('label', null, t.quickConnect || 'Quick Connect (1-click)');
    var settingsQuickBar = h('div', 'dock-ai-tpls');
    QUICK_AI_TEMPLATES.forEach(function (tpl) {
      var b = h('button', 'dock-ai-tpl', tpl.name);
      b.type = 'button';
      b.addEventListener('click', function () {
        settingsCurrentProvider = 'custom';
        settingsBase.value = tpl.baseUrl;
        settingsModel.value = tpl.model;
        settingsHint.textContent = tpl.hint;
        Array.prototype.forEach.call(settingsQuickBar.querySelectorAll('.dock-ai-tpl'), function (x) {
          x.classList.toggle('active', x === b);
        });
        settingsRenderCards();
        settingsShowResult('Preset loaded: ' + tpl.name + ' — click Test connection or Save.', null);
      });
      settingsQuickBar.appendChild(b);
    });
    var settingsModelChips = h('div', 'dock-ai-models');
    function renderModelChips(models) {
      settingsModelChips.innerHTML = '';
      if (!Array.isArray(models) || !models.length) return;
      models.slice(0, 8).forEach(function (m) {
        var chip = h('button', 'dock-ai-tpl', String(m));
        chip.type = 'button';
        chip.addEventListener('click', function () { settingsModel.value = String(m); });
        settingsModelChips.appendChild(chip);
      });
    }
    settingsCard.append(settingsHead, settingsAiHead,
      settingsProviderLabel, settingsCards,
      settingsQuickLabel, settingsQuickBar,
      settingsBaseLabel, settingsBase,
      settingsModelLabel, settingsModel, settingsModelChips,
      settingsKeyLabel, settingsKey,
      settingsHint, settingsEnvNote, settingsResult, settingsRow);
    settingsModal.appendChild(settingsCard);
    el.appendChild(settingsModal);
    buildFeatureSettings(settingsCard);

    var settingsProviders = [];
    var settingsCurrentProvider = 'openai';
    var settingsConnecting = false;
    // A card clicked while its provider still needs a key: the key was
    // asked for once, and Enter in the key field finishes the connect.
    var settingsPendingKeyFor = null;
    // Providers whose last probe found no server at all, by id — shown
    // on the card itself, cleared when the modal reopens or that
    // provider connects.
    var settingsUnreachable = {};
    // Pending auto-connect after typing/pasting a key (see the key
    // field's input listener): the connect fires once typing pauses.
    var settingsKeyTimer = null;

    function settingsShowResult(text, ok) {
      settingsResult.textContent = text;
      settingsResult.className = 'result' + (ok === true ? ' ok' : ok === false ? ' err' : '');
    }

    function findSettingsProvider(id) {
      for (var i = 0; i < settingsProviders.length; i++) {
        if (settingsProviders[i].id === id) return settingsProviders[i];
      }
      return null;
    }

    // One place owns the unreachable marks: a mark means the NEWEST
    // probe for that provider found no server. Any newer probe result
    // — pass, unreachable, or any other failure — replaces it, so a
    // stale mark never outlives the probe that set it. Called with no
    // id, it clears every mark (modal reopen).
    function settingsMarkUnreachable(id, unreachable) {
      if (id === undefined) { settingsUnreachable = {}; return; }
      if (unreachable) settingsUnreachable[id] = true;
      else delete settingsUnreachable[id];
    }

    function settingsCardStatus(p) {
      if (p.id === settingsCurrentProvider) return t.brainActive;
      if (settingsUnreachable[p.id]) return t.serverUnreachable;
      if (!p.needsKey) return t.noKeyNeeded;
      return p.hasKey ? t.keyStored : t.keyNeeded;
    }

    function settingsRenderCards() {
      while (settingsCards.childNodes.length) settingsCards.removeChild(settingsCards.childNodes[0]);
      settingsProviders.forEach(function (p) {
        var card = h('button', 'dock-provider-card' + (p.id === settingsCurrentProvider ? ' active' : ''), '');
        card.type = 'button';
        card.setAttribute('aria-label', p.name || p.id);
        card.disabled = settingsConnecting;
        card.appendChild(h('span', 'nm', p.name || p.id));
        card.appendChild(h('span', 'st', settingsCardStatus(p)));
        card.addEventListener('click', function () { settingsConnectProvider(p.id); });
        settingsCards.appendChild(card);
      });
    }

    // Apply a public-settings response to the whole modal: the card
    // grid, the detail form, the hint, the env note. The key field is
    // always cleared here — the server never returns a key.
    function settingsApplyView(j) {
      settingsProviders = Array.isArray(j.providers) ? j.providers : [];
      settingsCurrentProvider = j.provider || 'openai';
      settingsPendingKeyFor = null;
      // The active provider just proved reachable (its settings came
      // back from the server) — its unreachable mark, if any, is stale.
      settingsMarkUnreachable(settingsCurrentProvider, false);
      settingsBase.value = j.baseUrl || '';
      settingsModel.value = j.model || '';
      var cur = findSettingsProvider(settingsCurrentProvider);
      settingsHint.textContent = cur ? (cur.hint || '') : '';
      var env = j.overriddenByEnv || {};
      settingsEnvNote.style.display = (env.provider || env.baseUrl || env.model || env.apiKey) ? '' : 'none';
      settingsKey.value = '';
      settingsRenderCards();
    }

    function settingsFetchJson(url, opts) {
      return fetch(url, opts).then(function (res) {
        return res.json().then(function (j) {
          if (!res.ok) throw new Error((j && j.error) || ('HTTP ' + res.status));
          return j;
        }).catch(function (e) {
          // A non-JSON error page (proxy 500, gateway HTML) would leak a
          // raw SyntaxError into the UI — normalise it to the status.
          if (e instanceof SyntaxError) throw new Error('HTTP ' + res.status);
          throw e;
        });
      });
    }

    function settingsOpen() {
      settingsModal.classList.add('on');
      settingsShowResult('', null);
      settingsKey.value = '';
      // Fresh state each open: last session's unreachable marks are
      // stale — the server may have started since.
      settingsMarkUnreachable();
      if (cfg.standalone) {
        var st = readStandaloneAi();
        settingsApplyView({
          provider: st.provider || 'custom',
          baseUrl: st.baseUrl || '',
          model: st.model || '',
          hasKey: !!st.apiKey,
          providers: [
            { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', needsKey: true, hasKey: st.provider === 'openai' && !!st.apiKey, hint: 'Direct browser BYOK (stored in localStorage only).' },
            { id: 'hermes', name: 'Hermes (Nous)', baseUrl: 'http://localhost:8642/v1', model: 'hermes-agent', needsKey: true, hasKey: st.provider === 'hermes' && !!st.apiKey, hint: 'Local Hermes API server.' },
            { id: 'opencode', name: 'OpenCode (via Bridge)', baseUrl: 'http://127.0.0.1:8080/v1', model: 'opencode/hy4-flash-free', needsKey: false, hasKey: false, hint: 'Local OpenCode Bridge.' },
            { id: 'custom', name: 'Custom (OpenAI-compatible)', baseUrl: st.baseUrl || '', model: st.model || '', needsKey: false, hasKey: !!st.apiKey, hint: 'Pick a Quick Connect chip below (Gemini, OpenRouter, Groq, DeepSeek, Ollama, LM Studio) or enter any /v1 URL.' },
            { id: 'claude', name: 'Claude (Anthropic)', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', needsKey: true, hasKey: st.provider === 'claude' && !!st.apiKey, hint: 'Anthropic Messages API.' },
          ],
        });
        settingsTest.disabled = false;
        settingsSaveBtn.disabled = false;
        return Promise.resolve(st);
      }
      return settingsFetchJson(cfg.settingsUrl, { credentials: 'same-origin' })
        .then(function (j) {
          settingsApplyView(j);
          settingsTest.disabled = false;
          settingsSaveBtn.disabled = false;
          return j;
        })
        .catch(function (err) {
          settingsShowResult(t.settingsLoadFailed + ': ' + err.message, false);
          // Without settings there is nothing to test or save — disable
          // both until a later open loads successfully.
          settingsTest.disabled = true;
          settingsSaveBtn.disabled = true;
          return null;
        });
    }

    function settingsCloseModal() {
      settingsModal.classList.remove('on');
      // A pending auto-connect must not fire behind the closed modal:
      // typing a key and closing within the typing pause would
      // otherwise still probe and switch the brain unseen.
      if (settingsKeyTimer) { clearTimeout(settingsKeyTimer); settingsKeyTimer = null; }
      settingsPendingKeyFor = null;
    }

    // One POST to a settings endpoint: same shape for the probe, the
    // switch and the form's Test / Save, so the shape is written once.
    function settingsPostJson(path, body) {
      return settingsFetchJson(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      });
    }

    // A settings body naming a provider, plus a key only when one was
    // given — the probe and the switch send the same shape.
    function settingsProviderBody(id, apiKey) {
      var body = { provider: id };
      if (apiKey) body.apiKey = apiKey;
      return body;
    }

    // One place builds the connect-failure message: "Could not connect:
    // <provider> — <reason>", plus an extra line (the provider's run
    // command) when one is given.
    function settingsConnectFail(p, detail, extra) {
      var msg = t.connectFailed + ': ' + (p.name || p.id) + ' — ' + (detail || 'failed');
      if (extra) msg += '\n' + extra;
      settingsShowResult(msg, false);
    }

    // One click connects by itself: probe the provider first, and only
    // switch the brain when the probe passes. A failed probe leaves the
    // old brain active and says why — an unreachable local server is
    // also marked on the card itself, and the provider's run command
    // is shown next to the error. A provider that needs a key it does
    // not have asks for the key once, inline below; typing/pasting the
    // key, or pressing Enter in the key field, then connects
    // automatically (keyOverride is the key just typed).
    //
    // The typed key belongs to the pending key request only: a key
    // typed for provider A is never probed against or saved onto
    // provider B, and clicking a provider that already has a stored
    // key ignores whatever happens to sit in the key field (the field
    // edits the current provider's key, via Save — it is not a
    // switch-time key).
    function settingsConnectProvider(id, keyOverride) {
      if (settingsConnecting || id === settingsCurrentProvider) return Promise.resolve(null);
      var p = findSettingsProvider(id);
      if (!p) return Promise.resolve(null);
      var fromPending = settingsPendingKeyFor === id;
      var typedKey = fromPending ? ((keyOverride !== undefined ? keyOverride : settingsKey.value) || '') : '';
      if (p.needsKey && !p.hasKey && !typedKey) {
        settingsPendingKeyFor = id;
        settingsShowResult(t.keyNeededToConnect, false);
        settingsKey.focus();
        return Promise.resolve(null);
      }
      settingsPendingKeyFor = null;
      settingsConnecting = true;
      settingsRenderCards();
      settingsShowResult(t.connecting, null);
      var req;
      try {
        req = settingsPostJson(cfg.settingsUrl + '/test', settingsProviderBody(id, typedKey));
      } catch (err) {
        // settingsPostJson throwing synchronously (fetch itself threw)
        // flows through the same failure path as a rejected probe.
        req = Promise.reject(err);
      }
      return req.then(function (j) {
        if (!j.ok) {
          // Probe failed: the brain does NOT switch. The mark tracks
          // the newest probe — unreachable sets it, any other failure
          // clears a stale one — and the provider's run command is
          // shown next to the error when the server is unreachable.
          settingsMarkUnreachable(id, !!j.unreachable);
          settingsConnectFail(p, j.error, j.unreachable ? p.hint : undefined);
          return null;
        }
        // Probe passed: save the switch (and the typed key, if any).
        return settingsPostJson(cfg.settingsUrl, settingsProviderBody(id, typedKey)).then(function (sj) {
          settingsApplyView(sj);
          var cur = findSettingsProvider(settingsCurrentProvider);
          var curName = cur ? (cur.name || cur.id) : settingsCurrentProvider;
          var switched = sj.provider === id;
          if (!switched) {
            // The file saved the choice, but the environment still
            // selects the provider (DOCK_AI_PROVIDER) — the click did
            // not change the active brain. Say so plainly instead of
            // reporting the clicked provider as active.
            settingsShowResult(t.switchSavedButEnv + ': ' + curName, false);
          } else {
            var okMsg = t.connected + ': ' + curName;
            if (j.models && j.models.length) okMsg += '\n' + t.models + ': ' + j.models.join(', ');
            if (sj.overriddenByEnv && sj.overriddenByEnv.provider) okMsg += ' — ' + t.envOverrideNote;
            settingsShowResult(okMsg, true);
          }
          return sj;
        });
      }).catch(function (err) {
        settingsConnectFail(p, err.message);
        return null;
      }).then(function (out) {
        // One restore site for every failure path (probe, save, sync
        // throw): a failed attempt that started from a pending key
        // request leaves the request pending, so more typing retries it.
        if (fromPending && !out) settingsPendingKeyFor = id;
        settingsConnecting = false;
        settingsRenderCards();
        return out;
      });
    }

    function settingsCandidate() {
      var body = {
        provider: settingsCurrentProvider,
        baseUrl: settingsBase.value,
        model: settingsModel.value,
      };
      // Only send a key the user typed; an empty field means "keep the
      // stored key" (save) or "test with the stored key" (test).
      if (settingsKey.value) body.apiKey = settingsKey.value;
      return body;
    }

    function settingsTestConnection() {
      settingsTest.disabled = true;
      settingsShowResult(t.testing, null);
      var p;
      try {
        if (cfg.standalone) {
          var cand = settingsCandidate();
          var bu = String(cand.baseUrl || '').replace(/\/+$/, '');
          var tk = cand.apiKey || readStandaloneAi().apiKey || '';
          if (!bu) { settingsShowResult('Enter a Base URL or pick a Quick Connect chip first.', false); settingsTest.disabled = false; return Promise.resolve(null); }
          var th = tk ? { Authorization: 'Bearer ' + tk } : {};
          p = fetch(bu + '/models', { headers: th }).then(function (r) {
            if (!r.ok) return { ok: false, error: 'HTTP ' + r.status };
            return r.json().then(function (d) {
              var arr = Array.isArray(d) ? d : (d && Array.isArray(d.data) ? d.data : []);
              return { ok: true, baseUrl: bu, models: arr.map(function (m) { return typeof m === 'string' ? m : m.id; }).filter(Boolean) };
            });
          });
        } else {
          p = settingsPostJson(cfg.settingsUrl + '/test', settingsCandidate());
        }
      } catch (err) {
        // fetch throwing synchronously must not leave the button disabled.
        settingsShowResult(t.testConnection + ': ' + err.message, false);
        settingsTest.disabled = false;
        return Promise.resolve(null);
      }
      return p.then(function (j) {
        if (j.ok) {
          renderModelChips(j.models || []);
          settingsShowResult(t.testOk + ' — ' + (j.baseUrl || '') +
            (j.models && j.models.length ? '\n' + t.models + ': ' + j.models.join(', ') : ''), true);
        } else {
          settingsShowResult(t.testConnection + ': ' + (j.error || 'failed'), false);
        }
        // The mark tracks the newest probe for this provider, whichever
        // button ran it.
        settingsMarkUnreachable(settingsCurrentProvider, !j.ok && !!j.unreachable);
        settingsRenderCards();
        return j;
      }).catch(function (err) {
        settingsShowResult(t.testConnection + ': ' + err.message, false);
        return null;
      }).then(function (out) {
        settingsTest.disabled = false;
        return out;
      });
    }

    function settingsSave() {
      settingsSaveBtn.disabled = true;
      var p;
      try {
        if (cfg.standalone) {
          var curSt = readStandaloneAi();
          var sc = settingsCandidate();
          var nextSt = { provider: sc.provider, baseUrl: sc.baseUrl, model: sc.model, apiKey: sc.apiKey || curSt.apiKey || '' };
          writeStandaloneAi(nextSt);
          settingsKey.value = '';
          settingsShowResult(t.settingsSaved + ' (Browser localStorage)', true);
          settingsSaveBtn.disabled = false;
          return Promise.resolve(nextSt);
        }
        p = settingsPostJson(cfg.settingsUrl, settingsCandidate());
      } catch (err) {
        // fetch throwing synchronously must not leave the button disabled.
        settingsShowResult(t.settingsSaveFailed + ': ' + err.message, false);
        settingsSaveBtn.disabled = false;
        return Promise.resolve(null);
      }
      return p.then(function (j) {
        settingsApplyView(j);
        settingsShowResult(t.settingsSaved, true);
        return j;
      }).catch(function (err) {
        settingsShowResult(t.settingsSaveFailed + ': ' + err.message, false);
        return null;
      }).then(function (out) {
        settingsSaveBtn.disabled = false;
        return out;
      });
    }

    settingsTest.addEventListener('click', function () { settingsTestConnection(); });
    settingsSaveBtn.addEventListener('click', function () { settingsSave(); });
    // Enter in the key field finishes a pending one-click connect: the
    // key was asked for once, so Enter connects at once — no extra
    // click. Without a pending card, Enter does nothing here.
    settingsKey.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && settingsPendingKeyFor) {
        settingsConnectProvider(settingsPendingKeyFor, settingsKey.value);
      }
    });
    // Typing or pasting the key finishes it too: once typing pauses
    // (600ms), the pending card connects by itself — no Enter, no
    // click. The timer remembers which card asked, so a key typed for
    // one provider is never spent on another; a failed probe leaves
    // the request pending, so more typing retries it.
    settingsKey.addEventListener('input', function () {
      if (settingsKeyTimer) { clearTimeout(settingsKeyTimer); settingsKeyTimer = null; }
      var pending = settingsPendingKeyFor;
      if (!pending || !settingsKey.value) return;
      settingsKeyTimer = setTimeout(function () {
        settingsKeyTimer = null;
        if (settingsPendingKeyFor === pending && settingsKey.value) {
          settingsConnectProvider(pending, settingsKey.value);
        }
      }, 600);
    });
    settingsClose.addEventListener('click', settingsCloseModal);
    settingsX.addEventListener('click', settingsCloseModal);
    settingsModal.addEventListener('click', function (e) { if (e.target === settingsModal) settingsCloseModal(); });

    var settingsBtn = h('button', 'dock-tbtn dock-settings-btn', '');
    settingsBtn.type = 'button';
    settingsBtn.title = t.settings;
    settingsBtn.setAttribute('aria-label', t.settings);
    settingsBtn.innerHTML = IC.gear;
    settingsBtn.addEventListener('click', function () { settingsOpen(); });
    titlebar.insertBefore(settingsBtn, themeBtn);

    // --- state ------------------------------------------------------------
    var state = {
      doc: null,
      dirty: false,
      zoom: 1,
      zoomManual: false,
      track: !!cfg.trackChanges,
      history: [],
      future: [],
      currentPage: 1,
      pageCount: 1,
    };

    function setDirty(v) {
      state.dirty = v;
      el.setAttribute('data-dock-dirty', v ? 'true' : 'false');
      savehint.textContent = v ? '•' : '';
    }

    function snap() {
      if (!state.doc) return;
      try {
        state.history.push(JSON.stringify({
          blocks: state.doc.blocks, page: state.doc.page,
          numbered: state.doc._numberingIds || null,
        }));
        if (state.history.length > 60) state.history.shift();
        state.future.length = 0;
        updateUndoButtons();
      } catch (e) { /* ignore */ }
    }

    function restore(json) {
      var data = JSON.parse(json);
      state.doc.blocks = data.blocks;
      if (data.page) state.doc.page = data.page;
      if (data.numbered) state.doc._numberingIds = data.numbered;
      rerender();
      setDirty(true);
      updateUndoButtons();
    }

    function undo() {
      if (!state.history.length) return;
      state.future.push(JSON.stringify({ blocks: state.doc.blocks, page: state.doc.page }));
      restore(state.history.pop());
    }

    function redo() {
      if (!state.future.length) return;
      state.history.push(JSON.stringify({ blocks: state.doc.blocks, page: state.doc.page }));
      restore(state.future.pop());
    }

    // --- rendering --------------------------------------------------------
    var listLabels = {};
    var footnoteNums = {};
    var commentNums = {};

    function pageSizePx() {
      var page = state.doc.page || {};
      var w = page.w || 12240, hh = page.h || 15840;
      return {
        w: Math.round(w * TWIP_PX), h: Math.round(hh * TWIP_PX),
        top: Math.round((page.top != null ? page.top : 1440) * TWIP_PX),
        right: Math.round((page.right != null ? page.right : 1440) * TWIP_PX),
        bottom: Math.round((page.bottom != null ? page.bottom : 1440) * TWIP_PX),
        left: Math.round((page.left != null ? page.left : 1440) * TWIP_PX),
      };
    }

    function makeRunEl(r) {
      if (r.image) {
        // An image run renders as an <img> whose src is a data: URL built
        // from the media bytes in the package (doc.entries). The element is
        // atomic (contentEditable=false) and carries the relationship id so
        // flush() can map it back to the same model run.
        var img = document.createElement('img');
        img.className = 'dock-img';
        img.contentEditable = 'false';
        img.draggable = false;
        img.alt = r.image.alt || r.image.name || '';
        img.dataset.relId = r.image.relId;
        var src = DK.docx.imageDataUrl(state.doc, r.image);
        if (src) img.src = src;
        if (r.image.linked) img.title = img.alt || r.image.target;
        img.width = Math.max(1, Math.round(r.image.width / DK.docx.EMU_PER_PX));
        img.height = Math.max(1, Math.round(r.image.height / DK.docx.EMU_PER_PX));
        return img;
      }
      // A field run (fldChar / instrText) has no visible text of its own —
      // the cached-result run carries the display text — so it renders as
      // an invisible marker element that flush() maps back to the model run.
      if (r.fldChar || (r.instrText !== null && r.instrText !== undefined)) {
        var fld = document.createElement('span');
        fld.className = 'dock-field';
        fld.contentEditable = 'false';
        if (r.fldChar) fld.dataset.fldchar = r.fldChar;
        if (r.instrText !== null && r.instrText !== undefined) fld.dataset.instr = r.instrText;
        return fld;
      }
      var span = document.createElement('span');
      if (r.bold) span.style.fontWeight = '700';
      if (r.italic) span.style.fontStyle = 'italic';
      var deco = [];
      if (r.underline) deco.push('underline');
      if (r.strike) deco.push('line-through');
      if (deco.length) span.style.textDecoration = deco.join(' ');
      if (r.superscript) span.style.verticalAlign = 'super';
      if (r.subscript) span.style.verticalAlign = 'sub';
      if (r.color) span.style.color = '#' + String(r.color).replace(/^#/, '');
      if (r.size) span.style.fontSize = r.size + 'pt';
      if (r.font) span.style.fontFamily = r.font;
      if (r.highlight) {
        var bg = highlightCss(r.highlight);
        if (bg) span.style.background = bg;
      }
      if (r.link || r.linkAnchor) {
        span.style.color = span.style.color || '#0563c1';
        span.style.textDecoration = 'underline';
        // Hyperlink state survives flush() through these attributes (a
        // plain styled span would come back as an unlinked run, which also
        // breaks TOC entries: their label is a hyperlink run).
        if (r.link) span.dataset.link = r.link;
        if (r.linkAnchor) span.dataset.anchor = r.linkAnchor;
      }
      var text = document.createTextNode(r.text == null ? '' : String(r.text));
      if (r.insAuthor) {
        var ins = h('span', 'dock-ins');
        ins.title = 'Inserted by ' + r.insAuthor;
        ins.appendChild(text);
        span.appendChild(ins);
      } else if (r.delAuthor) {
        var del = h('span', 'dock-del');
        del.title = 'Deleted by ' + r.delAuthor;
        del.appendChild(text);
        span.appendChild(del);
      } else {
        span.appendChild(text);
      }
      // Footnote / comment markers render as superscript numbers after the
      // run's text (Word's reference marks). They are atomic: flush() maps
      // them back to the marker run by footnote/comment id.
      if (r.footnoteId !== null && r.footnoteId !== undefined) {
        var fn = h('span', 'dock-fnmark', String(footnoteNums[r.footnoteId] || r.footnoteId));
        fn.contentEditable = 'false';
        fn.dataset.fnId = String(r.footnoteId);
        span.appendChild(fn);
      }
      if (r.commentId !== null && r.commentId !== undefined) {
        var cm = h('span', 'dock-cmark', '[' + String(commentNums[r.commentId] || r.commentId) + ']');
        cm.contentEditable = 'false';
        cm.dataset.cmtId = String(r.commentId);
        var c = (state.doc.comments || []).find(function (x) { return x.id === r.commentId; });
        if (c) cm.title = (c.author || '') + ': ' + DK.ops.commentText(state.doc, r.commentId);
        span.appendChild(cm);
      }
      return span;
    }

    function renderParagraph(b) {
      var p = h('div', 'dock-p');
      p.contentEditable = 'true';
      p.spellcheck = featureOn('spellcheck');
      p.dataset.blockId = b.id;
      if (b.style) p.dataset.style = b.style;
      if (b.jc) p.dataset.jc = b.jc;
      if (b.pageBreakBefore) p.dataset.break = '1';
      if (b.shading) p.style.background = '#' + String(b.shading).replace(/^#/, '');
      if (b.spacing) {
        if (b.spacing.before != null) p.style.marginTop = (b.spacing.before / 20) + 'pt';
        if (b.spacing.after != null) p.style.marginBottom = (b.spacing.after / 20) + 'pt';
        if (b.spacing.line != null) {
          if (!b.spacing.lineRule || b.spacing.lineRule === 'auto') {
            p.style.lineHeight = (b.spacing.line / 240).toFixed(2);
          } else {
            p.style.lineHeight = (b.spacing.line / 20) + 'pt';
          }
        }
      }
      var leftIndPt = 0;
      if (b.ind) {
        if (b.ind.left != null) { leftIndPt = b.ind.left / 20; p.style.marginLeft = leftIndPt + 'pt'; }
        if (b.ind.right != null) p.style.marginRight = (b.ind.right / 20) + 'pt';
        if (b.ind.firstLine != null) p.style.textIndent = (b.ind.firstLine / 20) + 'pt';
        if (b.ind.hanging != null) p.style.textIndent = '-' + (b.ind.hanging / 20) + 'pt';
      }
      var label = listLabels[b.id];
      if (label) {
        var mark = h('span', 'dock-listmark', label);
        mark.contentEditable = 'false';
        p.appendChild(mark);
        if (leftIndPt < 24) { leftIndPt = 24; p.style.marginLeft = '24pt'; }
        p.style.textIndent = '-16pt';
      }
      // Keep Word-style Track Changes left margin revision bar cleanly in the outer left page margin!
      if (p.style && typeof p.style.setProperty === 'function') {
        p.style.setProperty('--dk-rev-x', (-44 - Math.round(leftIndPt * 1.333)) + 'px');
      }
      if (!b.runs.length) p.appendChild(document.createElement('br'));
      b.runs.forEach(function (r) { p.appendChild(makeRunEl(r)); });
      return p;
    }

    function renderTable(tb) {
      var table = h('table', 'dock-table');
      table.dataset.blockId = tb.id;
      tb.rows.forEach(function (row) {
        var tr = document.createElement('tr');
        row.forEach(function (cell) {
          var td = h('td', 'dock-td');
          if (cell.tcPrRaw) {
            var shdM = /<w:shd\b[^>]*\bw:fill="([0-9A-Fa-f]{6})"/.exec(cell.tcPrRaw);
            if (shdM && shdM[1].toLowerCase() !== 'auto') {
              var hex = shdM[1];
              td.style.backgroundColor = '#' + hex;
              var rr = parseInt(hex.slice(0, 2), 16), gg = parseInt(hex.slice(2, 4), 16), bb = parseInt(hex.slice(4, 6), 16);
              if ((0.299 * rr + 0.587 * gg + 0.114 * bb) < 128) td.style.color = '#ffffff';
            }
            var spM = /<w:gridSpan\b[^>]*\bw:val="(\d+)"/.exec(cell.tcPrRaw);
            if (spM && Number(spM[1]) > 1) td.colSpan = Number(spM[1]);
          }
          cell.blocks.forEach(function (b) {
            if (b.type === 'paragraph') td.appendChild(renderParagraph(b));
            else if (b.type === 'table') td.appendChild(renderTable(b));
          });
          if (!cell.blocks.length) {
            td.appendChild(renderParagraph(DK.ops.newParagraph('')));
          }
          tr.appendChild(td);
        });
        table.appendChild(tr);
      });
      return table;
    }

    function newPage(size) {
      var page = h('div', 'dock-page');
      page.style.width = size.w + 'px';
      page.style.minHeight = size.h + 'px';
      page.style.padding = size.top + 'px ' + size.right + 'px ' + size.bottom + 'px ' + size.left + 'px';
      var body = h('div', 'dock-pagebody');
      body.style.minHeight = (size.h - size.top - size.bottom) + 'px';
      var dockMultiCols = 1;
      if (state.doc && state.doc.page && state.doc.page.cols > 1) dockMultiCols = state.doc.page.cols;
      else if (state.doc && state.doc.sectPr) {
        var colM = /<w:cols\b[^>]*w:num="(\d+)"/i.exec(state.doc.sectPr);
        if (colM && Number(colM[1]) > 1) dockMultiCols = Number(colM[1]);
      }
      if (dockMultiCols > 1) {
        body.style.columnCount = String(Math.min(4, dockMultiCols));
        body.style.columnGap = '28px';
      }
      page.appendChild(body);
      return { page: page, body: body, height: size.h - size.top - size.bottom };
    }

    function renderBlockList(blocks, container) {
      (blocks || []).forEach(function (b) {
        if (b.type === 'table') container.appendChild(renderTable(b));
        else if (b.type === 'paragraph') container.appendChild(renderParagraph(b));
      });
    }

    function layout() {
      var size = pageSizePx();
      pages.innerHTML = '';
      var current = newPage(size);
      var firstPage = current;
      pages.appendChild(current.page);
      state.doc.blocks.forEach(function (b) {
        var node = null;
        if (b.type === 'table') node = renderTable(b);
        else if (b.type === 'paragraph') node = renderParagraph(b);
        if (!node) return;
        var force = b.type === 'paragraph' && b.pageBreakBefore && current.body.childNodes.length > 0;
        if (force) { current = newPage(size); pages.appendChild(current.page); }
        current.body.appendChild(node);
        if (current.body.scrollHeight > current.height + 2 && current.body.childNodes.length > 1) {
          current = newPage(size);
          pages.appendChild(current.page);
          current.body.appendChild(node);
        }
      });
      // Headers/footers render once, on the first page: Word repeats them
      // on every page, but the editor shows the one editable copy.
      // Footnotes and comments render as sections after the body on the
      // last page. All four are .dock-p elements, so flush() writes edits
      // back to the part models through findBlockDeep.
      var headers = state.doc.headers || [];
      if (headers.length) {
        var hz = h('div', 'dock-header');
        hz.appendChild(h('div', 'dock-zone-label', 'Header'));
        headers.forEach(function (hf) { renderBlockList(hf.blocks, hz); });
        firstPage.body.insertBefore(hz, firstPage.body.childNodes[0] || null);
      }
      var footers = state.doc.footers || [];
      if (footers.length) {
        var fz = h('div', 'dock-footer');
        fz.appendChild(h('div', 'dock-zone-label', 'Footer'));
        footers.forEach(function (hf) { renderBlockList(hf.blocks, fz); });
        firstPage.body.appendChild(fz);
      }
      var fns = (state.doc.footnotes || []).filter(function (f) { return !f.special; });
      if (fns.length) {
        var nz = h('div', 'dock-notes');
        nz.appendChild(h('div', 'dock-zone-label', 'Footnotes'));
        fns.forEach(function (fn) { renderBlockList(fn.blocks, nz); });
        current.body.appendChild(nz);
      }
      var cmts = state.doc.comments || [];
      if (cmts.length) {
        var cz = h('div', 'dock-notes');
        cz.appendChild(h('div', 'dock-zone-label', 'Comments'));
        cmts.forEach(function (c) { renderBlockList(c.blocks, cz); });
        current.body.appendChild(cz);
      }
      state.pageCount = pages.childNodes.length;
      // Fit-to-width (responsive): unless the user set a zoom by hand, the
      // page is scaled down so its full width is visible — on a phone the
      // Letter page would otherwise show only its middle slice and force a
      // horizontal scroll to read from the left edge.
      // Render watermark overlay on every page when present
      if (state.doc && state.doc.watermark && state.doc.watermark.text) {
        var wm = state.doc.watermark;
        Array.prototype.forEach.call(pages.querySelectorAll('.dock-page'), function (pg) {
          var ov = h('div', 'dock-watermark');
          var sp = h('span', null, wm.text);
          sp.style.color = wm.color || '#cbd5e1';
          sp.style.opacity = String(wm.opacity !== undefined ? wm.opacity : 0.35);
          sp.style.fontSize = (wm.fontSize || 64) + 'px';
          if (wm.diagonal !== false) sp.style.transform = 'rotate(-35deg)';
          ov.appendChild(sp);
          pg.insertBefore(ov, pg.firstChild);
        });
      }
      // Render interactive SDT Content Control widgets (text, checkbox, dropdown, date, signature)
      if (state.doc && state.doc.blocks && DK.api) {
        if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
        var activeFields = docApiSession.fields.list();
        activeFields.forEach(function (f) {
          if (f.scope !== 'block') return;
          var pEl = pages.querySelector('.dock-p[data-block-id="' + f.blockId + '"]');
          if (!pEl || pEl.querySelector('.dock-field-badge, .dock-widget')) return;
          var locked = f.lock === 'contentLocked' || f.lock === 'sdtContentLocked';
          if (f.fieldType === 'checkbox') {
            var wrap = h('label', 'dock-widget dock-widget-chk');
            wrap.contentEditable = 'false';
            var cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = Boolean(f.checked);
            cb.disabled = locked || state.mode === 'viewing';
            cb.addEventListener('change', function () {
              docApiSession.fields.set(f.tag, cb.checked, { changeMode: 'direct' });
            });
            wrap.append(cb, h('span', 'dock-field-badge', f.tag));
            var firstRun = pEl.querySelector('span:not(.dock-field-badge)');
            if (firstRun && /^[☑☐]\s*/.test(firstRun.textContent || '')) {
              firstRun.textContent = firstRun.textContent.replace(/^[☑☐]\s*/, '');
              firstRun.dataset.dockChkClean = '1';
            }
            pEl.insertBefore(wrap, pEl.firstChild);
          } else if (f.fieldType === 'dropdown' && Array.isArray(f.options)) {
            var dw = h('span', 'dock-widget dock-widget-dd');
            dw.contentEditable = 'false';
            dw.appendChild(h('span', 'dock-field-badge', f.tag));
            var sel = document.createElement('select');
            sel.className = 'dock-widget-select';
            sel.disabled = locked || state.mode === 'viewing';
            f.options.forEach(function (opt) {
              var o = document.createElement('option');
              o.value = opt; o.textContent = opt;
              if (opt === f.value) o.selected = true;
              sel.appendChild(o);
            });
            sel.addEventListener('change', function () {
              docApiSession.fields.set(f.tag, sel.value);
            });
            dw.appendChild(sel);
            pEl.innerHTML = '';
            pEl.appendChild(dw);
          } else if (f.fieldType === 'date') {
            var dtW = h('span', 'dock-widget dock-widget-date');
            dtW.contentEditable = 'false';
            dtW.appendChild(h('span', 'dock-field-badge', f.tag));
            var dtIn = document.createElement('input');
            dtIn.type = 'date';
            dtIn.className = 'dock-widget-input';
            dtIn.value = String(f.value || '').slice(0, 10);
            dtIn.disabled = locked || state.mode === 'viewing';
            dtIn.addEventListener('change', function () {
              docApiSession.fields.set(f.tag, dtIn.value);
            });
            dtW.appendChild(dtIn);
            pEl.innerHTML = '';
            pEl.appendChild(dtW);
          } else if (f.fieldType === 'signature') {
            var sigCard = h('div', 'dock-widget dock-sig-card' + (f.signature ? ' signed' : ''));
            sigCard.contentEditable = 'false';
            if (f.signature) {
              if (f.signature.svgDataUrl) {
                var img = document.createElement('img');
                img.src = f.signature.svgDataUrl;
                img.className = 'dock-sig-img';
                img.alt = f.signature.signer;
                sigCard.appendChild(img);
              } else {
                sigCard.appendChild(h('div', 'dock-sig-cursive', f.signature.signer));
              }
              sigCard.appendChild(h('div', 'dock-sig-meta', '✍ Signed by ' + f.signature.signer + ' · ' + String(f.signature.signedAt || '').slice(0, 10) + (locked ? ' · 🔒 Locked' : '')));
            } else {
              var sBtn = h('button', 'dock-insp-btn ok', '✍ ' + (t.sign || 'Sign') + ' (' + f.alias + ')');
              sBtn.type = 'button';
              sBtn.disabled = locked || state.mode === 'viewing';
              sBtn.addEventListener('click', function () { openSignatureModal(f.tag, f.alias); });
              sigCard.appendChild(sBtn);
            }
            pEl.innerHTML = '';
            pEl.appendChild(sigCard);
          } else {
            var pill = h('span', 'dock-field-badge', f.tag + (locked ? ' 🔒' : ''));
            pill.contentEditable = 'false';
            pEl.insertBefore(pill, pEl.firstChild);
          }
        });
      }
      // Viewing mode locks contentEditable cleanly
      if (state.mode === 'viewing') {
        Array.prototype.forEach.call(pages.querySelectorAll('.dock-p'), function (pEl) {
          pEl.contentEditable = 'false';
        });
      }
      updateRuler();
      if (!state.zoomManual) fitToWidth();
      else applyZoom();
      updateStatus();
      if (typeof renderInspector === 'function' && inspectorEl && inspectorEl.classList.contains('on')) renderInspector();
    }

    // The zoom that makes the whole page width fit the canvas (never above
    // 100%). Canvas padding comes from the computed style, so the ≤820px
    // media query's narrower gutters are honoured. Returns 1 when the canvas
    // has no size yet (hidden mount) or there is no document.
    function computeFitZoom() {
      if (!state.doc) return 1;
      var avail = canvas.clientWidth;
      if (!avail || avail <= 0) return 1;
      // Desktop gutters (24px/side) when the computed style is unavailable.
      var DEFAULT_GUTTER = 48;
      var pad = DEFAULT_GUTTER;
      if (typeof getComputedStyle === 'function') {
        try {
          var cs = getComputedStyle(canvas);
          pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
        } catch (e) { /* keep the default gutters */ }
      }
      var pageW = pageSizePx().w;
      if (!pageW || pageW <= 0) return 1;
      var z = (avail - pad) / pageW;
      if (!Number.isFinite(z) || z <= 0) return 1;
      return Math.min(1, Math.round(z * 100) / 100);
    }

    function fitToWidth() {
      state.zoomManual = false;
      state.zoom = computeFitZoom();
      applyZoom();
      // The scaled pages wrapper is (100/zoom)% wide, so centre the canvas
      // on it — otherwise the fitted page sits off to the right.
      if (state.zoom < 1 && canvas.scrollWidth > canvas.clientWidth) {
        canvas.scrollLeft = (canvas.scrollWidth - canvas.clientWidth) / 2;
      }
      return state.zoom;
    }

    // fitZoom (website-era API, kept): like fitToWidth but never overrides
    // a zoom the user set by hand — a refit after a resize leaves a manual
    // zoom alone. Shares computeFitZoom so both paths agree on the value.
    function fitZoom() {
      if (state.zoomManual || !state.doc) return state.zoom;
      state.zoom = computeFitZoom();
      applyZoom();
      if (state.zoom < 1 && canvas.scrollWidth > canvas.clientWidth) {
        canvas.scrollLeft = (canvas.scrollWidth - canvas.clientWidth) / 2;
      }
      return state.zoom;
    }
    function applyZoom() {
      pages.style.transform = state.zoom === 1 ? '' : 'scale(' + state.zoom + ')';
      pages.style.width = state.zoom === 1 ? '100%' : (100 / state.zoom) + '%';
      zoomPct.textContent = Math.round(state.zoom * 100) + '%';
      zoomRange.value = String(Math.round(state.zoom * 100));
    }

    // The ribbon scrolls horizontally on narrow screens; fade its right edge
    // while more groups hide off-screen so the scroll is discoverable. The
    // mask paints on the ribbon's own box, so it stays on the visible edge
    // as the user scrolls (an ::after would scroll away with the content).
    function updateRibbonFade() {
      if (!ribbon || typeof ribbon.scrollWidth !== 'number' || typeof ribbon.clientWidth !== 'number') return;
      var more = ribbon.scrollWidth > ribbon.clientWidth + 1 &&
        ribbon.scrollLeft < ribbon.scrollWidth - ribbon.clientWidth - 1;
      // Both class names are kept: the website branch used `more`, the
      // editor branch renamed it `has-more`; the CSS defines both rules.
      ribbon.classList.toggle('has-more', more);
      ribbon.classList.toggle('more', more);
    }
    ribbon.addEventListener('scroll', updateRibbonFade);

    function updateStatus() {
      var wc = DK.ops.wordCount(state.doc);
      stPage.textContent = t.page + ' ' + state.currentPage + ' ' + t.of + ' ' + state.pageCount;
      stWords.textContent = wc.words + ' ' + t.words;
    }

    function seedCollabTexts() {
      if (!state.doc || !state.doc.blocks) return;
      state.doc.blocks.forEach(function (b) {
        if (b && b.type === 'paragraph' && b._origText == null) {
          b._origText = (b.runs || []).map(function (r) { return r.text || ''; }).join('');
        }
      });
    }

    function docIsBlank() {
      if (!state.doc || !state.doc.blocks) return true;
      return !state.doc.blocks.some(function (b) {
        if (!b) return false;
        if (b.type !== 'paragraph') return true;
        return (b.runs || []).some(function (r) { return String(r.text || '').trim() !== ''; });
      });
    }

    function renderEmptyState() {
      if (!featureOn('emptyState')) return;
      if (!docIsBlank()) return;
      if (pages.querySelector('.dock-empty')) return;
      var card = h('div', 'dock-empty');
      var title = h('div', 'dock-empty-title', cfg.locale === 'id' ? 'Kanvas kosong' : 'Blank canvas');
      var sub = h('div', 'dock-empty-sub', cfg.locale === 'id' ? 'Mulai dari sini: tulis langsung, tempel teks, atau pakai template.' : 'Start here: type directly, paste content, or choose a template.');
      var row = h('div', 'dock-empty-actions');
      var write = h('button', 'dock-btn wide', cfg.locale === 'id' ? 'Mulai menulis' : 'Start writing');
      write.type = 'button';
      write.addEventListener('click', function () {
        var block = state.doc.blocks.filter(function (b) { return b && b.type === 'paragraph'; })[0];
        if (!block) {
          block = { id: 'dk' + Date.now(), type: 'paragraph', runs: [{ text: '' }] };
          state.doc.blocks.push(block);
          rerender();
        }
        var node = pages.querySelector('[data-block-id="' + block.id + '"]');
        if (node) { node.focus(); setCaretOffset(node, 0); }
        setDirty(true);
      });
      var tpl = h('button', 'dock-btn wide', cfg.locale === 'id' ? 'Pilih template' : 'Choose template');
      tpl.type = 'button';
      tpl.addEventListener('click', function () { templatePop.toggle(tpl); });
      row.append(write, tpl);
      card.append(title, sub, row);
      var host = pages.querySelector('.dock-pagebody') || pages.querySelector('.dock-page');
      if (host) host.insertBefore(card, host.firstChild); else pages.appendChild(card);
    }

    canvas.addEventListener('input', function () {
      var card = pages.querySelector('.dock-empty');
      if (card) card.remove();
    });

    function rerender() {
      if (!state.doc) return;
      seedCollabTexts();
      listLabels = DK.ops.listLabels(state.doc);
      footnoteNums = DK.ops.footnoteNumbers(state.doc);
      commentNums = DK.ops.commentNumbers(state.doc);
      layout();
      renderEmptyState();
      refreshToolbarState();
    }

    // --- DOM → model ------------------------------------------------------

    var FMT_KEYS = ['bold', 'italic', 'underline', 'strike', 'superscript', 'subscript',
      'color', 'size', 'font', 'highlight', 'insAuthor', 'delAuthor', 'link', 'linkAnchor'];

    function sameFmt(a, b) {
      return FMT_KEYS.every(function (k) { return (a[k] || null) === (b[k] || null); });
    }

    // Read a paragraph element back into model runs. `oldRuns` is the
    // paragraph's current model runs: an <img> carries no text, so its run
    // is recovered from oldRuns by relationship id and kept by identity
    // (drawingRaw and all). Without this, the first keystroke after a
    // picture is shown would drop the picture from the model.
    function readParagraphEl(pEl, oldRuns) {
      var runs = [];
      function walk(node, fmt) {
        for (var i = 0; i < node.childNodes.length; i++) {
          var n = node.childNodes[i];
          if (n.nodeType === 3) {
            if (n.nodeValue) runs.push(Object.assign({ text: n.nodeValue }, fmt));
            continue;
          }
          if (n.nodeType !== 1) continue;
          if (n.classList && (n.classList.contains('dock-listmark') || n.classList.contains('dock-field-badge'))) continue;
          // Find highlights are visual only: walk through them with the
          // surrounding format so flush() merges the text back into one run.
          if (n.classList && n.classList.contains('dock-findmark')) { walk(n, fmt); continue; }
          if (n.tagName === 'BR') { runs.push(Object.assign({ text: '\n' }, fmt)); continue; }
          if (n.tagName === 'IMG') {
            var relId = n.dataset ? n.dataset.relId : null;
            var found = null;
            (oldRuns || []).forEach(function (r) {
              if (r.image && r.image.relId === relId) found = r;
            });
            if (found) runs.push(found);
            continue;
          }
          // Footnote/comment markers and field scaffolding are atomic runs
          // recovered from the marker element's data attributes (like the
          // <img> recovery above): without this, the first keystroke after
          // a marker is shown would drop the marker from the model.
          if (n.dataset && (n.dataset.fnId !== undefined || n.dataset.cmtId !== undefined ||
              n.dataset.fldchar !== undefined || n.dataset.instr !== undefined)) {
            var mr = { text: '' };
            if (n.dataset.fnId !== undefined) mr.footnoteId = parseInt(n.dataset.fnId, 10);
            if (n.dataset.cmtId !== undefined) mr.commentId = parseInt(n.dataset.cmtId, 10);
            if (n.dataset.fldchar !== undefined) mr.fldChar = n.dataset.fldchar;
            if (n.dataset.instr !== undefined) mr.instrText = n.dataset.instr;
            // A marker inside a linked span must not inherit the link: the
            // reference mark is not part of the hyperlink.
            runs.push(Object.assign(mr, fmt, { link: undefined, linkAnchor: undefined }));
            continue;
          }
          var f = Object.assign({}, fmt);
          if (n.dataset && n.dataset.link !== undefined) f.link = n.dataset.link;
          if (n.dataset && n.dataset.anchor !== undefined) f.linkAnchor = n.dataset.anchor;
          var tag = n.tagName.toLowerCase();
          if (tag === 'b' || tag === 'strong') f.bold = true;
          if (tag === 'i' || tag === 'em') f.italic = true;
          if (tag === 'u') f.underline = true;
          if (tag === 's' || tag === 'strike' || tag === 'del') f.strike = true;
          if (tag === 'sup') f.superscript = true;
          if (tag === 'sub') f.subscript = true;
          if (n.style) {
            if (n.style.fontWeight === '700' || n.style.fontWeight === 'bold') f.bold = true;
            if (n.style.fontStyle === 'italic') f.italic = true;
            if (n.style.textDecoration && n.style.textDecoration.indexOf('underline') !== -1) f.underline = true;
            if (n.style.textDecoration && n.style.textDecoration.indexOf('line-through') !== -1) f.strike = true;
            if (n.style.verticalAlign === 'super') f.superscript = true;
            if (n.style.verticalAlign === 'sub') f.subscript = true;
            if (n.style.color) f.color = n.style.color.replace(/^#/, '').toUpperCase();
            if (n.style.fontSize) f.size = parseFloat(n.style.fontSize);
            if (n.style.fontFamily) f.font = n.style.fontFamily.replace(/["']/g, '');
            if (n.style.backgroundColor && n.style.backgroundColor !== 'transparent') {
              f.highlight = n.style.backgroundColor;
            }
          }
          if (n.classList && n.classList.contains('dock-ins')) {
            f.insAuthor = (n.title || '').replace('Inserted by ', '');
            f.insDate = new Date().toISOString();
          }
          if (n.classList && n.classList.contains('dock-del')) {
            f.delAuthor = (n.title || '').replace('Deleted by ', '');
            f.delDate = new Date().toISOString();
          }
          walk(n, f);
        }
      }
      walk(pEl, {});
      // Runs that carry a reference or field (image, footnote/comment
      // marker, fldChar/instrText) never merge with their neighbours: merging
      // would swallow the marker into the text run (or text into it).
      function isAtomic(r) {
        return !!(r.image ||
          (r.footnoteId !== null && r.footnoteId !== undefined) ||
          (r.commentId !== null && r.commentId !== undefined) ||
          r.fldChar ||
          (r.instrText !== null && r.instrText !== undefined));
      }
      var merged = [];
      runs.forEach(function (r) {
        var last = merged[merged.length - 1];
        if (isAtomic(r) || !last || isAtomic(last) || !sameFmt(last, r)) merged.push(r);
        else last.text += r.text;
      });
      return merged;
    }

    function flush() {
      if (!state.doc) return;
      pages.querySelectorAll('.dock-p').forEach(function (pEl) {
        var id = pEl.dataset.blockId;
        if (!id) return;
        var block = DK.ops.findBlockDeep(state.doc, id);
        if (block && block.type === 'paragraph') block.runs = readParagraphEl(pEl, block.runs);
      });
    }


    // --- drag selection across blocks ------------------------------------
    // Every paragraph is its own contenteditable host, so Chrome cannot extend a
    // native selection across two of them. Track the drag ourselves and paint it
    // with the CSS Custom Highlight API (no DOM mutation, no model change).
    var dragSel = null;

    function docTextNodes(root) {
      var out = [];
      var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      var n;
      while ((n = w.nextNode())) out.push(n);
      return out;
    }

    function caretAt(x, y) {
      if (!document.caretRangeFromPoint) return null;
      var r = document.caretRangeFromPoint(x, y);
      if (!r) return null;
      var node = r.startContainer;
      var elNode = node.nodeType === 1 ? node : node.parentNode;
      var pEl = elNode && elNode.closest ? elNode.closest('.dock-p') : null;
      return pEl ? { p: pEl, node: node, offset: r.startOffset } : null;
    }

    function rangeForBlock(pEl, from, to) {
      var nodes = docTextNodes(pEl);
      if (!nodes.length) return null;
      var range = document.createRange();
      try {
        if (!from) range.setStart(nodes[0], 0);
        else range.setStart(from.node, Math.min(from.offset, (from.node.textContent || '').length));
        if (!to) {
          var last = nodes[nodes.length - 1];
          range.setEnd(last, (last.textContent || '').length);
        } else {
          range.setEnd(to.node, Math.min(to.offset, (to.node.textContent || '').length));
        }
      } catch (e) { return null; }
      return range;
    }

    function paintDragSelection() {
      if (!dragSel || !window.CSS || !CSS.highlights || typeof Highlight === 'undefined') return;
      var all = Array.prototype.slice.call(pages.querySelectorAll('.dock-p'));
      var i0 = all.indexOf(dragSel.anchor.p);
      var i1 = all.indexOf(dragSel.focus.p);
      if (i0 === -1 || i1 === -1) return;
      if (i0 > i1) { var t = i0; i0 = i1; i1 = t; }
      var ranges = [];
      for (var i = i0; i <= i1; i++) {
        var first = i === i0 ? dragSel.anchor : null;
        var last = i === i1 ? dragSel.focus : null;
        if (i0 === i1) {
          if (first.offset <= last.offset) ranges.push(rangeForBlock(all[i], first, last));
          else ranges.push(rangeForBlock(all[i], last, first));
        } else if (i === i0) ranges.push(rangeForBlock(all[i], first, null));
        else if (i === i1) ranges.push(rangeForBlock(all[i], null, last));
        else ranges.push(rangeForBlock(all[i], null, null));
      }
      var hl = new Highlight();
      ranges.filter(Boolean).forEach(function (r) { hl.add(r); });
      CSS.highlights.set('dock-drag', hl);
      dragSel.ranges = ranges.filter(Boolean);
      dragSel.text = dragSel.ranges.map(function (r) { return r.toString(); }).join('\n');
    }

    function clearDragSelection() {
      dragSel = null;
      if (window.CSS && CSS.highlights) CSS.highlights.delete('dock-drag');
    }

    canvas.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      clearDragSelection();
      var caret = caretAt(e.clientX, e.clientY);
      if (!caret) return;
      dragSel = { anchor: caret, focus: caret, ranges: [], text: '', moved: false, x: e.clientX, y: e.clientY };
    });

    document.addEventListener('mousemove', function (e) {
      if (!dragSel) return;
      var caret = caretAt(e.clientX, e.clientY);
      if (!caret) return;
      if (!dragSel.moved) {
        var dx = Math.abs((e.clientX || 0) - (dragSel.x || 0));
        var dy = Math.abs((e.clientY || 0) - (dragSel.y || 0));
        if (dx < 3 && dy < 3) return;
        dragSel.moved = true;
      }
      dragSel.focus = caret;
      paintDragSelection();
    });

    document.addEventListener('mouseup', function () {
      if (!dragSel) return;
      if (!dragSel.moved) { clearDragSelection(); return; }
      var sel = window.getSelection && window.getSelection();
      if (sel && sel.removeAllRanges) sel.removeAllRanges();
    });

    document.addEventListener('copy', function (e) {
      if (!dragSel || !dragSel.text) return;
      e.clipboardData.setData('text/plain', dragSel.text);
      e.preventDefault();
    });

    // --- selection --------------------------------------------------------

    function currentParagraphEl() {
      var sel = window.getSelection();
      if (!sel || !sel.anchorNode) return null;
      var node = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentNode;
      while (node && node !== canvas) {
        if (node.classList && node.classList.contains('dock-p')) return node;
        node = node.parentNode;
      }
      return null;
    }

    function selectionOffsets(pEl) {
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount) return null;
      var range = sel.getRangeAt(0);
      if (!pEl.contains(range.startContainer) || !pEl.contains(range.endContainer)) return null;
      var pre = document.createRange();
      pre.selectNodeContents(pEl);
      pre.setEnd(range.startContainer, range.startOffset);
      var start = pre.toString().length;
      return { start: start, end: start + range.toString().length };
    }

    function restoreSelection(blockId, start, end) {
      var pEl = pages.querySelector('.dock-p[data-block-id="' + blockId + '"]');
      if (!pEl) return;
      var walker = document.createTreeWalker(pEl, NodeFilter.SHOW_TEXT);
      var acc = 0, node, startNode = null, startOff = 0, endNode = null, endOff = 0;
      while ((node = walker.nextNode())) {
        var len = node.nodeValue.length;
        if (startNode === null && start <= acc + len) { startNode = node; startOff = start - acc; }
        if (endNode === null && end <= acc + len) { endNode = node; endOff = end - acc; }
        acc += len;
      }
      if (!startNode) return;
      var range = document.createRange();
      try {
        range.setStart(startNode, Math.max(0, Math.min(startOff, startNode.nodeValue.length)));
        var endN = endNode || startNode;
        range.setEnd(endN, Math.max(0, Math.min(endOff, endN.nodeValue.length)));
      } catch (e) { return; }
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }

    // --- commands ---------------------------------------------------------

    function selectedBlock() {
      var pEl = currentParagraphEl();
      if (!pEl) return null;
      var b = DK.ops.findBlockDeep(state.doc, pEl.dataset.blockId);
      return b && b.type === 'paragraph' ? b : null;
    }

    function applyRunAttr(attrs) {
      flush();
      var pEl = currentParagraphEl();
      var block = pEl ? DK.ops.findBlockDeep(state.doc, pEl.dataset.blockId) : null;
      if (!block || block.type !== 'paragraph') return false;
      var offs = pEl ? selectionOffsets(pEl) : null;
      var start = 0, end = DK.ops.paragraphText(block).length;
      if (offs && offs.end > offs.start) { start = offs.start; end = offs.end; }
      if (start >= end) return false;
      snap();
      DK.ops.formatRange(block, start, end, attrs);
      rerender();
      restoreSelection(block.id, start, end);
      setDirty(true);
      dispatch(el, 'dock:change', { reason: 'format' });
      return true;
    }

    function toggleInline(key) {
      var block = selectedBlock();
      if (!block) return;
      var pEl = currentParagraphEl();
      var offs = selectionOffsets(pEl);
      var start = offs && offs.end > offs.start ? offs.start : 0;
      var end = offs && offs.end > offs.start ? offs.end : DK.ops.paragraphText(block).length;
      var acc = 0, active = false;
      block.runs.forEach(function (r) {
        var len = (r.text || '').length;
        if (acc < end && acc + len > start && r[key]) active = true;
        acc += len;
      });
      var attrs = {};
      attrs[key] = active ? null : true;
      applyRunAttr(attrs);
    }

    function setParagraphFormat(attrs) {
      flush();
      var block = selectedBlock();
      if (!block) return;
      snap();
      DK.ops.setParagraphFormat(state.doc, block.id, attrs);
      rerender();
      setDirty(true);
      dispatch(el, 'dock:change', { reason: 'paragraph' });
    }

    function applyStyle(styleId) {
      flush();
      var block = selectedBlock();
      if (!block) return;
      snap();
      block.style = styleId === 'Normal' ? null : styleId;
      block.pPrEdited = true;
      if (styleId === 'Heading1' || styleId === 'Heading2' || styleId === 'Heading3') {
        block.spacing = { before: 240, after: 60 };
      } else if (styleId === 'Title') {
        block.spacing = { before: 360, after: 120 };
      } else if (styleId === 'NoSpacing') {
        block.spacing = { before: 0, after: 0, line: 240, lineRule: 'auto' };
      }
      rerender();
      setDirty(true);
      dispatch(el, 'dock:change', { reason: 'style' });
    }

    function toggleListCmd(kind) {
      flush();
      var block = selectedBlock();
      if (!block) return;
      snap();
      DK.ops.toggleList(state.doc, block.id, kind);
      rerender();
      setDirty(true);
      dispatch(el, 'dock:change', { reason: 'list' });
    }

    function indentCmd(delta) {
      flush();
      var block = selectedBlock();
      if (!block) return;
      snap();
      DK.ops.adjustIndent(state.doc, block.id, delta);
      rerender();
      setDirty(true);
    }

    function clearFmt() {
      flush();
      var block = selectedBlock();
      if (!block) return;
      snap();
      DK.ops.clearFormatting(block);
      rerender();
      setDirty(true);
    }

    function setFontFamily(name) {
      applyRunAttr({ font: name === 'Calibri' ? null : name });
    }

    function setFontSize(size) {
      var n = parseFloat(size);
      if (!Number.isFinite(n)) return;
      applyRunAttr({ size: n === 11 ? null : n });
    }

    function stepSize(delta) {
      var cur = parseFloat(sizeSelect.value) || 11;
      var next = Math.max(8, Math.min(72, cur + delta));
      sizeSelect.value = String(next);
      setFontSize(String(next));
    }

    // --- toolbar factories ------------------------------------------------

    function group(label, minWidth) {
      var g = h('div', 'dock-group');
      if (minWidth) g.style.minWidth = minWidth + 'px';
      var grow = h('div', 'dock-grow');
      g.appendChild(grow);
      g.appendChild(h('div', 'dock-glabel', label));
      return { root: g, grow: grow };
    }

    function iconBtn(icon, title, onPress) {
      var b = h('button', 'dock-btn sq', '');
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.innerHTML = icon;
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', onPress);
      return b;
    }

    function textBtn(icon, label, title, onPress) {
      var b = h('button', 'dock-btn wide', '');
      b.type = 'button';
      b.title = title;
      b.innerHTML = icon + '<span class="lbl">' + label + '</span>';
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', onPress);
      return b;
    }

    function letterBtn(ch, title, onPress, style) {
      var b = h('button', 'dock-btn sq', '');
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', title);
      var s = h('span', null, ch);
      s.style.fontWeight = style && style.bold ? '700' : '400';
      s.style.fontStyle = style && style.italic ? 'italic' : 'normal';
      if (style && style.underline) s.style.textDecoration = 'underline';
      if (style && style.strike) s.style.textDecoration = 'line-through';
      s.style.fontSize = (style && style.small ? '11px' : '14px');
      b.appendChild(s);
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', onPress);
      return b;
    }

    function selectEl(cls, options, onChange) {
      var s = document.createElement('select');
      s.className = 'dock-select ' + cls;
      options.forEach(function (o) {
        var op = document.createElement('option');
        op.value = o.value;
        op.textContent = o.label;
        s.appendChild(op);
      });
      s.addEventListener('change', function () { onChange(s.value); });
      return s;
    }

    function popover(build) {
      var pop = h('div', 'dock-pop');
      el.appendChild(pop);
      var open = false;
      var currentAnchor = null;
      return {
        close: function () { pop.classList.remove('on'); open = false; },
        toggle: function (anchor) {
          if (open) { pop.classList.remove('on'); open = false; return; }
          pop.innerHTML = '';
          build(pop);
          currentAnchor = anchor;
          pop.__anchor = anchor;
          var host = el.getBoundingClientRect();
          var r = anchor.getBoundingClientRect();
          if (!r.width && !r.height) { pop.classList.remove('on'); open = false; return; }
          pop.style.left = '4px';
          pop.style.top = (r.bottom - host.top + 4) + 'px';
          pop.classList.add('on');
          var pw = pop.offsetWidth;
          var left = r.left - host.left;
          if (pw) left = Math.max(4, Math.min(left, host.width - pw - 8));
          pop.style.left = left + 'px';
          open = true;
        },
        isOpen: function () { return open; },
        anchor: function () { return currentAnchor; },
      };
    }

    document.addEventListener('mousedown', function (e) {
      if (!el.isConnected) return;
      ribbon.querySelectorAll('.dock-pop.on').forEach(function (pop) {
        if (!pop.contains(e.target) && !pop.__anchor || (pop.__anchor && !pop.__anchor.contains(e.target))) {
          if (!pop.contains(e.target)) pop.classList.remove('on');
        }
      });
    });

    // --- HOME -------------------------------------------------------------

    var home = panels.home;

    var gClip = group(t.clipboard, 128);
    var clipWrap = h('div', 'dock-clip-wrap');
    var pasteBig = textBtn(IC.paste, t.paste, t.paste, function () { doPaste(); });
    pasteBig.classList.add('dock-paste-big');
    var clipStack = h('div', 'dock-clip-stack');
    clipStack.append(
      textBtn(IC.cut, t.cut, t.cut, function () { doCut(); }),
      textBtn(IC.copy, t.copy, t.copy, function () { doCopy(); }),
      textBtn(IC.painter, cfg.locale === 'id' ? 'Format' : 'Painter', t.formatPainter, copyFormat)
    );
    clipWrap.append(pasteBig, clipStack);
    gClip.grow.appendChild(clipWrap);
    home.appendChild(gClip.root);

    var gFont = group(t.font, 272);
    var fontCol = h('div', 'dock-groups');
    var fontRow1 = h('div', 'dock-grow');
    var fontSelect = selectEl('font', FONTS.map(function (f) { return { value: f, label: f }; }),
      function (v) { setFontFamily(v); });
    fontSelect.value = 'Calibri';
    var sizeSelect = selectEl('size', SIZES.map(function (s) {
      return { value: String(s), label: String(s) };
    }), function (v) { setFontSize(v); });
    sizeSelect.value = '11';
    var growFont = iconBtn('A<sup style="font-size:8px">+</sup>', t.growFont, function () { stepSize(2); });
    var shrinkFont = iconBtn('A<sub style="font-size:8px">−</sub>', t.shrinkFont, function () { stepSize(-2); });
    fontRow1.append(fontSelect, sizeSelect, growFont, shrinkFont);

    var fontRow2 = h('div', 'dock-grow');
    var bBold = letterBtn('B', t.bold, function () { toggleInline('bold'); }, { bold: true });
    var bItalic = letterBtn('I', t.italic, function () { toggleInline('italic'); }, { italic: true });
    var bUnder = letterBtn('U', t.underline, function () { toggleInline('underline'); }, { underline: true });
    var bStrike = letterBtn('S', t.strike, function () { toggleInline('strike'); }, { strike: true });
    var bSub = letterBtn('x₂', t.subscript, function () { toggleInline('subscript'); }, { small: true });
    var bSup = letterBtn('x²', t.superscript, function () { toggleInline('superscript'); }, { small: true });

    var colorBtn = iconBtn('<span class="dock-font-color-ic"><span>A</span><span class="dock-swatch" style="background:#c00000"></span></span>', t.fontColor,
      function () { colorPop.toggle(colorBtn); });
    colorBtn.classList.add('has-caret');
    var colorPop = popover(function (pop) {
      var grid = h('div', 'dock-colors');
      COLORS.forEach(function (c) {
        var sw = h('div', 'dock-color');
        sw.style.background = c[0];
        sw.title = c[1];
        sw.addEventListener('mousedown', function (e) { e.preventDefault(); });
        sw.addEventListener('click', function () {
          applyRunAttr({ color: c[0].replace('#', '').toUpperCase() });
          colorPop.close();
        });
        grid.appendChild(sw);
      });
      pop.appendChild(grid);
    });

    var hlBtn = iconBtn('<span class="dock-font-color-ic"><span style="font-size:11px">ab</span><span class="dock-swatch" style="background:#fde047"></span></span>',
      t.highlight, function () { hlPop.toggle(hlBtn); });
    hlBtn.classList.add('has-caret');
    var hlPop = popover(function (pop) {
      var grid = h('div', 'dock-colors');
      HIGHLIGHTS.forEach(function (c) {
        var sw = h('div', 'dock-color');
        sw.style.background = c[0] === 'none' ? '#fff' : highlightCss(c[0]);
        sw.title = c[1];
        sw.addEventListener('mousedown', function (e) { e.preventDefault(); });
        sw.addEventListener('click', function () {
          applyRunAttr({ highlight: c[0] === 'none' ? null : c[0] });
          hlPop.close();
        });
        grid.appendChild(sw);
      });
      pop.appendChild(grid);
    });

    var clearBtn = iconBtn('<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M2.2 11.5L5.2 3.5l3 8M3.1 9h4.2"/><path d="M9.5 11.2l2.8-2.8 2 2-2.2 2.2H9.8l-.3-1.4Z" fill="#fce7f3" stroke="#be185d"/></svg>', t.clearFormat, clearFmt);
    fontRow2.append(bBold, bItalic, bUnder, bStrike, bSub, bSup, colorBtn, hlBtn, clearBtn);
    fontCol.append(fontRow1, fontRow2);
    gFont.grow.appendChild(fontCol);
    home.appendChild(gFont.root);

    var gPara = group(t.paragraph, 184);
    var paraCol = h('div', 'dock-groups');
    var pRow1 = h('div', 'dock-grow');
    var pRow2 = h('div', 'dock-grow');
    var bulletBtn = iconBtn(IC.bullets, t.bullets, function () { toggleListCmd('bullet'); });
    var numberBtn = iconBtn(IC.numbering, t.numbering, function () { toggleListCmd('number'); });
    var indentDec = iconBtn(IC.indentDec, t.decreaseIndent, function () { indentCmd(-720); });
    var indentInc = iconBtn(IC.indentInc, t.increaseIndent, function () { indentCmd(720); });
    var alignL = iconBtn(IC.alignL, t.alignLeft, function () { setParagraphFormat({ jc: 'left' }); });
    var alignC = iconBtn(IC.alignC, t.alignCenter, function () { setParagraphFormat({ jc: 'center' }); });
    var alignR = iconBtn(IC.alignR, t.alignRight, function () { setParagraphFormat({ jc: 'right' }); });
    var alignJ = iconBtn(IC.alignJ, t.justify, function () { setParagraphFormat({ jc: 'both' }); });

    var lsBtn = iconBtn(IC.lineSpacing, t.lineSpacing, function () { lsPop.toggle(lsBtn); });
    var lsPop = popover(function (pop) {
      var menu = h('div', 'dock-menu');
      [['1.0', 240], ['1.15', 276], ['1.5', 360], ['2.0', 480]].forEach(function (o) {
        var b = h('button', null, o[0]);
        b.addEventListener('click', function () {
          setParagraphFormat({ spacing: { line: o[1], lineRule: 'auto' } });
          lsPop.close();
        });
        menu.appendChild(b);
      });
      var sep = h('div');
      sep.style.cssText = 'height:1px;background:#e6e8eb;margin:4px 0';
      menu.appendChild(sep);
      [['+6pt ' + (cfg.locale === 'id' ? 'sebelum' : 'before'), { before: 120 }],
       ['+12pt ' + (cfg.locale === 'id' ? 'sesudah' : 'after'), { after: 240 }],
       [(cfg.locale === 'id' ? 'Hapus spasi' : 'Remove spacing'), { before: 0, after: 0 }]]
        .forEach(function (o) {
          var b = h('button', null, o[0]);
          b.addEventListener('click', function () { setParagraphFormat({ spacing: o[1] }); lsPop.close(); });
          menu.appendChild(b);
        });
      pop.appendChild(menu);
    });

    var shadeBtn = iconBtn(IC.shading, t.shading, function () { shadePop.toggle(shadeBtn); });
    var shadePop = popover(function (pop) {
      var grid = h('div', 'dock-colors');
      [['none', '#fff'], ['FFF2CC', '#FFF2CC'], ['E2EFDA', '#E2EFDA'], ['DDEBF7', '#DDEBF7'],
       ['FCE4D6', '#FCE4D6'], ['EDEDED', '#EDEDED'], ['F8CBAD', '#F8CBAD'], ['D9E2F3', '#D9E2F3']]
        .forEach(function (c) {
          var sw = h('div', 'dock-color');
          sw.style.background = c[1];
          sw.title = c[0];
          sw.addEventListener('mousedown', function (e) { e.preventDefault(); });
          sw.addEventListener('click', function () {
            setParagraphFormat({ shading: c[0] === 'none' ? null : c[0] });
            shadePop.close();
          });
          grid.appendChild(sw);
        });
      pop.appendChild(grid);
    });

    var pilcrowBtn = iconBtn('¶', cfg.locale === 'id' ? 'Tampilkan/Sembunyikan tanda paragraf (¶)' : 'Show/Hide formatting marks (¶)', function () {
      var on = el.classList.toggle('show-marks');
      pilcrowBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    pilcrowBtn.classList.add('dock-pilcrow');
    pilcrowBtn.setAttribute('aria-pressed', 'false');
    lsBtn.classList.add('has-caret');
    shadeBtn.classList.add('has-caret');
    pRow1.append(bulletBtn, numberBtn, indentDec, indentInc, pilcrowBtn);
    pRow2.append(alignL, alignC, alignR, alignJ, lsBtn, shadeBtn);
    paraCol.append(pRow1, pRow2);
    gPara.grow.appendChild(paraCol);
    home.appendChild(gPara.root);

    var gStyles = group(t.styles, 260);
    gStyles.root.classList.add('dock-g-styles');
    var stylesShell = h('div', 'dock-styles-shell');
    var styleStrip = h('div', 'dock-stylewrap');
    var styleChips = {};
    STYLE_PRESETS.forEach(function (sp) {
      var extraCls = sp.cls ? ' ' + sp.cls : (sp.id === 'Heading3' ? ' h3' : (sp.id === 'Subtitle' ? ' sub' : ''));
      var chip = h('button', 'dock-stylechip' + extraCls + (sp.id === 'Normal' ? ' active' : ''), t[sp.label]);
      chip.type = 'button';
      chip.title = t[sp.label];
      chip.dataset.styleId = sp.id;
      chip.addEventListener('mousedown', function (e) { e.preventDefault(); });
      chip.addEventListener('click', function () {
        applyStyle(sp.id);
        Object.keys(styleChips).forEach(function (k) { styleChips[k].classList.toggle('active', k === sp.id); });
      });
      styleChips[sp.id] = chip;
      styleStrip.appendChild(chip);
    });
    var stylesNav = h('div', 'dock-styles-nav');
    var stPrev = h('button', null, '');
    stPrev.innerHTML = '<svg width="8" height="8" viewBox="0 0 10 10" fill="currentColor"><path d="M2 6.8h6L5 2.8z"/></svg>';
    stPrev.type = 'button';
    stPrev.title = cfg.locale === 'id' ? 'Geser gaya ke kiri' : 'Scroll styles left';
    stPrev.addEventListener('click', function () { styleStrip.scrollLeft = Math.max(0, (styleStrip.scrollLeft || 0) - 140); });
    var stNext = h('button', null, '');
    stNext.innerHTML = '<svg width="8" height="8" viewBox="0 0 10 10" fill="currentColor"><path d="M2 3.2h6L5 7.2z"/></svg>';
    stNext.type = 'button';
    stNext.title = cfg.locale === 'id' ? 'Geser gaya ke kanan' : 'Scroll styles right';
    stNext.addEventListener('click', function () { styleStrip.scrollLeft = (styleStrip.scrollLeft || 0) + 140; });
    var stMore = h('button', null, '');
    stMore.innerHTML = '<svg width="9" height="9" viewBox="0 0 10 10" fill="currentColor"><rect x="1.5" y="1.5" width="7" height="1.2"/><path d="M2 4.5h6L5 8.5z"/></svg>';
    stMore.type = 'button';
    stMore.title = cfg.locale === 'id' ? 'Semua Gaya' : 'More Styles';
    var stMorePop = popover(function (pop) {
      var menu = h('div', 'dock-menu');
      STYLE_PRESETS.forEach(function (sp) {
        var b = h('button', null, t[sp.label]);
        b.type = 'button';
        b.addEventListener('click', function () {
          applyStyle(sp.id);
          Object.keys(styleChips).forEach(function (k) { styleChips[k].classList.toggle('active', k === sp.id); });
          stMorePop.close();
        });
        menu.appendChild(b);
      });
      pop.appendChild(menu);
    });
    stMore.addEventListener('click', function () { stMorePop.toggle(stMore); });
    stylesNav.append(stPrev, stNext, stMore);
    stylesShell.append(styleStrip, stylesNav);
    gStyles.grow.style.width = '100%';
    gStyles.grow.appendChild(stylesShell);
    home.appendChild(gStyles.root);

    var gEdit = group(t.editing, 108);
    var editStack = h('div', 'dock-edit-stack');
    editStack.append(
      textBtn(IC.find, t.find, t.find, openFind),
      textBtn(IC.replace, t.replace, t.replace, openFindReplace),
      textBtn(IC.selectAll, t.selectAll, t.selectAll, selectAllText)
    );
    gEdit.grow.appendChild(editStack);
    home.appendChild(gEdit.root);

    // --- INSERT -----------------------------------------------------------

    var gTable = group(t.table, 70);
    var tableBtn = iconBtn(IC.table, t.table, function () { tablePop.toggle(tableBtn); });
    var tablePop = popover(function (pop) {
      var grid = h('div', 'dock-grid');
      var hint = h('div', null, '8 × 8');
      hint.style.cssText = 'font-size:11px;color:#5f6368;margin-top:6px;text-align:center';
      for (var r = 0; r < 8; r++) {
        for (var c = 0; c < 8; c++) {
          (function (rr, cc) {
            var cell = document.createElement('i');
            cell.dataset.r = rr;
            cell.dataset.c = cc;
            cell.addEventListener('mouseenter', function () {
              grid.querySelectorAll('i').forEach(function (i2) {
                i2.classList.toggle('on', parseInt(i2.dataset.r, 10) <= rr &&
                  parseInt(i2.dataset.c, 10) <= cc);
              });
              hint.textContent = (rr + 1) + ' × ' + (cc + 1);
            });
            cell.addEventListener('mousedown', function (e) { e.preventDefault(); });
            cell.addEventListener('click', function () {
              insertTableCmd(rr + 1, cc + 1);
              tablePop.close();
            });
            grid.appendChild(cell);
          })(r, c);
        }
      }
      pop.appendChild(grid);
      pop.appendChild(hint);
    });
    gTable.grow.appendChild(tableBtn);

    var gPages = group(t.pagesGroup, 70);
    gPages.grow.appendChild(iconBtn(IC.pageBreak, t.pageBreak, insertPageBreakCmd));

    var gSym = group(t.symbol, 150);
    var symBtn = iconBtn(IC.symbol, t.symbol, function () { symPop.toggle(symBtn); });
    var symPop = popover(function (pop) {
      var grid = h('div', 'dock-colors');
      grid.style.gridTemplateColumns = 'repeat(8,26px)';
      ['©', '®', '™', '€', '£', '¥', '§', '¶', '±', '×', '÷', '≠', '≤', '≥', '∞', '→',
       '←', '↑', '↓', '•', '…', '°', 'µ', '∑'].forEach(function (ch) {
        var b = h('div', 'dock-color', ch);
        b.style.cssText += ';display:grid;place-items:center;background:#fff;font-size:13px';
        b.addEventListener('mousedown', function (e) { e.preventDefault(); });
        b.addEventListener('click', function () { insertText(ch); symPop.close(); });
        grid.appendChild(b);
      });
      pop.appendChild(grid);
    });
    gSym.grow.append(textBtn(IC.date, t.date, t.date, insertDateCmd), symBtn);

    var gPic = group(t.pictures, 70);
    var picInput = document.createElement('input');
    picInput.type = 'file';
    picInput.accept = 'image/png,image/jpeg,image/gif,image/bmp';
    picInput.hidden = true;
    el.appendChild(picInput);
    var picBtn = iconBtn(IC.picture, t.pictures, function () { picInput.click(); });
    gPic.grow.appendChild(picBtn);
    picInput.addEventListener('change', function () {
      var f = picInput.files && picInput.files[0];
      if (!f) return;
      insertImageFile(f);
      picInput.value = '';
    });

    var gRef = group(t.references, 300);
    gRef.grow.append(
      textBtn(IC.footnote, t.footnote, t.footnote, footnoteCmd),
      textBtn(IC.template, 'Header/Footer', 'Header & Footer', openHeaderFooter),
      textBtn(IC.link, t.insertLink, t.insertLink, linkCmd),
      textBtn(IC.toc, t.tableOfContents, t.tableOfContents, tocCmd)
    );
    function insertSdtWidgetCmd(kind) {
      if (!state.doc || state.mode === 'viewing') return;
      flush();
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      if (!docApiSession) return;
      var ps = DK.ops.allParagraphs(state.doc);
      var targetId = (state.caretBlock && DK.ops.findBlockDeep(state.doc, state.caretBlock)) ? state.caretBlock : (ps[ps.length - 1] && ps[ps.length - 1].block.id);
      var tag = kind + '_' + Date.now().toString(36).slice(-4);
      var spec = { blockId: targetId, tag: tag, fieldType: kind };
      if (kind === 'text') { spec.alias = 'Text Field'; spec.value = '[Enter text]'; }
      else if (kind === 'checkbox') { spec.alias = 'Approval Checkbox'; spec.checked = false; }
      else if (kind === 'dropdown') { spec.alias = 'Status'; spec.options = ['Draft', 'In Review', 'Approved', 'Executed']; spec.value = 'Draft'; }
      else if (kind === 'date') { spec.alias = 'Effective Date'; spec.value = new Date().toISOString().slice(0, 10); }
      else if (kind === 'signature') { spec.alias = 'Authorized Signatory'; }
      snap();
      docApiSession.fields.create(spec);
      rerender();
      setDirty(true);
      if (inspectorEl && inspectorEl.classList.contains('on')) renderInspector();
    }

    function openMailMergeModal() {
      if (!state.doc) return;
      flush();
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      var fullTxt = DK.ops.docText(state.doc);
      var tags = [];
      var re = /\{\{([^{}#\/][^}]*)\}\}/g;
      var m;
      while ((m = re.exec(fullTxt))) {
        var k = m[1].trim();
        if (k && tags.indexOf(k) === -1) tags.push(k);
      }
      var hasLoops = /\{\{#each\s+/.test(fullTxt);
      var overlay = h('div', 'dock-modal on');
      var card = h('div', 'card');
      card.style.maxWidth = '500px';
      card.appendChild(h('h3', null, t.mailMerge || 'Mail Merge'));
      var desc = h('p', null, tags.length
        ? ('Detected ' + tags.length + ' template tag(s)' + (hasLoops ? ' + loop block(s)' : '') + '. Fill values or JSON below and merge live into OOXML:')
        : 'No {{variable}} tags found yet. You can insert {{client.name}} or {{#each items}}...{{/each}} anywhere in the document, or paste JSON data below:');
      desc.style.cssText = 'font-size:12.5px;color:var(--dk-muted);margin:0 0 8px';
      card.appendChild(desc);

      var sampleObj = {};
      tags.forEach(function (tg) {
        var parts = tg.split('.');
        var cur = sampleObj;
        for (var i = 0; i < parts.length - 1; i++) { cur[parts[i]] = cur[parts[i]] || {}; cur = cur[parts[i]]; }
        cur[parts[parts.length - 1]] = parts[parts.length - 1].toUpperCase();
      });
      if (hasLoops && !sampleObj.items) {
        sampleObj.items = [
          { name: 'Core Engine License', qty: 1, price: '$0 (MIT)' },
          { name: 'Multi-Language SDK', qty: 6, price: 'Included' },
        ];
      }
      var ta = document.createElement('textarea');
      ta.className = 'dock-mm-json';
      ta.rows = 8;
      ta.value = JSON.stringify(sampleObj, null, 2);
      card.appendChild(ta);

      var statusMsg = h('div', null, '');
      statusMsg.style.cssText = 'font-size:12px;margin:6px 0;color:#dc2626';
      card.appendChild(statusMsg);

      var row = h('div', 'row');
      var applyBtn = h('button', 'dock-btn primary', 'Apply Mail-Merge');
      applyBtn.type = 'button';
      applyBtn.addEventListener('click', function () {
        try {
          var payload = JSON.parse(ta.value || '{}');
          snap();
          var res = docApiSession.renderTemplate(payload);
          rerender();
          setDirty(true);
          if (typeof updateSealBadge === 'function') updateSealBadge();
          overlay.remove();
          showModal(t.mailMerge || 'Mail Merge', 'Merged ' + res.replacements + ' placeholder(s) and expanded ' + res.expandedLoops + ' loop(s).');
        } catch (err) {
          statusMsg.textContent = 'Error: ' + err.message;
        }
      });
      var cancelBtn = h('button', 'dock-btn', t.cancel || 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', function () { overlay.remove(); });
      row.append(cancelBtn, applyBtn);
      card.appendChild(row);
      overlay.appendChild(card);
      overlay.addEventListener('click', function (ev) { if (ev.target === overlay) overlay.remove(); });
      el.appendChild(overlay);
    }

    var gFormMerge = group(t.formMerge || 'Form & Merge', 210);
    var fieldDropBtn = textBtn(IC.template, t.insertField || 'Form Field', t.insertField || 'Insert interactive OOXML form field', function () { fieldPop.toggle(fieldDropBtn); });
    var fieldPop = popover(function (pop) {
      var menu = h('div', 'dock-menu');
      [
        ['Text Field', 'text'],
        ['Checkbox', 'checkbox'],
        ['Dropdown Select', 'dropdown'],
        ['Date Picker', 'date'],
        ['Signature Block', 'signature'],
      ].forEach(function (pair) {
        var b = h('button', null, pair[0]);
        b.type = 'button';
        b.addEventListener('click', function () { insertSdtWidgetCmd(pair[1]); fieldPop.close(); });
        menu.appendChild(b);
      });
      pop.appendChild(menu);
    });
    var mailMergeBtn = textBtn(IC.replace, t.mailMerge || 'Mail Merge', t.mailMerge || 'Run Mail-Merge ({{var}}, {{#each}})', openMailMergeModal);
    gFormMerge.grow.append(fieldDropBtn, mailMergeBtn);
    panels.insert.append(gTable.root, gPages.root, gSym.root, gPic.root, gRef.root, gFormMerge.root);

    // --- LAYOUT -----------------------------------------------------------

    var gSetup = group(t.pageSetup, 250);
    var margBtn = textBtn(IC.margins, t.margins, t.margins, function () { margPop.toggle(margBtn); });
    var margPop = popover(function (pop) {
      var menu = h('div', 'dock-menu');
      [[t.normal, { top: 1440, right: 1440, bottom: 1440, left: 1440 }],
       [t.narrow, { top: 720, right: 720, bottom: 720, left: 720 }],
       [t.wide, { top: 1440, right: 2880, bottom: 1440, left: 2880 }]]
        .forEach(function (o) {
          var b = h('button', null, o[0]);
          b.addEventListener('click', function () {
            snap();
            DK.ops.setPage(state.doc, o[1]);
            rerender();
            setDirty(true);
            margPop.close();
          });
          menu.appendChild(b);
        });
      pop.appendChild(menu);
    });

    var orientBtn = textBtn(IC.orientation, t.orientation, t.orientation,
      function () { orientPop.toggle(orientBtn); });
    var orientPop = popover(function (pop) {
      var menu = h('div', 'dock-menu');
      [[t.portrait, 'portrait'], [t.landscape, 'landscape']].forEach(function (o) {
        var b = h('button', null, o[0]);
        b.addEventListener('click', function () {
          snap();
          DK.ops.setPage(state.doc, { orientation: o[1] });
          rerender();
          setDirty(true);
          orientPop.close();
        });
        menu.appendChild(b);
      });
      pop.appendChild(menu);
    });

    var sizeBtn = textBtn(IC.size, t.size, t.size, function () { sizePop.toggle(sizeBtn); });
    var sizePop = popover(function (pop) {
      var menu = h('div', 'dock-menu');
      [[t.letter, 12240, 15840], [t.a4, 11906, 16838]].forEach(function (o) {
        var b = h('button', null, o[0]);
        b.addEventListener('click', function () {
          snap();
          var landscape = state.doc.page.orient === 'landscape';
          DK.ops.setPage(state.doc, landscape
            ? { w: o[2], h: o[1], orient: 'landscape', orientation: 'landscape' }
            : { w: o[1], h: o[2], orient: 'portrait', orientation: 'portrait' });
          rerender();
          setDirty(true);
          sizePop.close();
        });
        menu.appendChild(b);
      });
      pop.appendChild(menu);
    });

    gSetup.grow.append(margBtn, orientBtn, sizeBtn);

    var gLayoutPara = group(t.paragraph, 160);
    gLayoutPara.grow.append(
      iconBtn(IC.indentInc, t.increaseIndent, function () { indentCmd(720); }),
      iconBtn(IC.indentDec, t.decreaseIndent, function () { indentCmd(-720); })
    );
    var gWatermark = group(t.watermark || 'Watermark', 120);
    gWatermark.grow.appendChild(textBtn(IC.symbol, t.watermark || 'Watermark', t.watermark || 'Watermark', function () {
      openWatermarkModal();
    }));
    function setColumnsCmd(num) {
      if (!state.doc || state.mode === 'viewing') return;
      snap();
      state.doc.page = state.doc.page || {};
      state.doc.page.cols = num;
      var raw = state.doc.sectPr || '<w:sectPr/>';
      if (/<w:cols\b[^>]*\/>/i.test(raw)) {
        raw = raw.replace(/<w:cols\b[^>]*\/>/i, num > 1 ? '<w:cols w:num="' + num + '" w:space="720"/>' : '<w:cols w:space="720"/>');
      } else if (/<\/w:sectPr>/.test(raw)) {
        raw = raw.replace(/<\/w:sectPr>/, (num > 1 ? '<w:cols w:num="' + num + '" w:space="720"/>' : '<w:cols w:space="720"/>') + '</w:sectPr>');
      }
      state.doc.sectPr = raw;
      rerender();
      setDirty(true);
    }
    var gCols = group(t.columns || 'Columns', 110);
    var colsBtn = textBtn(IC.table, t.columns || 'Columns', t.columns || 'Multi-column layout', function () { colsPop.toggle(colsBtn); });
    var colsPop = popover(function (pop) {
      var menu = h('div', 'dock-menu');
      [[t.col1 || '1 Column', 1], [t.col2 || '2 Columns', 2], [t.col3 || '3 Columns', 3]].forEach(function (pair) {
        var b = h('button', null, pair[0]);
        b.type = 'button';
        b.addEventListener('click', function () { setColumnsCmd(pair[1]); colsPop.close(); });
        menu.appendChild(b);
      });
      pop.appendChild(menu);
    });
    gCols.grow.appendChild(colsBtn);
    panels.layout.append(gSetup.root, gCols.root, gLayoutPara.root, gWatermark.root);

    // --- REVIEW -----------------------------------------------------------

    var gChanges = group(t.changes, 320);
    function setTrack(on) {
      state.track = !!on;
      state.mode = state.track ? 'suggesting' : (state.mode === 'viewing' ? 'viewing' : 'editing');
      trackBtn.setAttribute('aria-pressed', state.track ? 'true' : 'false');
      badge.textContent = state.track ? t.trackOn : '';
      badge.classList.toggle('on', state.track);
      editingBtn.textContent = state.mode === 'viewing'
        ? (t.viewingMode || 'Viewing')
        : (state.track ? t.reviewingMode : t.editingMode);
      editingBtn.setAttribute('data-mode', state.mode);
      el.setAttribute('data-dock-mode', state.mode);
      if (docApiSession) {
        try { docApiSession.setMode(state.mode); } catch (e) { /* ignore */ }
      }
    }
    function setMode(mode) {
      var m = (mode === 'reviewing') ? 'suggesting' : mode;
      if (['editing', 'suggesting', 'viewing'].indexOf(m) === -1) m = 'editing';
      state.mode = m;
      state.track = m === 'suggesting';
      trackBtn.setAttribute('aria-pressed', state.track ? 'true' : 'false');
      badge.textContent = state.track ? t.trackOn : (m === 'viewing' ? (t.viewingMode || 'Viewing') : '');
      badge.classList.toggle('on', state.track || m === 'viewing');
      editingBtn.textContent = m === 'viewing'
        ? (t.viewingMode || 'Viewing')
        : (m === 'suggesting' ? t.reviewingMode : t.editingMode);
      editingBtn.setAttribute('data-mode', m);
      el.setAttribute('data-dock-mode', m);
      if (docApiSession) {
        try { docApiSession.setMode(m); } catch (e) { /* ignore */ }
      }
      if (state.doc) rerender();
      dispatch(el, 'dock:mode', { mode: m });
      return m;
    }
    function setTheme(theme, opts) {
      var th = theme || 'modern';
      el.setAttribute('data-dock-theme', th);
      if (opts && opts.accent) el.style.setProperty('--dk-blue', opts.accent);
      if (themeBtn) themeBtn.textContent = th === 'dark' ? (cfg.locale === 'id' ? 'Terang' : 'Light') : (cfg.locale === 'id' ? 'Gelap' : 'Dark');
      dispatch(el, 'dock:theme', { theme: th });
      return th;
    }
    function updateRuler() {
      if (!rulerBar || rulerBar.style.display === 'none' || !state.doc) return;
      var sz = pageSizePx();
      var z = state.zoom || 1;
      var w = Math.round(sz.w * z);
      var ml = Math.round((sz.left != null ? sz.left : 96) * z);
      var mr = Math.round((sz.right != null ? sz.right : 96) * z);
      // Match canvas vertical scrollbar width so ruler stays pixel-aligned with the centered page
      var sbw = (canvas && canvas.offsetWidth && canvas.clientWidth) ? Math.max(0, canvas.offsetWidth - canvas.clientWidth) : 0;
      rulerBar.style.paddingRight = sbw + 'px';
      rulerTrack.style.width = w + 'px';
      rulerActive.style.left = ml + 'px';
      rulerActive.style.right = mr + 'px';
      Array.prototype.forEach.call(rulerTrack.querySelectorAll('.dock-ruler-tick'), function (n) { n.remove(); });
      var cmPx = (96 / 2.54) * z;
      if (cmPx < 10) return;
      function addMark(xPx, kind, label, inMargin) {
        if (xPx < 4 || xPx > w - 4) return;
        var cls = 'dock-ruler-tick ' + kind + (inMargin ? ' in-margin' : '');
        var tk = h('span', cls, label || '');
        tk.style.left = Math.round(xPx) + 'px';
        rulerTrack.appendChild(tk);
      }
      // Left margin zone: count outward left from left-margin origin (0)
      var leftMax = Math.floor(ml / cmPx);
      for (var lc = 1; lc <= leftMax; lc++) {
        addMark(ml - lc * cmPx, 'major', String(lc), true);
      }
      for (var lq = 1; lq * 0.25 * cmPx < ml - 4; lq++) {
        if (lq % 4 === 0) continue;
        addMark(ml - lq * 0.25 * cmPx, lq % 2 === 0 ? 'half' : 'quarter', '', true);
      }
      // Active writing area + right margin: count rightward from left-margin origin (0)
      var rightSpanPx = w - ml;
      var rightMax = Math.floor(rightSpanPx / cmPx);
      var activeEnd = w - mr;
      for (var rc = 1; rc <= rightMax; rc++) {
        var rx = ml + rc * cmPx;
        if (Math.abs(rx - activeEnd) < 7) continue; // keep right handle clean
        addMark(rx, 'major', String(rc), rx > activeEnd);
      }
      for (var rq = 1; rq * 0.25 * cmPx < rightSpanPx - 4; rq++) {
        if (rq % 4 === 0) continue;
        var qx = ml + rq * 0.25 * cmPx;
        if (Math.abs(qx - activeEnd) < 5) continue;
        addMark(qx, rq % 2 === 0 ? 'half' : 'quarter', '', qx > activeEnd);
      }
    }
    var trackBtn = textBtn(IC.track, t.trackChanges, t.trackChanges, function () {
      setTrack(!state.track);
    });
    trackBtn.setAttribute('aria-pressed', state.track ? 'true' : 'false');
    var acceptBtn = textBtn(IC.accept, t.acceptAll, t.acceptAll, function () {
      snap();
      DK.ops.acceptChanges(state.doc);
      rerender();
      setDirty(true);
    });
    var rejectBtn = textBtn(IC.reject, t.rejectAll, t.rejectAll, function () {
      snap();
      DK.ops.rejectChanges(state.doc);
      rerender();
      setDirty(true);
    });
    var compareBtn = textBtn(IC.replace, t.compare || 'Compare DOCX', t.compare || 'Compare with another DOCX (redline)', function () { openCompareModal(); });
    gChanges.grow.append(trackBtn, acceptBtn, rejectBtn, compareBtn);

    var gCount = group(t.wordCount, 120);
    gCount.grow.appendChild(textBtn(IC.count, t.wordCount, t.wordCount, showWordCount));
    var sealBadge = h('button', 'dock-seal-badge', '');
    sealBadge.type = 'button';
    sealBadge.addEventListener('click', function () { openVerifySealModal(); });
    if (statusbar) statusbar.insertBefore(sealBadge, statusbar.firstChild);

    function updateSealBadge() {
      if (!state.doc || !state.doc.auditSeal || !state.doc.auditSeal.digest) {
        sealBadge.className = 'dock-seal-badge';
        sealBadge.textContent = '';
        return;
      }
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      var v = docApiSession ? docApiSession.seal.verify() : { valid: true };
      sealBadge.className = 'dock-seal-badge ' + (v.valid ? 'sealed' : 'tampered');
      sealBadge.textContent = v.valid ? ('🔒 Sealed (' + (state.doc.auditSeal.signer || 'Verified') + ')') : '⚠ Seal Tampered!';
      sealBadge.title = v.summary || v.reason || '';
    }

    function openSignSealModal() {
      if (!state.doc) return;
      flush();
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      var overlay = h('div', 'dock-modal on');
      var card = h('div', 'card');
      card.style.maxWidth = '420px';
      card.appendChild(h('h3', null, t.signSeal || 'Sign & Seal'));
      var p = h('p', null, 'Apply a tamper-evident cryptographic audit seal (SHA-256 / Ed25519) embedded in dock/audit-seal.json. Any edit after sealing is immediately flagged.');
      p.style.cssText = 'font-size:12.5px;color:var(--dk-muted);margin:0 0 10px';
      var inpSigner = document.createElement('input');
      inpSigner.type = 'text';
      inpSigner.value = cfg.author || 'General Counsel';
      inpSigner.placeholder = 'Signer Name';
      inpSigner.style.cssText = 'width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--dk-line);border-radius:6px;margin-bottom:8px';
      var inpNote = document.createElement('input');
      inpNote.type = 'text';
      inpNote.value = 'Final Approved Copy';
      inpNote.placeholder = 'Audit Note';
      inpNote.style.cssText = 'width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--dk-line);border-radius:6px;margin-bottom:12px';
      var row = h('div', 'row');
      var cancelBtn = h('button', 'dock-btn', t.cancel || 'Cancel');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', function () { overlay.remove(); });
      var okBtn = h('button', 'dock-btn primary', t.signSeal || 'Sign & Seal');
      okBtn.type = 'button';
      okBtn.addEventListener('click', function () {
        var res = docApiSession.seal.sign({ signer: inpSigner.value.trim() || 'DockAnything', note: inpNote.value.trim() });
        setDirty(true);
        updateSealBadge();
        overlay.remove();
        showModal(t.signSeal || 'Sign & Seal', 'Algorithm: ' + res.seal.algorithm + '\nSigner: ' + res.seal.signer + '\nSHA-256 Digest: ' + res.seal.digest.slice(0, 32) + '…\nStatus: INTACT & SEALED');
      });
      row.append(cancelBtn, okBtn);
      card.append(p, inpSigner, inpNote, row);
      overlay.appendChild(card);
      overlay.addEventListener('click', function (ev) { if (ev.target === overlay) overlay.remove(); });
      el.appendChild(overlay);
    }

    function openVerifySealModal() {
      if (!state.doc) return;
      flush();
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      var v = docApiSession ? docApiSession.seal.verify() : { sealed: false, reason: 'No seal' };
      updateSealBadge();
      if (!v.sealed) {
        showModal(t.verifySeal || 'Verify Seal', 'This document does not have a cryptographic audit seal yet. Click "Sign & Seal" in the Review tab to seal it.');
        return;
      }
      var msg = (v.valid ? '✓ VALID — DOCUMENT INTACT' : '✗ TAMPER DETECTED — MODIFIED AFTER SEALING')
        + '\n\nAlgorithm: ' + v.algorithm
        + '\nSigner: ' + v.signer
        + '\nSigned At: ' + v.sealedAt
        + '\nExpected Digest: ' + String(v.expectedDigest || '').slice(0, 32) + '…'
        + '\nActual Digest:   ' + String(v.actualDigest || '').slice(0, 32) + '…';
      showModal(t.verifySeal || 'Verify Seal', msg);
    }

    var gAuditSeal = group(t.auditSeal || 'Audit & Seal', 210);
    gAuditSeal.grow.append(
      textBtn(IC.accept, t.signSeal || 'Sign & Seal', t.signSeal || 'Apply cryptographic audit seal', openSignSealModal),
      textBtn(IC.count, t.verifySeal || 'Verify Seal', t.verifySeal || 'Verify cryptographic seal integrity', openVerifySealModal)
    );
    panels.review.append(gChanges.root, gAuditSeal.root, gCount.root);
    setTrack(state.track); // mode button + badge follow data-track on load

    // --- HELP -------------------------------------------------------------

    var gHelp = group(t.help, 200);
    gHelp.grow.append(
      textBtn('?', t.about, t.about, function () { showModal(t.about, t.helpBody); }),
      textBtn('⌨', t.shortcuts, t.shortcuts, function () { showModal(t.shortcuts, t.shortcutsBody); })
    );
    panels.help.append(gHelp.root);

    // --- FILE -------------------------------------------------------------

    var gFile = group(t.file, 200);
    var templateBtn = textBtn(IC.template, t.newFromTemplate, t.newFromTemplate,
      function () { templatePop.toggle(templateBtn); });
    // The template list is cached after the first successful load; a
    // failed load is never cached, so the next open retries the server.
    var templateCache = null;
    var templatePop = popover(function (pop) {
      var list = h('div', 'dock-menu');
      pop.appendChild(list);
      function renderTemplateList(templates) {
        list.innerHTML = '';
        (templates || []).forEach(function (tpl) {
          var b = h('button', 'dock-template-item', tpl.label || tpl.id);
          b.type = 'button';
          b.addEventListener('click', function () {
            templatePop.close();
            newDocument({ template: tpl.id });
          });
          list.appendChild(b);
        });
        if (!list.childNodes.length) list.textContent = t.templatesFailed;
      }
      if (templateCache) { renderTemplateList(templateCache); return; }
      var loading = h('div', null, t.loading);
      loading.style.cssText = 'padding:7px 9px;font-size:12.5px;color:var(--dk-muted)';
      list.appendChild(loading);
      fetch(cfg.templatesUrl || '/api/v1/templates', { credentials: 'same-origin' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        })
        .then(function (data) {
          templateCache = data.templates || [];
          renderTemplateList(templateCache);
        })
        .catch(function () {
          list.innerHTML = '';
          list.textContent = t.templatesFailed;
        });
    });
    gFile.grow.append(
      textBtn(IC.newDoc, t.new, t.new, function () { newDocument(); }),
      templateBtn,
      draftsBtn,
      textBtn(IC.open, t.open, t.open, function () { fileInput.click(); }),
      textBtn(IC.save, t.save, t.save, doSave),
      textBtn(IC.download, t.download, t.download, doDownload),
      textBtn(IC.print, t.exportPdf || 'Export PDF', t.exportPdf || 'Export PDF (Offline Pure-JS)', doExportPdf),
      textBtn(IC.download, t.exportHtml || 'Export HTML', t.exportHtml || 'Export HTML', function () {
        if (!state.doc) return;
        flush();
        if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
        var html = docApiSession ? docApiSession.export.toHtml() : '';
        var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (cfg.fileName || 'document.docx').replace(/\.docx$/i, '') + '.html';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      }),
      textBtn(IC.download, t.exportMd || 'Export Markdown', t.exportMd || 'Export Markdown', function () {
        if (!state.doc) return;
        flush();
        if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
        var md = docApiSession ? docApiSession.export.toMarkdown() : '';
        var blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (cfg.fileName || 'document.docx').replace(/\.docx$/i, '') + '.md';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      }),
      textBtn(IC.print, t.print || 'Print', t.print || 'Print / Preview', function () { window.print(); })
    );
    panels.file.append(gFile.root);

    // File actions (New, Template, Drafts) live cleanly in the File tab like Microsoft Word.

    var fileInput = document.createElement('input');
    fileInput.type = 'file';
    // .docx opens in the browser, like before; every other supported type
    // goes through POST /api/v1/import (same pipeline as `dock import`),
    // because PDF/ODT/RTF/DOC need the server-side converter. Keep this
    // list in sync with lib/import.js SUPPORTED_FORMATS (this file cannot
    // import that module — it runs in the browser).
    fileInput.accept = '.docx,.pdf,.odt,.rtf,.doc,.txt,.md,.markdown,.csv,.html,.htm,.tex,.latex';
    fileInput.hidden = true;
    el.appendChild(fileInput);
    function openImportedDoc(doc, name, detail) {
      state.doc = doc;
      state.history.length = 0;
      state.future.length = 0;
      docname.textContent = name.replace(/\.(docx|pdf|odt|rtf|doc|txt|md|csv|html?)$/i, '');
      setDirty(false);
      rerender();
      dispatch(el, 'dock:open', detail);
    }
    fileInput.addEventListener('change', function () {
      var f = fileInput.files && fileInput.files[0];
      if (!f) return;
      fileInput.value = '';
      if (/\.docx$/i.test(f.name)) {
        f.arrayBuffer().then(function (buf) {
          return DK.docx.parseDocx(new Uint8Array(buf));
        }).then(function (doc) {
          openImportedDoc(doc, f.name, { name: f.name });
        }).catch(function (err) {
          dispatch(el, 'dock:error', { phase: 'open', error: err });
        });
        return;
      }
      setStatusHint(t.importing);
      f.arrayBuffer().then(function (buf) {
        return fetch(cfg.importUrl + '?filename=' + encodeURIComponent(f.name), {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          credentials: 'same-origin',
          body: buf,
        });
      }).then(function (res) {
        var report = {
          format: res.headers.get('x-dock-import-format'),
          via: res.headers.get('x-dock-import-via'),
          verify: res.headers.get('x-dock-verify'),
        };
        if (!res.ok) {
          return res.json().catch(function () { return {}; }).then(function (j) {
            throw new Error(j.error || ('HTTP ' + res.status));
          });
        }
        return res.arrayBuffer().then(function (buf) { return { buf: buf, report: report }; });
      }).then(function (r) {
        return DK.docx.parseDocx(new Uint8Array(r.buf)).then(function (doc) {
          return { doc: doc, report: r.report };
        });
      }).then(function (r) {
        // Hint after openImportedDoc: it rerenders, and rerender rewrites
        // the word count into the same status slot — a hint set before it
        // would be invisible.
        openImportedDoc(r.doc, f.name, {
          name: f.name,
          imported: true,
          format: r.report.format,
          via: r.report.via,
          verify: r.report.verify,
        });
        setStatusHint(t.imported);
      }).catch(function (err) {
        setStatusHint(t.importFailed);
        dispatch(el, 'dock:error', { phase: 'import', error: err });
      });
    });

    // --- quick access -----------------------------------------------------

    var saveBtn = iconBtn(IC.save, t.save, doSave);
    var undoBtn = iconBtn(IC.undo, t.undo, undo);
    var redoBtn = iconBtn(IC.redo, t.redo, redo);
    titlebar.insertBefore(saveBtn, qatSep);
    titlebar.insertBefore(undoBtn, qatSep);
    titlebar.insertBefore(redoBtn, qatSep);

    function updateUndoButtons() {
      undoBtn.disabled = state.history.length === 0;
      redoBtn.disabled = state.future.length === 0;
    }
    updateUndoButtons();

    function refreshToolbarState() {
      var block = selectedBlock();
      if (!block) return;
      var pEl = currentParagraphEl();
      var offs = pEl ? selectionOffsets(pEl) : null;
      var probe = { bold: false, italic: false, underline: false, strike: false };
      if (offs && offs.end > offs.start) {
        var acc = 0;
        block.runs.forEach(function (r) {
          var len = (r.text || '').length;
          if (acc < offs.end && acc + len > offs.start) {
            if (r.bold) probe.bold = true;
            if (r.italic) probe.italic = true;
            if (r.underline) probe.underline = true;
            if (r.strike) probe.strike = true;
          }
          acc += len;
        });
      }
      bBold.setAttribute('aria-pressed', probe.bold ? 'true' : 'false');
      bItalic.setAttribute('aria-pressed', probe.italic ? 'true' : 'false');
      bUnder.setAttribute('aria-pressed', probe.underline ? 'true' : 'false');
      bStrike.setAttribute('aria-pressed', probe.strike ? 'true' : 'false');
      alignL.setAttribute('aria-pressed', (!block.jc || block.jc === 'left') ? 'true' : 'false');
      alignC.setAttribute('aria-pressed', block.jc === 'center' ? 'true' : 'false');
      alignR.setAttribute('aria-pressed', block.jc === 'right' ? 'true' : 'false');
      alignJ.setAttribute('aria-pressed', block.jc === 'both' ? 'true' : 'false');
      var lv = block.numId
        ? DK.docx.levelFor(state.doc.numbering, block.numId, parseInt(block.ilvl || '0', 10))
        : null;
      bulletBtn.setAttribute('aria-pressed', lv && lv.numFmt === 'bullet' ? 'true' : 'false');
      numberBtn.setAttribute('aria-pressed', lv && lv.numFmt !== 'bullet' ? 'true' : 'false');
    }

    document.addEventListener('selectionchange', function () {
      if (!el.isConnected) return;
      var sel = window.getSelection();
      if (sel && sel.anchorNode && el.contains(sel.anchorNode)) refreshToolbarState();
    });

    // --- insertions -------------------------------------------------------

    function insertTableCmd(rows, cols) {
      flush();
      snap();
      var block = selectedBlock();
      var afterId = block ? block.id
        : (state.doc.blocks[state.doc.blocks.length - 1] || {}).id;
      DK.ops.insertTable(state.doc, afterId, rows, cols);
      rerender();
      setDirty(true);
      dispatch(el, 'dock:change', { reason: 'insert-table' });
    }

    function insertPageBreakCmd() {
      flush();
      snap();
      var block = selectedBlock();
      DK.ops.insertPageBreak(state.doc, block ? block.id : null);
      rerender();
      setDirty(true);
    }

    function footnoteCmd() {
      var block = selectedBlock();
      if (!block) {
        var all = DK.ops.allParagraphs(state.doc);
        block = all.length ? all[all.length - 1].block : null;
      }
      if (!block) return;
      showPrompt(t.footnote, t.footnoteText, '', function (text) {
        if (!text || !text.trim()) return;
        flush();
        snap();
        DK.ops.addFootnote(state.doc, block.id, text.trim());
        rerender();
        setDirty(true);
        dispatch(el, 'dock:change', { reason: 'footnote' });
      });
    }

    function linkCmd() {
      showPrompt(t.insertLink, t.linkUrl, 'https://', function (url) {
        url = (url || '').trim();
        if (!url) return;
        flush();
        var pEl = currentParagraphEl();
        var block = pEl ? DK.ops.findBlockDeep(state.doc, pEl.dataset.blockId) : null;
        var visible = block ? DK.ops.paragraphText(block).replace(/\n/g, '').trim() : '';
        if (!visible) {
          // Empty paragraph: the rendered <br> left a placeholder newline
          // run; replace it with the linked URL instead of linking the
          // newline. Marker runs (footnote/comment/image/field) are kept:
          // the paragraph may hold references although it has no text.
          if (block) {
            snap();
            var kept = (block.runs || []).filter(function (r) {
              return !!(r.image ||
                (r.footnoteId !== null && r.footnoteId !== undefined) ||
                (r.commentId !== null && r.commentId !== undefined) ||
                r.fldChar ||
                (r.instrText !== null && r.instrText !== undefined));
            });
            block.runs = [{ text: url, link: url }].concat(kept);
            rerender();
            restoreSelection(block.id, url.length, url.length);
            setDirty(true);
            dispatch(el, 'dock:change', { reason: 'link' });
          }
          return;
        }
        // Selection (or the whole paragraph when the selection cannot be
        // measured) gets the link; with no text to link, insert the URL
        // itself as a linked run at the caret.
        if (applyRunAttr({ link: url })) return;
        insertText(url, { link: url });
        dispatch(el, 'dock:change', { reason: 'link' });
      });
    }

    function tocCmd() {
      flush();
      var heads = DK.ops.headings(state.doc);
      if (!heads.length) { showModal(t.tableOfContents, t.noHeadings); return; }
      snap();
      DK.ops.updateToc(state.doc); // inserts when missing, rebuilds when present
      rerender();
      setDirty(true);
      dispatch(el, 'dock:change', { reason: 'toc' });
    }

    // Insert a picture file at the caret's paragraph (or at the end when
    // nothing is selected). The same ops.insertImage the CLI and MCP use,
    // so the result is identical on every surface.
    function insertImageFile(file) {
      if (!state.doc || !file) return;
      file.arrayBuffer().then(function (buf) {
        flush();
        snap();
        var block = selectedBlock();
        var afterId = block ? block.id
          : (state.doc.blocks[state.doc.blocks.length - 1] || {}).id;
        DK.ops.insertImage(state.doc, afterId, {
          bytes: new Uint8Array(buf), name: file.name || 'image.png',
        });
        rerender();
        setDirty(true);
        dispatch(el, 'dock:change', { reason: 'insert-image' });
      }).catch(function (err) {
        dispatch(el, 'dock:error', { phase: 'insert-image', error: err });
      });
    }

    function insertDateCmd() {
      insertText(new Date().toLocaleDateString(cfg.locale === 'id' ? 'id-ID' : 'en-US', {
        day: 'numeric', month: 'long', year: 'numeric',
      }));
    }

    function insertText(text, attrs) {
      var pEl = currentParagraphEl();
      if (!pEl) return;
      flush();
      var block = DK.ops.findBlockDeep(state.doc, pEl.dataset.blockId);
      if (!block || block.type !== 'paragraph') return;
      var offs = selectionOffsets(pEl) || { start: DK.ops.paragraphText(block).length, end: 0 };
      var caret = offs.end > offs.start ? offs.end : offs.start;
      snap();
      var before = [], after = [], acc = 0;
      block.runs.forEach(function (r) {
        var len = (r.text || '').length;
        if (acc + len <= caret) before.push(r);
        else if (acc >= caret) after.push(r);
        else {
          var cut = caret - acc;
          before.push(Object.assign({}, r, { text: r.text.slice(0, cut) }));
          after.push(Object.assign({}, r, { text: r.text.slice(cut) }));
        }
        acc += len;
      });
      var proto = before[before.length - 1] || {};
      var run = { text: text };
      ['bold', 'italic', 'underline', 'strike', 'color', 'size', 'font', 'highlight']
        .forEach(function (k) { if (proto[k]) run[k] = proto[k]; });
      if (attrs) Object.assign(run, attrs);
      if (state.track) { run.insAuthor = cfg.userName; run.insDate = new Date().toISOString(); }
      block.runs = before.concat([run], after);
      rerender();
      setDirty(true);
      restoreSelection(block.id, caret + text.length, caret + text.length);
    }

    // --- clipboard --------------------------------------------------------

    var clipboardBuffer = null;

    function doCopy() {
      var pEl = currentParagraphEl();
      var sel = window.getSelection();
      var text = sel ? sel.toString() : '';
      if (!text && pEl) text = pEl.textContent;
      clipboardBuffer = text;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(function () {});
      }
      setStatusHint(cfg.locale === 'id' ? 'Disalin' : 'Copied');
    }

    function doCut() {
      var pEl = currentParagraphEl();
      if (!pEl) return;
      doCopy();
      var block = DK.ops.findBlockDeep(state.doc, pEl.dataset.blockId);
      var offs = selectionOffsets(pEl);
      if (!block || !offs || offs.end <= offs.start) return;
      snap();
      // Remove only the selected text, keeping every other run — including
      // image runs, which the old "collapse to one run" cut dropped.
      var acc = 0, out = [];
      block.runs.forEach(function (r) {
        if (r.image) { out.push(r); return; }
        var len = (r.text || '').length;
        var s = Math.max(0, offs.start - acc), e = Math.min(len, offs.end - acc);
        var kept = (r.text || '').slice(0, s) + (r.text || '').slice(e);
        if (kept) out.push(Object.assign({}, r, { text: kept }));
        acc += len;
      });
      block.runs = out;
      rerender();
      setDirty(true);
      restoreSelection(block.id, offs.start, offs.start);
    }

    function doPaste() {
      var pEl = currentParagraphEl();
      if (!pEl) return;
      if (navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then(function (text) {
          if (text) insertText(text);
        }).catch(function () {
          if (clipboardBuffer) insertText(clipboardBuffer);
        });
      } else if (clipboardBuffer) {
        insertText(clipboardBuffer);
      }
    }

    var painterFmt = null;
    function copyFormat() {
      var block = selectedBlock();
      if (!block || !block.runs.length) return;
      var pEl = currentParagraphEl();
      var offs = selectionOffsets(pEl);
      var acc = 0, pick = block.runs[0];
      block.runs.forEach(function (r) {
        var len = (r.text || '').length;
        if (offs && acc <= offs.start && offs.start < acc + len) pick = r;
        acc += len;
      });
      painterFmt = {};
      ['bold', 'italic', 'underline', 'strike', 'color', 'size', 'font', 'highlight']
        .forEach(function (k) { if (pick[k]) painterFmt[k] = pick[k]; });
      setStatusHint(t.selectTarget);
    }

    canvas.addEventListener('mouseup', function () {
      if (!painterFmt) return;
      applyRunAttr(painterFmt);
      painterFmt = null;
    });

    var hintTimer = null;
    function setStatusHint(msg) {
      clearTimeout(hintTimer);
      var prev = stWords.textContent;
      stWords.textContent = msg;
      hintTimer = setTimeout(function () { stWords.textContent = prev; }, 2600);
    }

    // --- find & replace ---------------------------------------------------
    // Real nodes (not innerHTML) so the dialog is drivable in tests and by
    // assistive tech. Find state: matches from DK.ops.findInDoc, the current
    // index, and anchorPos — the global offset of the last shown match, so
    // next/prev survive a re-scan after an edit.

    var dialog = h('div', 'dock-dialog');
    var findTitle = h('h4', null, t.find + ' / ' + t.replace);
    var findLbl = h('label', null, t.findWhat);
    var findIn = h('input', 'find-in');
    findIn.type = 'text';
    var replLbl = h('label', null, t.replaceWith);
    var replIn = h('input', 'repl-in');
    replIn.type = 'text';
    var findCount = h('div', 'dock-find-count', '');
    var findRow = h('div', 'row');
    function dlgBtn(cls, label, act) {
      var b = h('button', cls, label);
      b.type = 'button';
      b.setAttribute('data-act', act);
      return b;
    }
    findRow.append(
      dlgBtn('dock-btn primary', t.findNext, 'next'),
      dlgBtn('dock-btn', t.findPrev, 'prev'),
      dlgBtn('dock-btn', t.replaceOne, 'one'),
      dlgBtn('dock-btn', t.replaceAll, 'all'),
      dlgBtn('dock-btn', t.close, 'close')
    );
    dialog.append(findTitle, findLbl, findIn, replLbl, replIn, findCount, findRow);
    canvas.appendChild(dialog);

    var findState = { matches: [], current: -1, anchorPos: -1 };

    // The dialog lives on the editor shell, not inside the scrolling canvas:
    // fit-to-width centres the canvas (scrollLeft > 0), which would push a
    // canvas child off-screen. Its top tracks the canvas (below the ribbon)
    // and is refreshed whenever a tab switch changes the ribbon height.
    el.appendChild(dialog);
    function positionDialog() {
      dialog.style.top = ((canvas.offsetTop || 0) + 12) + 'px';
    }

    function openDialog(select) {
      positionDialog();
      dialog.classList.add('on');
      findIn.focus();
      if (select) findIn.select();
    }
    function openFind() { openDialog(true); }
    function openFindReplace() { openDialog(false); }

    function closeFind() {
      dialog.classList.remove('on');
      clearFindMarks();
      findState.matches = [];
      findState.current = -1;
      findState.anchorPos = -1;
      findCount.textContent = '';
    }

    function refreshMatches() {
      var q = findIn.value;
      findState.matches = q ? DK.ops.findInDoc(state.doc, q) : [];
    }

    // Unwrap every highlight span, moving its text back into place. The
    // paragraph text is unchanged; flush() merges the runs back.
    function clearFindMarks() {
      pages.querySelectorAll('.dock-findmark').forEach(function (m) {
        var parent = m.parentNode;
        if (!parent) return;
        while (m.childNodes.length) parent.insertBefore(m.childNodes[0], m);
        parent.removeChild(m);
      });
    }

    function wrapTextNodeSegments(tn, segs) {
      var text = tn.nodeValue || '';
      var parent = tn.parentNode;
      if (!parent) return;
      var frag = [];
      var at = 0;
      segs.forEach(function (seg) {
        if (seg.s > at) frag.push(document.createTextNode(text.slice(at, seg.s)));
        var mark = document.createElement('span');
        mark.className = 'dock-findmark' + (seg.current ? ' dock-findmark-current' : '');
        mark.appendChild(document.createTextNode(text.slice(seg.s, seg.e)));
        frag.push(mark);
        at = seg.e;
      });
      if (at < text.length) frag.push(document.createTextNode(text.slice(at)));
      frag.forEach(function (n) { parent.insertBefore(n, tn); });
      parent.removeChild(tn);
    }

    // Text inside these spans is not searchable text, so it must not count
    // toward match offsets — otherwise the highlight lands on the wrong
    // characters (list labels, tracked deletions, footnote/comment markers).
    var FIND_SKIP_CLASSES = ['dock-findmark', 'dock-listmark', 'dock-del', 'dock-fnmark', 'dock-cmark'];
    function findSkipNode(el) {
      if (!el.classList) return false;
      for (var i = 0; i < FIND_SKIP_CLASSES.length; i++) {
        if (el.classList.contains(FIND_SKIP_CLASSES[i])) return true;
      }
      return false;
    }

    function wrapMatchesInParagraph(pEl, matches) {
      var nodes = [];
      (function collect(n) {
        for (var i = 0; i < n.childNodes.length; i++) {
          var c = n.childNodes[i];
          if (c.nodeType === 3) nodes.push(c);
          else if (c.nodeType === 1 && !findSkipNode(c)) collect(c);
        }
      })(pEl);
      var offset = 0;
      nodes.forEach(function (tn) {
        var len = (tn.nodeValue || '').length;
        var segs = [];
        matches.forEach(function (m) {
          var s = Math.max(m.start, offset) - offset;
          var e = Math.min(m.end, offset + len) - offset;
          if (s < e) segs.push({ s: s, e: e, current: m.current });
        });
        if (segs.length) wrapTextNodeSegments(tn, segs);
        offset += len;
      });
    }

    function markMatches() {
      clearFindMarks();
      if (!findState.matches.length) return;
      var byBlock = {};
      findState.matches.forEach(function (m, i) {
        (byBlock[m.blockId] = byBlock[m.blockId] || [])
          .push({ start: m.start, end: m.end, current: i === findState.current });
      });
      Object.keys(byBlock).forEach(function (blockId) {
        var node = pages.querySelector('.dock-p[data-block-id="' + blockId + '"]');
        if (node) wrapMatchesInParagraph(node, byBlock[blockId]);
      });
    }

    function goToMatch(dir) {
      var q = findIn.value;
      if (!q) { clearFindMarks(); findCount.textContent = ''; return false; }
      flush();
      refreshMatches();
      if (!findState.matches.length) {
        findState.current = -1;
        findState.anchorPos = -1;
        clearFindMarks();
        findCount.textContent = t.notFound;
        setStatusHint(t.notFound);
        return false;
      }
      var idx = -1;
      var i;
      if (dir > 0) {
        for (i = 0; i < findState.matches.length; i++) {
          if (findState.matches[i].pos > findState.anchorPos) { idx = i; break; }
        }
        if (idx === -1) idx = 0; // wrap to the first match
      } else {
        for (i = findState.matches.length - 1; i >= 0; i--) {
          if (findState.matches[i].pos < findState.anchorPos) { idx = i; break; }
        }
        if (idx === -1) idx = findState.matches.length - 1; // wrap to the last match
      }
      findState.current = idx;
      findState.anchorPos = findState.matches[idx].pos;
      markMatches();
      var m = findState.matches[idx];
      var node = pages.querySelector('.dock-p[data-block-id="' + m.blockId + '"]');
      if (node) {
        node.scrollIntoView({ block: 'center', behavior: 'smooth' });
        node.focus();
      }
      restoreSelection(m.blockId, m.start, m.end);
      findCount.textContent = (idx + 1) + ' / ' + findState.matches.length;
      return true;
    }

    function replaceCurrentMatch() {
      var q = findIn.value;
      if (!q) return false;
      flush();
      refreshMatches();
      if (!findState.matches.length) {
        findCount.textContent = t.notFound;
        setStatusHint(t.notFound);
        return false;
      }
      var idx = findState.current;
      if (idx < 0 || idx >= findState.matches.length) idx = 0;
      var m = findState.matches[idx];
      snap();
      DK.ops.replaceRange(state.doc, m.blockId, m.start, m.end, replIn.value, {
        trackInsert: state.track, trackDelete: state.track, author: cfg.userName,
      });
      rerender();
      setDirty(true);
      dispatch(el, 'dock:change', { reason: 'replace' });
      // Continue after the inserted text so a replacement that contains the
      // query is not immediately re-found.
      findState.anchorPos = m.pos + replIn.value.length;
      findState.current = -1;
      goToMatch(1);
      return true;
    }

    // Live highlight while typing the query.
    findIn.addEventListener('input', function () {
      var q = findIn.value;
      if (!q) {
        clearFindMarks();
        findState.matches = [];
        findState.current = -1;
        findState.anchorPos = -1;
        findCount.textContent = '';
        return;
      }
      flush();
      refreshMatches();
      findState.current = -1;
      findState.anchorPos = -1;
      markMatches();
      findCount.textContent = findState.matches.length
        ? findState.matches.length + ' ' + t.matches
        : t.notFound;
    });

    dialog.addEventListener('click', function (e) {
      var act = e.target && e.target.getAttribute ? e.target.getAttribute('data-act') : null;
      if (!act) return;
      if (act === 'close') { closeFind(); return; }
      var find = findIn.value;
      if (!find) return;
      if (act === 'next') { goToMatch(1); return; }
      if (act === 'prev') { goToMatch(-1); return; }
      if (act === 'one') { replaceCurrentMatch(); return; }
      flush();
      snap();
      var count = DK.ops.replaceInDoc(state.doc, find, replIn.value, {
        all: true,
        trackInsert: state.track, trackDelete: state.track, author: cfg.userName,
      });
      rerender();
      setDirty(true);
      findState.matches = [];
      findState.current = -1;
      findState.anchorPos = -1;
      findCount.textContent = t.replaced + ' ' + count;
      dispatch(el, 'dock:change', { reason: 'replace' });
    });

    function selectAllText() {
      flush();
      var all = DK.ops.allParagraphs(state.doc);
      if (!all.length) return;
      var firstEl = pages.querySelector('.dock-p[data-block-id="' + all[0].block.id + '"]');
      var lastEl = pages.querySelector('.dock-p[data-block-id="' +
        all[all.length - 1].block.id + '"]');
      if (!firstEl || !lastEl) return;
      var range = document.createRange();
      range.selectNodeContents(firstEl);
      var endRange = document.createRange();
      endRange.selectNodeContents(lastEl);
      range.setEnd(endRange.endContainer, endRange.endOffset);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }

    // --- zoom & status ----------------------------------------------------

    function setZoom(z) {
      state.zoomManual = true;
      state.zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
      applyZoom();
    }
    zoomRange.addEventListener('input', function () {
      setZoom(parseInt(zoomRange.value, 10) / 100);
    });

    // Re-fit when the canvas changes size (window resize, rotation, host
    // element resize) — but never override a manual zoom. ResizeObserver
    // watches the canvas itself; the window listener is the fallback for
    // environments without it. Both are torn down in destroy().
    var fitObserver = null;
    var onWindowResize = null;
    function refitIfAuto() { if (!state.zoomManual) fitToWidth(); updateRibbonFade(); }
    if (typeof ResizeObserver !== 'undefined') {
      fitObserver = new ResizeObserver(refitIfAuto);
      fitObserver.observe(canvas);
    } else if (typeof window !== 'undefined' && window.addEventListener) {
      onWindowResize = refitIfAuto;
      window.addEventListener('resize', onWindowResize);
    }
    zoomOut.addEventListener('click', function () { setZoom(state.zoom - 0.1); });
    zoomIn.addEventListener('click', function () { setZoom(state.zoom + 0.1); });

    canvas.addEventListener('scroll', function () {
      var pagesEls = pages.children;
      if (!pagesEls.length) return;
      var mid = canvas.scrollTop + canvas.clientHeight / 2;
      for (var i = 0; i < pagesEls.length; i++) {
        var p = pagesEls[i];
        if (mid < p.offsetTop + p.offsetHeight) { state.currentPage = i + 1; break; }
        state.currentPage = pagesEls.length;
      }
      updateStatus();
    });

    // Named so destroy() can remove it: an anonymous handler would leak one
    // listener (and its whole editor closure) per mount.
    function onResize() { fitZoom(); updateRibbonFade(); }
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('resize', onResize);
    }
    ribbon.addEventListener('scroll', updateRibbonFade);
    updateRibbonFade(); // fade the default panel if it already overflows

    // --- modal ------------------------------------------------------------

    var modal = h('div', 'dock-modal');
    var modalCard = h('div', 'card');
    var modalTitle = h('h3');
    var modalBody = h('p');
    var modalRow = h('div', 'row');
    var modalOk = h('button', 'dock-btn primary', t.ok);
    var promptInput = h('input', 'dock-prompt-input');
    promptInput.type = 'text';
    modalRow.appendChild(modalOk);
    modalCard.append(modalTitle, modalBody, modalRow);
    modal.appendChild(modalCard);
    el.appendChild(modal);
    modalOk.addEventListener('click', function () { modal.classList.remove('on'); });
    // Confirm dialogs resolve a promise (New with unsaved changes): a
    // backdrop click must resolve it too, or the promise never settles.
    var modalOnDismiss = null;
    modal.addEventListener('click', function (e) {
      if (e.target === modal) {
        modal.classList.remove('on');
        if (modalOnDismiss) { var d = modalOnDismiss; modalOnDismiss = null; d(); }
      }
    });

    function detachPromptInput() {
      if (promptInput.parentNode) promptInput.parentNode.removeChild(promptInput);
    }

    function showModal(title, body) {
      detachPromptInput();
      modalOnDismiss = null;
      modalTitle.textContent = title;
      modalBody.textContent = body;
      modalRow.innerHTML = '';
      modalRow.appendChild(modalOk);
      modal.classList.add('on');
    }

    // Prompt dialog (footnote text, link URL): the modal shell with a text
    // input. OK runs onOk(value); Cancel just closes. Empty input cancels
    // silently — callers decide what an empty value means.
    function showPrompt(title, label, initial, onOk) {
      detachPromptInput();
      modalOnDismiss = null;
      modalTitle.textContent = title;
      modalBody.textContent = label;
      modalRow.innerHTML = '';
      promptInput.value = initial || '';
      var okBtn = h('button', 'dock-btn primary', t.ok);
      var cancelBtn = h('button', 'dock-btn', t.cancel);
      okBtn.type = 'button';
      cancelBtn.type = 'button';
      okBtn.addEventListener('click', function () {
        modal.classList.remove('on');
        onOk(promptInput.value);
      });
      cancelBtn.addEventListener('click', function () { modal.classList.remove('on'); });
      modalRow.append(okBtn, cancelBtn);
      modalCard.insertBefore(promptInput, modalRow);
      modal.classList.add('on');
      promptInput.focus();
      promptInput.select();
    }

    // Confirm dialog with several actions (New with unsaved changes):
    // each button closes the modal, then runs its action. onDismiss runs
    // when the modal is closed without any button (backdrop click).
    function showConfirm(title, body, buttons, onDismiss) {
      detachPromptInput();
      modalOnDismiss = (typeof onDismiss === 'function') ? onDismiss : null;
      modalTitle.textContent = title;
      modalBody.textContent = body;
      modalRow.innerHTML = '';
      buttons.forEach(function (b) {
        var btn = h('button', 'dock-btn' + (b.primary ? ' primary' : ''), b.label);
        btn.type = 'button';
        btn.addEventListener('click', function () {
          modal.classList.remove('on');
          modalOnDismiss = null;
          b.onClick();
        });
        modalRow.appendChild(btn);
      });
      modal.classList.add('on');
    }

    function showWordCount() {
      var wc = DK.ops.wordCount(state.doc);
      showModal(t.wordsCounted, t.pagesCounted + ': ' + state.pageCount + '\n' +
        t.wordsCounted + ': ' + wc.words + '\n' +
        t.characters + ': ' + wc.chars);
    }

    // --- tabs -------------------------------------------------------------

    Object.keys(tabButtons).forEach(function (key) {
      tabButtons[key].addEventListener('click', function () {
        Object.keys(tabButtons).forEach(function (k) {
          tabButtons[k].setAttribute('aria-selected', k === key ? 'true' : 'false');
        });
        Object.keys(panels).forEach(function (k) {
          panels[k].classList.toggle('on', k === key);
        });
        updateRibbonFade();
        if (dialog.classList.contains('on')) positionDialog();
      });
    });

    // --- save / download --------------------------------------------------

    // Returns a promise resolving to true when the document was actually
    // saved (downloaded when there is no save URL), false on failure, so
    // callers such as the New-file dirty check can keep the old document
    // instead of discarding it after a failed save.
    function doSave() {
      if (!state.doc) return Promise.resolve(false);
      if (!cfg.saveUrl) return doDownload();
      el.setAttribute('data-dock-save', 'saving');
      savehint.textContent = t.saving;
      flush();
      return DK.docx.serializeDocx(state.doc).then(function (bytes) {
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
        setDirty(false);
        el.setAttribute('data-dock-save', 'saved');
        savehint.textContent = t.saved;
        dispatch(el, 'dock:save', { response: json });
        return true;
      }).catch(function (err) {
        el.setAttribute('data-dock-save', 'error');
        savehint.textContent = t.failed;
        dispatch(el, 'dock:error', { phase: 'save', error: err });
        return false;
      });
    }

    function doDownload() {
      if (!state.doc) return Promise.resolve(false);
      flush();
      return DK.docx.serializeDocx(state.doc).then(function (bytes) {
        var blob = new Blob([bytes], {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (cfg.fileName || 'document.docx').replace(/\.docx$/i, '') + '.docx';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
        dispatch(el, 'dock:download', {});
        return true;
      }).catch(function (err) {
        dispatch(el, 'dock:error', { phase: 'download', error: err });
        return false;
      });
    }

    function doExportPdf() {
      if (!state.doc) return Promise.resolve(false);
      flush();
      if (!DK.pdf || typeof DK.pdf.generatePdf !== 'function') {
        window.print();
        return Promise.resolve(false);
      }
      try {
        var bytes = DK.pdf.generatePdf(state.doc);
        var blob = new Blob([bytes], { type: 'application/pdf' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (cfg.fileName || 'document.docx').replace(/\.docx$/i, '') + '.pdf';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
        dispatch(el, 'dock:export-pdf', { bytes: bytes.length });
        return Promise.resolve(true);
      } catch (err) {
        dispatch(el, 'dock:error', { phase: 'export-pdf', error: err });
        return Promise.resolve(false);
      }
    }

    // --- keyboard ---------------------------------------------------------

    el.addEventListener('keydown', function (e) {
      var mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      var k = (e.key || '').toLowerCase();
      if (k === 's') { e.preventDefault(); doSave(); }
      else if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
      else if (k === 'f') { e.preventDefault(); openFind(); }
      else if (k === 'h') { e.preventDefault(); openFindReplace(); }
      else if (k === 'b') { e.preventDefault(); toggleInline('bold'); }
      else if (k === 'i') { e.preventDefault(); toggleInline('italic'); }
      else if (k === 'u') { e.preventDefault(); toggleInline('underline'); }
      else if (k === 'a') {
        // Select-all works wherever focus sits inside the editor — including
        // the shell/canvas with no caret in any paragraph — but never hijack
        // typing inside a form field (find/replace inputs, chat input).
        var tag = e.target && e.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        selectAllText();
      }
    });

    canvas.addEventListener('input', function (e) {
      // The Find dialog lives inside the canvas: typing a query must not
      // mark the document dirty or clear the highlight it just built.
      var node = e.target;
      var inDoc = false;
      while (node) {
        if (node.classList && node.classList.contains('dock-p')) { inDoc = true; break; }
        node = node.parentNode;
      }
      if (!inDoc) return;
      if (!state.dirty) setDirty(true);
      if (findState.matches.length) {
        clearFindMarks();
        findState.matches = [];
        findState.current = -1;
        findState.anchorPos = -1;
        findCount.textContent = '';
      }
      dispatch(el, 'dock:change', { reason: 'input' });
    });

    // --- load -------------------------------------------------------------

    function blankDoc() {
      return {
        blocks: [DK.ops.newParagraph('')],
        page: DK.docx.parseSectPr(null),
        numbering: { abstract: [], nums: {} },
        entries: new Map(),
        rootAttrs: [['xmlns:w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main']],
      };
    }

    // --- new document -------------------------------------------------------
    // Blank or from a template. Resets everything that belongs to the old
    // document: undo/redo stacks, chat, dirty flag, title. Returns a promise
    // that resolves to true once the new document is in place (false when
    // the user cancels, or the template fails to load).

    // --- split-screen translation (A = source, B = translation) ----------
    var transDocs = { a: [], b: [] };
    var transSwapped = false;
    var transSyncing = false;
    var transLangA = 'id';
    var transLangB = 'en';
    var transEl = h('div', 'dock-trans');
    var transHead = h('div', 'dock-trans-head');
    var transTitle = h('b', null, 'Terjemahan');
    var transFrom = document.createElement('select');
    var TRANS_LANGS = ['id', 'en', 'ms', 'es', 'fr', 'de', 'ar', 'zh', 'ja', 'ko'];
    TRANS_LANGS.forEach(function (code) {
      var o = document.createElement('option'); o.value = code; o.textContent = code.toUpperCase(); transFrom.appendChild(o);
    });
    var transTo = document.createElement('select');
    TRANS_LANGS.forEach(function (code) {
      var c = document.createElement('option'); c.value = code; c.textContent = code.toUpperCase(); transTo.appendChild(c);
    });
    transFrom.value = 'id'; transTo.value = 'en';
    var transSwapBtn = h('button', 'dock-btn sq', '⇄');
    transSwapBtn.type = 'button';
    transSwapBtn.title = 'Tukar arah bahasa';
    var transSyncLabel = h('label', 'dock-trans-sync');
    var transSync = document.createElement('input');
    transSync.type = 'checkbox';
    transSync.checked = true;
    transSyncLabel.append(transSync, document.createTextNode('Sinkron gulir'));
    var transRun = h('button', 'dock-btn primary', 'Terjemahkan');
    transRun.type = 'button';
    var transClose = h('button', 'dock-btn sq', '✕');
    transClose.type = 'button';
    var transHeadSpacer = h('div', 'spacer');
    transHead.append(transTitle, transFrom, transSwapBtn, transTo, transSyncLabel, transHeadSpacer, transRun, transClose);
    var transBody = h('div', 'dock-trans-body');
    var colA = h('div', 'dock-trans-col');
    var colB = h('div', 'dock-trans-col');
    var colAHead = h('div', 'dock-trans-label', 'A · Asli');
    var colBHead = h('div', 'dock-trans-label', 'B · Terjemahan');
    var colAScroll = h('div', 'dock-trans-scroll');
    var colBScroll = h('div', 'dock-trans-scroll');
    colA.append(colAHead, colAScroll);
    colB.append(colBHead, colBScroll);
    transBody.append(colA, colB);
    transEl.append(transHead, transBody);
    el.appendChild(transEl);

    function collectParagraphs() {
      var out = [];
      (state.doc && state.doc.blocks ? state.doc.blocks : []).forEach(function (b) {
        if (!b || b.type !== 'paragraph') return;
        var text = (b.runs || []).map(function (r) { return r.text || ''; }).join('');
        out.push({ id: b.id, text: text });
      });
      return out;
    }
    function renderTransCol(node, rows) {
      node.innerHTML = '';
      rows.forEach(function (row) {
        var p = h('div', 'dock-trans-row', row.text || ' ');
        p.dataset.blockId = row.id || '';
        node.appendChild(p);
      });
      if (!rows.length) node.textContent = 'Belum ada terjemahan.';
    }
    function renderTrans() {
      var sourceRows = transSwapped ? transDocs.b : transDocs.a;
      var targetRows = transSwapped ? transDocs.a : transDocs.b;
      colAHead.textContent = transSwapped ? 'A · Terjemahan' : 'A · Asli';
      colBHead.textContent = transSwapped ? 'B · Asli' : 'B · Terjemahan';
      renderTransCol(colAScroll, sourceRows);
      renderTransCol(colBScroll, targetRows);
      updateTransSync();
    }
    function updateTransSync() {
      transSync.checked = transSync.checked !== false;
      var on = transSync.checked;
      transSyncLabel.classList.toggle('on', on);
      colAScroll.onscroll = on ? function () { mirrorScroll(colAScroll, colBScroll); } : null;
      colBScroll.onscroll = on ? function () { mirrorScroll(colBScroll, colAScroll); } : null;
    }
    function mirrorScroll(from, to) {
      if (transSyncing) return;
      var max = from.scrollHeight - from.clientHeight;
      var ratio = max > 0 ? from.scrollTop / max : 0;
      transSyncing = true;
      to.scrollTop = ratio * (to.scrollHeight - to.clientHeight);
      setTimeout(function () { transSyncing = false; }, 30);
    }
    function openTranslate() {
      transDocs.a = collectParagraphs();
      if (!transDocs.b.length) transDocs.b = transDocs.a.map(function (r) { return { id: r.id, text: '' }; });
      transEl.classList.add('on');
      renderTrans();
    }
    translateBtn.addEventListener('click', function () {
      if (transEl.classList.contains('on')) { transEl.classList.remove('on'); return; }
      openTranslate();
    });
    transClose.addEventListener('click', function () { transEl.classList.remove('on'); });
    transSwapBtn.addEventListener('click', function () {
      transSwapped = !transSwapped;
      var tmp = transLangA; transLangA = transLangB; transLangB = tmp;
      transFrom.value = transLangA;
      transTo.value = transLangB;
      renderTrans();
    });
    transSync.addEventListener('change', updateTransSync);
    transRun.addEventListener('click', function () {
      var rows = collectParagraphs();
      transDocs.a = rows;
      transDocs.b = rows.map(function (r) { return { id: r.id, text: '' }; });
      renderTrans();
      transRun.disabled = true;
      // Translate in small batches and paint each one as it lands, so a long
      // document shows progress instead of a blank pane for a minute.
      var CHUNK = 8;
      var pending = [];
      rows.forEach(function (row, index) {
        if (row.text.trim() !== '') pending.push(index);
      });
      var cursor = 0;
      var done = 0;
      function next() {
        if (cursor >= pending.length) {
          transRun.disabled = false;
          transRun.textContent = 'Terjemahkan';
          renderTrans();
          return;
        }
        var slice = pending.slice(cursor, cursor + CHUNK);
        cursor += CHUNK;
        transRun.textContent = 'Menerjemahkan… ' + done + '/' + pending.length;
        fetch('/api/v1/translate', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ texts: slice.map(function (i) { return rows[i].text; }), from: transLangA, to: transLangB }),
        }).then(function (res) { return res.json().then(function (j) { return { ok: res.ok, j: j }; }); })
          .then(function (out) {
            if (!out.ok || !out.j || !out.j.texts) throw new Error((out.j && out.j.error) || 'gagal menerjemahkan');
            slice.forEach(function (rowIndex, k) {
              transDocs.b[rowIndex] = { id: rows[rowIndex].id, text: out.j.texts[k] || '' };
            });
            done += slice.length;
            renderTrans();
          })
          .catch(function (err) {
            slice.forEach(function (rowIndex) {
              transDocs.b[rowIndex] = { id: rows[rowIndex].id, text: 'Gagal: ' + err.message };
            });
            renderTrans();
            cursor = pending.length;
          })
          .then(next);
      }
      next();
    });

    // --- drafts (local autosave) -----------------------------------------
    var DRAFT_KEY = 'dock.drafts.v1';
    function readDrafts() {
      try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || '[]'); } catch (e) { return []; }
    }
    function writeDrafts(list) {
      try { localStorage.setItem(DRAFT_KEY, JSON.stringify(list.slice(0, 20))); } catch (e) { /* quota */ }
    }
    function draftName() {
      return String(cfg.fileName || t.untitled || 'Dokumen').replace(/\.docx$/i, '');
    }
    function saveDraft(silent) {
      if (!state.doc) return null;
      flush();
      var list = readDrafts();
      var id = cfg.draftId || ('d' + Date.now());
      var entry = { id: id, name: draftName(), savedAt: Date.now(), doc: state.doc };
      var at = -1;
      for (var i = 0; i < list.length; i++) if (list[i].id === id) { at = i; break; }
      if (at >= 0) list[at] = entry; else list.unshift(entry);
      writeDrafts(list);
      cfg.draftId = id;
      if (!silent) {
        savehint.textContent = 'Draf disimpan ' + new Date().toLocaleTimeString();
      }
      return entry;
    }
    function openDraft(entry) {
      cfg.draftId = entry.id;
      applyNewDoc(entry.doc, (entry.name || 'Draf') + '.docx', null);
      setDirty(false);
    }
    var draftsPop = popover(function (pop) {
      var list = readDrafts();
      var title = h('div', null, 'Draf tersimpan');
      title.style.cssText = 'padding:8px 10px 4px;font-size:12px;color:var(--dk-muted)';
      pop.appendChild(title);
      var box = h('div', 'dock-menu');
      pop.appendChild(box);
      if (!list.length) {
        var empty = h('div', null, 'Belum ada draf. Draf tersimpan otomatis saat mengetik.');
        empty.style.cssText = 'padding:8px 10px;font-size:12.5px;color:var(--dk-muted);max-width:260px';
        box.appendChild(empty);
      }
      list.forEach(function (entry) {
        var row = h('div', 'dock-draft-row');
        var openBtn = h('button', 'dock-draft-open', entry.name);
        openBtn.type = 'button';
        var meta = h('span', 'dock-draft-meta', new Date(entry.savedAt).toLocaleString());
        openBtn.appendChild(meta);
        openBtn.addEventListener('click', function () { draftsPop.close(); openDraft(entry); });
        var delBtn = h('button', 'dock-draft-del', 'Hapus');
        delBtn.type = 'button';
        delBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var rest = readDrafts().filter(function (d) { return d.id !== entry.id; });
          writeDrafts(rest);
          draftsPop.close();
          draftsPop.toggle(draftsBtn);
        });
        row.append(openBtn, delBtn);
        box.appendChild(row);
      });
      var now = h('button', 'dock-btn wide', 'Simpan sekarang');
      now.type = 'button';
      now.style.margin = '6px 10px 10px';
      now.addEventListener('click', function () { saveDraft(false); draftsPop.close(); });
      pop.appendChild(now);
    });
    draftsBtn.addEventListener('click', function () { draftsPop.toggle(draftsBtn); });
    setInterval(function () { if (state.dirty && featureOn('drafts')) saveDraft(true); }, 6000);
    // Autosave must not depend on collaboration being enabled: every edit is
    // written to a local draft after a short pause, with a visible status.
    var autoSaveTimer = null;
    canvas.addEventListener('input', function () {
      if (!featureOn('drafts')) return;
      clearTimeout(autoSaveTimer);
      if (savehint) savehint.textContent = 'Menyimpan…';
      autoSaveTimer = setTimeout(function () {
        saveDraft(true);
        if (savehint) savehint.textContent = 'Tersimpan ' + new Date().toLocaleTimeString();
      }, 1200);
    });

    // --- server documents: autosave, versions, share ---------------------
    function docBytes() {
      return DK.docx.serializeDocx(state.doc);
    }
    function ensureDocId() {
      var stored = null;
      try { stored = localStorage.getItem('dock.docid:current'); } catch (e) { /* quota */ }
      if (stored) { cfg.docId = stored; return Promise.resolve(stored); }
      return fetch('/api/v1/docs', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: cfg.fileName || 'Dokumen' }),
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (!j || !j.id) throw new Error('gagal membuat dokumen');
        cfg.docId = j.id;
        try { localStorage.setItem('dock.docid:current', j.id); } catch (e) { /* quota */ }
        return j.id;
      });
    }
    var serverSaveTimer = null;
    function saveToServer() {
      if (!state.doc || !featureOn('autoserver')) return Promise.resolve(null);
      flush();
      return ensureDocId().then(function (id) {
        return Promise.resolve(docBytes()).then(function (bytes) {
          return fetch('/api/v1/docs/' + id, {
            method: 'PUT', credentials: 'same-origin',
            headers: { 'content-type': 'application/octet-stream' },
            body: bytes,
          });
        }).then(function (r) { return r.json(); });
      }).then(function (j) {
        if (j && j.rev && savehint) savehint.textContent = 'Tersimpan ke server · rev ' + j.rev;
        return j;
      }).catch(function () { return null; });
    }
    function scheduleServerSave() {
      if (!featureOn('autoserver')) return;
      clearTimeout(serverSaveTimer);
      serverSaveTimer = setTimeout(saveToServer, 3000);
    }
    canvas.addEventListener('input', scheduleServerSave);

    function modalShell(title) {
      Array.prototype.forEach.call(el.querySelectorAll('.dock-share-modal'), function (old) { old.remove(); });
      var back = h('div', 'dock-modal dock-share-modal');
      var card = h('div', 'card');
      var head = h('h3', null, title);
      var body = h('div', 'dock-modal-body');
      var close = h('button', 'dock-btn', 'Tutup');
      close.type = 'button';
      close.addEventListener('click', function () { back.classList.remove('on'); });
      card.append(head, body, close);
      back.appendChild(card);
      back.addEventListener('click', function (e) { if (e.target === back) back.classList.remove('on'); });
      el.appendChild(back);
      return { back: back, card: card, body: body, close: close };
    }

    function openShare() {
      var m = modalShell('Bagikan dokumen');
      var pageUrl = h('input', 'dock-share-url');
      pageUrl.type = 'text'; pageUrl.readOnly = true;
      pageUrl.value = (typeof location !== 'undefined' && location.href) ? location.href : '';
      var pageLink = h('a', 'dock-share-link', pageUrl.value);
      pageLink.href = pageUrl.value;
      var note = h('p', 'dock-muted', 'Tautan halaman: ' + ((typeof location !== 'undefined' && location.href) ? location.href : '') + ' — buat tautan publik di bawah untuk akses DOCX tanpa login.');
      var mode = document.createElement('select');
      [['view', 'Baca saja'], ['comment', 'Boleh komentar']].forEach(function (p2) {
        var o = document.createElement('option'); o.value = p2[0]; o.textContent = p2[1]; mode.appendChild(o);
      });
      var out = h('input', 'dock-share-url');
      out.type = 'text'; out.readOnly = true; out.placeholder = 'Tautan muncul di sini';
      var make = h('button', 'dock-btn primary', 'Buat tautan');
      make.type = 'button';
      var copy = h('button', 'dock-btn', 'Salin');
      copy.type = 'button';
      copy.addEventListener('click', function () {
        if (!out.value) return;
        out.select();
        try { document.execCommand('copy'); copy.textContent = 'Tersalin'; } catch (e) { /* ignore */ }
      });
      function makeLink() {
        make.disabled = true; make.textContent = 'Membuat…';
        return saveToServer().then(function () { return ensureDocId(); }).then(function (id) {
          return fetch('/api/v1/docs/' + id + '/share', {
            method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ mode: mode.value }),
          }).then(function (r) { return r.json(); });
        }).then(function (j) {
          if (!j || !j.url) throw new Error((j && j.error) || 'gagal membuat tautan');
          // Same link shape the editor has always shared: the page URL plus
          // ?share=<token>. Copy it right away; the dialog stays open so it
          // can be copied by hand when the clipboard is blocked.
          var base = location.origin + location.pathname;
          var link = base + (base.indexOf('?') === -1 ? '?' : '&') + 'share=' + j.token;
          out.value = link;
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(link).then(function () { setStatusHint(t.linkCopied); }, function () {});
          }
          return link;
        }).catch(function (e) { out.value = 'Gagal: ' + e.message; })
          .then(function () { make.disabled = false; make.textContent = 'Buat tautan'; });
      }
      make.addEventListener('click', makeLink);
      var okBtn = h('button', 'dock-btn', 'OK');
      okBtn.type = 'button';
      okBtn.addEventListener('click', function () { m.back.classList.remove('on'); });
      m.body.append(pageLink, pageUrl, note, mode, out, make, copy, okBtn);
      m.back.classList.add('on');
      // Open with a ready read-only link instead of an empty field: one
      // click to share, and the copy path above always has something to copy.
      makeLink();
    }

    function openVersions() {
      var m = modalShell('Riwayat versi');
      var list = h('div', 'dock-versions');
      m.body.appendChild(list);
      list.textContent = 'Memuat…';
      ensureDocId().then(function (id) {
        return fetch('/api/v1/docs/' + id + '/versions', { credentials: 'same-origin' }).then(function (r) { return r.json(); });
      }).then(function (j) {
        list.innerHTML = '';
        var vs = (j && j.versions) || [];
        if (!vs.length) { list.textContent = 'Belum ada versi tersimpan. Menyimpan akan membuat versi pertama.'; return; }
        vs.forEach(function (v) {
          var row = h('div', 'dock-version-row');
          var label = h('span', null, 'rev ' + v.rev + ' · ' + new Date(v.savedAt).toLocaleString() + ' · ' + Math.round(v.bytes / 1024) + ' KB');
          var open = h('button', 'dock-btn', 'Buka');
          open.type = 'button';
          open.addEventListener('click', function () {
            fetch('/api/v1/docs/' + cfg.docId + '/versions/' + v.rev, { credentials: 'same-origin' })
              .then(function (r) { return r.arrayBuffer(); })
              .then(function (buf) { return DK.docx.parseDocx(new Uint8Array(buf)); })
              .then(function (doc) { m.back.classList.remove('on'); openImportedDoc(doc, (cfg.fileName || 'versi') + '-rev' + v.rev + '.docx', { version: v.rev }); })
              .catch(function (e) { label.textContent = 'Gagal membuka: ' + e.message; });
          });
          row.append(label, open);
          list.appendChild(row);
        });
      }).catch(function (e) { list.textContent = 'Gagal memuat: ' + e.message; });
      m.back.classList.add('on');
    }

    function openSpell(langOverride) {
      flush();
      var lang = langOverride || dictionaryLang();
      var m = modalShell('Periksa ejaan');
      var pick = document.createElement('select');
      [['id', 'Kamus Indonesia'], ['en', 'Kamus Inggris']].forEach(function (pair) {
        var o = document.createElement('option'); o.value = pair[0]; o.textContent = pair[1]; pick.appendChild(o);
      });
      pick.value = lang;
      pick.addEventListener('change', function () {
        m.back.classList.remove('on');
        openSpell(pick.value);
      });
      var info = h('p', 'dock-muted', 'Memeriksa dengan kamus ' + (lang === 'en' ? 'Inggris' : 'Indonesia') + '…');
      var list = h('div', 'dock-spell-list');
      m.body.append(pick, info, list);
      m.back.classList.add('on');
      var text = [];
      (state.doc.blocks || []).forEach(function (b) {
        if (b.type === 'paragraph') text.push((b.runs || []).map(function (r) { return r.text || ''; }).join(''));
      });
      var custom = String(dictSettings().words || '').split(/[,\n]/).map(function (x) { return x.trim(); }).filter(Boolean);
      fetch('/api/v1/spell', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: text.join('\n'), lang: lang, custom: custom }),
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (!j || !j.unknown) throw new Error('gagal memeriksa');
        info.textContent = j.unknown.length
          ? j.unknown.length + ' kata tidak dikenal · ' + j.total + ' kata diperiksa'
          : 'Tidak ada salah eja yang terdeteksi (' + j.total + ' kata).';
        j.unknown.slice(0, 300).forEach(function (item) {
          var row = h('button', 'dock-spell-row');
          row.type = 'button';
          row.append(h('span', null, item.word), h('span', 'dock-spell-count', String(item.count)));
          row.addEventListener('click', function () {
            m.back.classList.remove('on');
            search.value = item.word;
            openFind();
            if (typeof findIn !== 'undefined' && findIn) {
              findIn.value = item.word;
              try { findIn.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) { /* ignore */ }
              if (typeof goToMatch === 'function') goToMatch(1);
            }
          });
          list.appendChild(row);
        });
      }).catch(function (e) { info.textContent = 'Gagal: ' + e.message; });
    }
    spellBtn.addEventListener('click', function () { openSpell(); });

    function openHeaderFooter() {
      flush();
      var m = modalShell('Header & Footer');
      var hLabel = h('label', null, 'Header');
      var hText = document.createElement('textarea');
      hText.rows = 2; hText.className = 'dock-hf-text';
      var fLabel = h('label', null, 'Footer');
      var fText = document.createElement('textarea');
      fText.rows = 2; fText.className = 'dock-hf-text';
      var pnLabel = h('label', 'dock-hf-check');
      var pn = document.createElement('input');
      pn.type = 'checkbox'; pn.checked = true;
      pnLabel.append(pn, document.createTextNode('Nomor halaman di footer'));
      var hf = (state.doc.headers || []).filter(function (x) { return x.type === 'default'; })[0];
      var ff = (state.doc.footers || []).filter(function (x) { return x.type === 'default'; })[0];
      if (hf) hText.value = (hf.blocks || []).map(function (b) { return (b.runs || []).map(function (r) { return r.text || ''; }).join(''); }).join('\n');
      if (ff) fText.value = (ff.blocks || []).map(function (b) { return (b.runs || []).map(function (r) { return r.text || ''; }).join(''); }).join('\n').replace(/\s*\d+\s*$/, '');
      var save = h('button', 'dock-btn primary', 'Simpan');
      save.type = 'button';
      save.addEventListener('click', function () {
        snap();
        DK.docx.setHeaderFooter(state.doc, 'header', hText.value);
        DK.docx.setHeaderFooter(state.doc, 'footer', fText.value, { pageNumber: pn.checked });
        m.back.classList.remove('on');
        rerender();
        setDirty(true);
        setStatusHint('Header & footer diperbarui');
        scheduleServerSave();
      });
      m.body.append(hLabel, hText, fLabel, fText, pnLabel, save);
      m.back.classList.add('on');
    }

    function applyNewDoc(doc, fileName, templateId) {
      state.doc = doc;
      if (fileName) {
        cfg.fileName = fileName;
        docname.textContent = fileName.replace(/\.docx$/i, '');
      }
      state.history.length = 0;
      state.future.length = 0;
      updateUndoButtons();
      chatHistory.length = 0;
      chatMsgs.innerHTML = '';
      chatAddMsg(t.chatEmpty, 'sys');
      setDirty(false);
      // Find state belongs to the old document: close the dialog, clear
      // the query, the count and the highlight (the old matches reference
      // block ids that no longer exist).
      closeFind();
      findIn.value = '';
      // The old selection points at DOM nodes that rerender() is about to
      // remove; clear it so it cannot leak into the new document.
      try {
        var sel = window.getSelection && window.getSelection();
        if (sel && sel.removeAllRanges) sel.removeAllRanges();
      } catch (e) { /* no selection to clear */ }
      rerender();
      el.setAttribute('data-dock-state', 'ready');
      dispatch(el, 'dock:new', { template: templateId || null });
    }

    function fileNameFromTemplateRes(res, fallbackId) {
      var disp = '';
      try { disp = (res.headers && res.headers.get) ? (res.headers.get('content-disposition') || '') : ''; } catch (e) { /* ignore */ }
      // RFC 5987 filename* (non-ASCII names) wins over plain filename=.
      var mStar = /filename\*\s*=\s*([^;]+)/i.exec(disp);
      if (mStar) {
        var raw = mStar[1].trim().replace(/^"|"$/g, '');
        var parts = raw.split("''");
        var enc = parts.length === 2 ? parts[1] : raw;
        try { return decodeURIComponent(enc); } catch (e) { return enc; }
      }
      var m = /filename\s*=\s*"?([^";]+)"?/.exec(disp);
      if (m) return m[1];
      var id = String(fallbackId || 'document');
      return id.charAt(0).toUpperCase() + id.slice(1) + '.docx';
    }

    function loadTemplateDoc(name) {
      var url = (cfg.templatesUrl || '/api/v1/templates') + '/' + encodeURIComponent(name);
      return fetch(url, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: '{}',
      })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.arrayBuffer()
            .then(function (buf) { return DK.docx.parseDocx(new Uint8Array(buf)); })
            .then(function (doc) { return { doc: doc, fileName: fileNameFromTemplateRes(res, name) }; });
        })
        .then(function (r) {
          applyNewDoc(r.doc, r.fileName, name);
          return true;
        })
        .catch(function (err) {
          dispatch(el, 'dock:error', { phase: 'new-template', error: err });
          showModal(t.templateFailed, err.message);
          return false;
        });
    }

    function finishNew(opts) {
      if (opts.template) return loadTemplateDoc(opts.template);
      applyNewDoc(blankDoc(), t.untitled + '.docx', null);
      return Promise.resolve(true);
    }

    function newDocument(opts) {
      opts = opts || {};
      if (state.dirty && !opts.force) {
        return new Promise(function (resolve) {
          showConfirm(t.unsavedTitle, t.unsavedChanges, [
            { label: t.save, primary: true, onClick: function () {
              // Only replace the document once the save actually landed;
              // a failed save keeps the old document (still dirty) so
              // nothing is lost.
              doSave().then(function (ok) {
                if (ok) finishNew(opts).then(resolve);
                else resolve(false);
              });
            } },
            { label: t.discard, onClick: function () { finishNew(opts).then(resolve); } },
            { label: t.cancel, onClick: function () { resolve(false); } },
          ], function () { resolve(false); });
        });
      }
      return finishNew(opts);
    }


    // --- Modern SuperDoc-class Inspector Drawer, Floating Toolbar & Canonical Document API ---
    var docApiSession = null;
    function syncDocApi() {
      if (!state.doc || !DK.api) { docApiSession = null; return null; }
      docApiSession = DK.api.wrap(state.doc, {
        author: cfg.userName || 'DockAnything',
        documentMode: state.mode || (state.track ? 'suggesting' : 'editing'),
      });
      docApiSession.on(function (ev) {
        if (ev === 'mutation') {
          state.doc = docApiSession.model;
          rerender();
          setDirty(true);
          dispatch(el, 'dock:change', { reason: 'doc-api' });
        }
      });
      return docApiSession;
    }

    var inspectorTab = 'changes';
    var inspectorEl = h('div', 'dock-inspector');
    var inspHead = h('div', 'dock-insp-head');
    var inspTabChanges = h('button', 'dock-insp-tab on', t.changes || 'Changes');
    inspTabChanges.type = 'button';
    var inspTabComments = h('button', 'dock-insp-tab', t.comments || 'Comments');
    inspTabComments.type = 'button';
    var inspTabFields = h('button', 'dock-insp-tab', t.fields || 'Fields');
    inspTabFields.type = 'button';
    var inspSpacer = h('div', 'spacer');
    inspSpacer.style.flex = '1';
    var inspClose = h('button', 'dock-btn sq', '×');
    inspClose.type = 'button';
    inspClose.addEventListener('click', function () { inspectorEl.classList.remove('on'); });
    inspHead.append(inspTabChanges, inspTabComments, inspTabFields, inspSpacer, inspClose);
    var inspBody = h('div', 'dock-insp-body');
    inspectorEl.append(inspHead, inspBody);
    workspace.appendChild(inspectorEl);

    function renderInspector() {
      inspBody.innerHTML = '';
      if (!state.doc || !DK.api) {
        inspBody.appendChild(h('div', 'dock-muted', 'Document API unavailable'));
        return;
      }
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      inspTabChanges.classList.toggle('on', inspectorTab === 'changes');
      inspTabComments.classList.toggle('on', inspectorTab === 'comments');
      inspTabFields.classList.toggle('on', inspectorTab === 'fields');
      if (inspectorTab === 'changes') {
        var list = docApiSession.trackChanges.list();
        if (!list.length) {
          inspBody.appendChild(h('div', 'dock-muted', 'No pending tracked changes. Switch mode to Suggesting to record redlines.'));
          return;
        }
        list.forEach(function (ch) {
          var card = h('div', 'dock-insp-card');
          var meta = h('div', 'dock-insp-meta');
          var badgeEl = h('span', 'dock-insp-badge ' + (ch.kind === 'insert' ? 'ins' : 'del'), ch.kind === 'insert' ? '+ Insert' : '− Delete');
          meta.append(badgeEl, h('span', null, ch.author || 'Unknown'));
          var bodyTxt = h('div', null, ch.text || '(empty)');
          bodyTxt.style.fontSize = '12.5px';
          var actions = h('div', 'dock-insp-actions');
          var acc = h('button', 'dock-insp-btn ok', '✓ Accept');
          acc.type = 'button';
          acc.addEventListener('click', function () {
            docApiSession.trackChanges.decide({ id: ch.id, decision: 'accept' });
            renderInspector();
          });
          var rej = h('button', 'dock-insp-btn no', '✕ Reject');
          rej.type = 'button';
          rej.addEventListener('click', function () {
            docApiSession.trackChanges.decide({ id: ch.id, decision: 'reject' });
            renderInspector();
          });
          actions.append(acc, rej);
          card.append(meta, bodyTxt, actions);
          inspBody.appendChild(card);
        });
      } else if (inspectorTab === 'comments') {
        var cAddRow = h('div', 'dock-insp-actions');
        var cIn = h('input', 'dock-insp-input');
        cIn.placeholder = t.addComment || 'Add a comment…';
        var cBtn = h('button', 'dock-insp-btn ok', '+');
        cBtn.type = 'button';
        cBtn.addEventListener('click', function () {
          var txt = (cIn.value || '').trim();
          if (!txt) return;
          docApiSession.comments.add({ text: txt, author: cfg.author || 'User' });
          cIn.value = '';
          renderInspector();
        });
        cAddRow.append(cIn, cBtn);
        inspBody.appendChild(cAddRow);
        var threads = docApiSession.comments.list();
        if (!threads.length) {
          inspBody.appendChild(h('div', 'dock-muted', t.noComments || 'No comments yet.'));
          return;
        }
        threads.forEach(function (th) {
          var card = h('div', 'dock-insp-card' + (th.resolved ? ' resolved' : ''));
          var meta = h('div', 'dock-insp-meta');
          meta.append(h('strong', null, th.author || 'User'), h('span', 'dock-insp-badge ' + (th.resolved ? 'ins' : 'fld'), th.resolved ? '✓ Resolved' : 'Open'));
          var body = h('div', null, th.text);
          body.style.fontSize = '12.5px';
          body.style.cursor = 'pointer';
          body.addEventListener('click', function () {
            if (!th.blockId) return;
            var targetEl = pages.querySelector('[data-block-id="' + th.blockId + '"]');
            if (targetEl && targetEl.scrollIntoView) targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          });
          card.append(meta, body);
          (th.replies || []).forEach(function (rp) {
            var rEl = h('div', 'dock-insp-reply');
            rEl.append(h('strong', null, (rp.author || 'User') + ': '), document.createTextNode(rp.text || ''));
            card.appendChild(rEl);
          });
          var rRow = h('div', 'dock-insp-actions');
          var rIn = h('input', 'dock-insp-input');
          rIn.placeholder = (t.reply || 'Reply') + '…';
          var rSend = h('button', 'dock-insp-btn', t.reply || 'Reply');
          rSend.type = 'button';
          rSend.addEventListener('click', function () {
            if (!rIn.value.trim()) return;
            docApiSession.comments.reply({ commentId: th.id, text: rIn.value.trim(), author: cfg.author || 'User' });
            renderInspector();
          });
          var resBtn = h('button', 'dock-insp-btn ok', th.resolved ? (t.reopen || 'Reopen') : (t.resolve || 'Resolve'));
          resBtn.type = 'button';
          resBtn.addEventListener('click', function () {
            docApiSession.comments.resolve({ commentId: th.id, resolved: !th.resolved });
            renderInspector();
          });
          rRow.append(rIn, rSend, resBtn);
          card.appendChild(rRow);
          inspBody.appendChild(card);
        });
      } else {
        var addRow = h('div', 'dock-insp-actions');
        var tagIn = h('input', 'dock-insp-input');
        tagIn.placeholder = 'New field tag (e.g. client_name)';
        var addBtn = h('button', 'dock-insp-btn ok', '+ Add');
        addBtn.type = 'button';
        addBtn.addEventListener('click', function () {
          var tag = (tagIn.value || '').trim();
          if (!tag) return;
          var targetP = (state.doc.blocks || []).find(function (b) { return b.type === 'paragraph'; });
          if (targetP) {
            docApiSession.fields.create({ blockId: targetP.id, tag: tag, alias: tag });
            tagIn.value = '';
            renderInspector();
          }
        });
        addRow.append(tagIn, addBtn);
        inspBody.appendChild(addRow);
        var fields = docApiSession.fields.list();
        if (!fields.length) {
          inspBody.appendChild(h('div', 'dock-muted', 'No Content Control fields yet. Add one above or open a DOCX template with w:sdt fields.'));
          return;
        }
        fields.forEach(function (f) {
          var card = h('div', 'dock-insp-card');
          var meta = h('div', 'dock-insp-meta');
          meta.append(h('span', 'dock-insp-badge fld', f.tag), h('span', null, f.lock === 'unlocked' ? f.scope : '🔒 ' + f.lock));
          var inp = h('input', 'dock-insp-input');
          inp.value = f.value || '';
          inp.disabled = (f.lock === 'contentLocked' || f.lock === 'sdtContentLocked');
          var actions = h('div', 'dock-insp-actions');
          var applyBtn = h('button', 'dock-insp-btn ok', 'Fill');
          applyBtn.type = 'button';
          applyBtn.disabled = inp.disabled;
          applyBtn.addEventListener('click', function () {
            docApiSession.fields.set(f.tag, inp.value);
            renderInspector();
          });
          var lockBtn = h('button', 'dock-insp-btn', inp.disabled ? 'Unlock' : 'Lock');
          lockBtn.type = 'button';
          lockBtn.addEventListener('click', function () {
            docApiSession.fields.lock(f.tag, inp.disabled ? 'unlocked' : 'sdtContentLocked');
            renderInspector();
          });
          actions.append(applyBtn, lockBtn);
          card.append(meta, inp, actions);
          inspBody.appendChild(card);
        });
      }
    }

    inspTabChanges.addEventListener('click', function () { inspectorTab = 'changes'; renderInspector(); });
    inspTabComments.addEventListener('click', function () { inspectorTab = 'comments'; renderInspector(); });
    inspTabFields.addEventListener('click', function () { inspectorTab = 'fields'; renderInspector(); });
    inspectorBtn.addEventListener('click', function () {
      var willOpen = !inspectorEl.classList.contains('on');
      if (willOpen && chatPanel && chatPanel.classList.contains('on')) chatToggle(false);
      inspectorEl.classList.toggle('on', willOpen);
      if (willOpen) renderInspector();
      if (!state.zoomManual) setTimeout(function () { try { fitToWidth(); } catch (e) {} }, 20);
    });

    function openWatermarkModal() {
      var m = modalShell(t.watermark || 'Watermark');
      var cur = state.doc && state.doc.watermark ? state.doc.watermark : {};
      var txtIn = h('input', 'dock-insp-input');
      txtIn.placeholder = 'CONFIDENTIAL / DRAFT';
      txtIn.value = cur.text || '';
      var colorIn = h('input', 'dock-insp-input');
      colorIn.type = 'color';
      colorIn.value = cur.color || '#cbd5e1';
      var row = h('div', 'dock-insp-actions');
      var saveBtn = h('button', 'dock-btn primary', t.ok || 'Apply');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', function () {
        if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
        if (txtIn.value.trim()) docApiSession.watermark.set({ text: txtIn.value.trim(), color: colorIn.value });
        else docApiSession.watermark.remove();
        m.back.classList.remove('on');
      });
      var clearBtn = h('button', 'dock-btn', 'Remove');
      clearBtn.type = 'button';
      clearBtn.addEventListener('click', function () {
        if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
        docApiSession.watermark.remove();
        m.back.classList.remove('on');
      });
      row.append(saveBtn, clearBtn);
      m.body.append(h('div', 'dock-muted', 'Text'), txtIn, h('div', 'dock-muted', 'Color'), colorIn, row);
      m.back.classList.add('on');
    }

    // Floating Selection Toolbar
    var floatbar = h('div', 'dock-floatbar');
    [['B', 'bold'], ['I', 'italic'], ['U', 'underline']].forEach(function (pair) {
      var b = h('button', null, pair[0]);
      b.type = 'button';
      b.addEventListener('mousedown', function (e) { e.preventDefault(); });
      b.addEventListener('click', function () {
        try { document.execCommand(pair[1]); } catch (e) { /* jsdom */ }
        floatbar.classList.remove('on');
      });
      floatbar.appendChild(b);
    });
    var fSep = h('span', 'sep');
    var fCmt = h('button', null, 'Comment');
    fCmt.type = 'button';
    fCmt.addEventListener('mousedown', function (e) { e.preventDefault(); });
    fCmt.addEventListener('click', function () {
      floatbar.classList.remove('on');
      commentsBtn.click();
    });
    floatbar.append(fSep, fCmt);
    el.appendChild(floatbar);

    // --- Interactive Signature Modal (Draw Canvas + Typed Cursive) ----------
    function openSignatureModal(tag, alias) {
      var m = modalShell('✍ ' + (t.sign || 'Sign') + ' — ' + (alias || tag));
      var nameIn = h('input', 'dock-insp-input');
      nameIn.placeholder = 'Full Name';
      nameIn.value = cfg.author || 'Legal Signer';
      var pad = document.createElement('canvas');
      pad.width = 360; pad.height = 110;
      pad.className = 'dock-sig-pad';
      var ctx = pad.getContext && pad.getContext('2d');
      var drawing = false, hasStrokes = false;
      if (ctx) {
        ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 2.2; ctx.lineCap = 'round';
        pad.addEventListener('mousedown', function (e) {
          drawing = true; hasStrokes = true;
          var r = pad.getBoundingClientRect();
          ctx.beginPath(); ctx.moveTo(e.clientX - r.left, e.clientY - r.top);
        });
        pad.addEventListener('mousemove', function (e) {
          if (!drawing) return;
          var r = pad.getBoundingClientRect();
          ctx.lineTo(e.clientX - r.left, e.clientY - r.top); ctx.stroke();
        });
        pad.addEventListener('mouseup', function () { drawing = false; });
        pad.addEventListener('mouseleave', function () { drawing = false; });
      }
      var row = h('div', 'dock-insp-actions');
      var clearB = h('button', 'dock-btn', 'Clear');
      clearB.type = 'button';
      clearB.addEventListener('click', function () { if (ctx) { ctx.clearRect(0, 0, pad.width, pad.height); hasStrokes = false; } });
      var applyB = h('button', 'dock-btn primary', 'Apply Signature');
      applyB.type = 'button';
      applyB.addEventListener('click', function () {
        if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
        var dataUrl = (hasStrokes && pad.toDataURL) ? pad.toDataURL('image/png') : null;
        docApiSession.fields.set(tag, { signer: nameIn.value.trim() || 'Signer', svgDataUrl: dataUrl }, { changeMode: 'direct' });
        m.back.classList.remove('on');
        if (inspectorEl.classList.contains('on')) renderInspector();
      });
      row.append(applyB, clearB);
      m.body.append(h('div', 'dock-muted', 'Signer Name'), nameIn, h('div', 'dock-muted', 'Draw Signature (optional — or leave blank for cursive)'), pad, row);
      m.back.classList.add('on');
    }

    // --- UI Compare Two DOCX Modal (Zero-Server Redline Compare) ------------
    function openCompareModal() {
      var m = modalShell(t.compare || 'Compare DOCX (Redline)');
      var info = h('div', 'dock-muted', 'Choose a revised .docx file to compare against the current document directly in your browser. Differences are marked as native OOXML tracked changes.');
      var inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.docx';
      inp.className = 'dock-insp-input';
      var status = h('div', 'dock-muted', '');
      var go = h('button', 'dock-btn primary', 'Run Redline Compare');
      go.type = 'button';
      go.addEventListener('click', function () {
        var f = inp.files && inp.files[0];
        if (!f) { status.textContent = 'Select a .docx file first.'; return; }
        status.textContent = 'Comparing…';
        f.arrayBuffer().then(function (ab) {
          return DK.docx.parseDocx(new Uint8Array(ab));
        }).then(function (otherDoc) {
          if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
          var res = docApiSession.compareWith(otherDoc, { author: cfg.author || 'Compare' });
          m.back.classList.remove('on');
          inspectorTab = 'changes';
          inspectorEl.classList.add('on');
          renderInspector();
          toast('Redline ready: ' + (res.trackedChanges || 0) + ' tracked change(s)');
        }).catch(function (err) {
          status.textContent = 'Compare failed: ' + err.message;
        });
      });
      m.body.append(info, inp, go, status);
      m.back.classList.add('on');
    }

    // --- Inline Tracked-Change Accept/Reject Popover ------------------------
    var tcPop = h('div', 'dock-tc-pop');
    el.appendChild(tcPop);
    canvas.addEventListener('click', function (ev) {
      var span = ev.target && ev.target.closest ? ev.target.closest('.dock-ins, .dock-del') : null;
      if (!span || !state.doc || !DK.api) { tcPop.classList.remove('on'); return; }
      var pEl = span.closest('.dock-p[data-block-id]');
      if (!pEl) return;
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      var bid = pEl.dataset.blockId;
      var txt = span.textContent || '';
      var kind = span.classList.contains('dock-ins') ? 'insert' : 'delete';
      var match = docApiSession.trackChanges.list().find(function (c) {
        return c.blockId === bid && c.kind === kind && (c.text === txt || c.text.indexOf(txt) !== -1);
      });
      if (!match) { tcPop.classList.remove('on'); return; }
      tcPop.innerHTML = '';
      var lbl = h('span', 'dock-tc-lbl', (kind === 'insert' ? '+ ' : '− ') + (match.author || 'Edit'));
      var okB = h('button', 'dock-insp-btn ok', '✓ Accept');
      okB.type = 'button';
      okB.addEventListener('click', function () {
        docApiSession.trackChanges.decide({ id: match.id, decision: 'accept' });
        tcPop.classList.remove('on');
        if (inspectorEl.classList.contains('on')) renderInspector();
      });
      var noB = h('button', 'dock-insp-btn no', '✕ Reject');
      noB.type = 'button';
      noB.addEventListener('click', function () {
        docApiSession.trackChanges.decide({ id: match.id, decision: 'reject' });
        tcPop.classList.remove('on');
        if (inspectorEl.classList.contains('on')) renderInspector();
      });
      tcPop.append(lbl, okB, noB);
      var r = span.getBoundingClientRect();
      tcPop.style.left = Math.max(8, Math.round(r.left)) + 'px';
      tcPop.style.top = Math.max(8, Math.round(r.top - 40)) + 'px';
      tcPop.classList.add('on');
    });

    // --- Interactive Floating Table Action Bar ------------------------------
    var tblBar = h('div', 'dock-tbl-bar');
    el.appendChild(tblBar);
    var activeTblCtx = null;
    canvas.addEventListener('click', function (ev) {
      var td = ev.target && ev.target.closest ? ev.target.closest('td.dock-td') : null;
      var tableEl = td ? td.closest('table.dock-table[data-block-id]') : null;
      if (!td || !tableEl || state.mode === 'viewing' || !DK.api) { tblBar.classList.remove('on'); return; }
      var tr = td.parentElement;
      var rowIdx = Array.prototype.indexOf.call(tableEl.querySelectorAll(':scope > tr, :scope > tbody > tr'), tr);
      var colIdx = Array.prototype.indexOf.call(tr.children, td);
      var tid = tableEl.dataset.blockId;
      activeTblCtx = { tableId: tid, row: Math.max(0, rowIdx), col: Math.max(0, colIdx) };
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      tblBar.innerHTML = '';
      var acts = [
        ['+ Row', function () { docApiSession.tables.addRow({ tableId: tid, afterRow: activeTblCtx.row }); }],
        ['− Row', function () { try { docApiSession.tables.deleteRow({ tableId: tid, row: activeTblCtx.row }); } catch (e) { toast(e.message); } }],
        ['+ Col', function () { docApiSession.tables.addColumn({ tableId: tid, afterCol: activeTblCtx.col }); }],
        ['− Col', function () { try { docApiSession.tables.deleteColumn({ tableId: tid, col: activeTblCtx.col }); } catch (e) { toast(e.message); } }],
        ['Merge →', function () { try { docApiSession.tables.mergeCells({ tableId: tid, row: activeTblCtx.row, col: activeTblCtx.col, colSpan: 2 }); } catch (e) { toast(e.message); } }],
        ['Split', function () { try { docApiSession.tables.splitCell({ tableId: tid, row: activeTblCtx.row, col: activeTblCtx.col }); } catch (e) { toast(e.message); } }],
        ['Executive', function () { docApiSession.tables.applyStyle({ tableId: tid, style: 'executive' }); }],
        ['Striped', function () { docApiSession.tables.applyStyle({ tableId: tid, style: 'striped' }); }],
      ];
      acts.forEach(function (pair) {
        var b = h('button', 'dock-tbl-btn', pair[0]);
        b.type = 'button';
        b.addEventListener('click', function (e) { e.stopPropagation(); pair[1](); });
        tblBar.appendChild(b);
      });
      var r = tableEl.getBoundingClientRect();
      tblBar.style.left = Math.max(8, Math.round(r.left)) + 'px';
      tblBar.style.top = Math.max(8, Math.round(r.top - 36)) + 'px';
      tblBar.classList.add('on');
    });

    // --- Notion-Style Slash Command Palette (/ or Ctrl+K) -------------------
    var slashPop = h('div', 'dock-slash-pop');
    el.appendChild(slashPop);
    function openSlashMenu(anchorEl) {
      if (state.mode === 'viewing' || !state.doc || !DK.api) return;
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      var bid = anchorEl && anchorEl.dataset ? anchorEl.dataset.blockId : (state.doc.blocks[state.doc.blocks.length - 1] && state.doc.blocks[state.doc.blocks.length - 1].id);
      var cmds = [
        { icon: 'H1', label: 'Heading 1', run: function () { docApiSession.insert({ afterBlockId: bid, text: 'New Section', style: 'Heading1' }); } },
        { icon: 'H2', label: 'Heading 2', run: function () { docApiSession.insert({ afterBlockId: bid, text: 'Subsection', style: 'Heading2' }); } },
        { icon: '▦', label: 'Executive Table', run: function () {
          var ins = docApiSession.insert({ afterBlockId: bid, markdown: '| Item | Details | Amount |\n| --- | --- | --- |\n| Service | Description | $0 |' });
          if (ins.createdBlocks && ins.createdBlocks[0]) docApiSession.tables.applyStyle({ tableId: ins.createdBlocks[0], style: 'executive' });
        } },
        { icon: '☑', label: 'Checkbox Field', run: function () {
          var r = docApiSession.insert({ afterBlockId: bid, text: 'Agree to terms' });
          docApiSession.fields.create({ blockId: r.createdBlocks[0], tag: 'chk_' + Date.now().toString(36).slice(-4), fieldType: 'checkbox', label: 'Agree to terms', checked: true });
        } },
        { icon: '▾', label: 'Dropdown Field', run: function () {
          var r = docApiSession.insert({ afterBlockId: bid, text: 'Approved' });
          docApiSession.fields.create({ blockId: r.createdBlocks[0], tag: 'status_' + Date.now().toString(36).slice(-4), fieldType: 'dropdown', options: ['Draft', 'In Review', 'Approved', 'Executed'], value: 'Approved' });
        } },
        { icon: '📅', label: 'Date Picker Field', run: function () {
          var r = docApiSession.insert({ afterBlockId: bid, text: new Date().toISOString().slice(0, 10) });
          docApiSession.fields.create({ blockId: r.createdBlocks[0], tag: 'date_' + Date.now().toString(36).slice(-4), fieldType: 'date' });
        } },
        { icon: '✍', label: 'Signature Block', run: function () {
          var r = docApiSession.insert({ afterBlockId: bid, text: '' });
          docApiSession.fields.create({ blockId: r.createdBlocks[0], tag: 'sig_' + Date.now().toString(36).slice(-4), alias: 'Authorized Signature', fieldType: 'signature' });
        } },
        { icon: '💧', label: 'Watermark…', run: function () { openWatermarkModal(); } },
        { icon: '⇄', label: 'Compare DOCX…', run: function () { openCompareModal(); } },
      ];
      slashPop.innerHTML = '';
      slashPop.appendChild(h('div', 'dock-slash-title', 'Insert Block / Field'));
      cmds.forEach(function (c) {
        var btn = h('button', 'dock-slash-item');
        btn.type = 'button';
        btn.append(h('span', 'dock-slash-ic', c.icon), h('span', null, c.label));
        btn.addEventListener('click', function () {
          slashPop.classList.remove('on');
          c.run();
        });
        slashPop.appendChild(btn);
      });
      var rect = anchorEl && anchorEl.getBoundingClientRect ? anchorEl.getBoundingClientRect() : { left: 120, bottom: 220 };
      slashPop.style.left = Math.max(12, Math.round(rect.left)) + 'px';
      slashPop.style.top = Math.min((window.innerHeight || 700) - 300, Math.max(80, Math.round(rect.bottom + 4))) + 'px';
      slashPop.classList.add('on');
    }
    el.addEventListener('keydown', function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        openSlashMenu(document.activeElement);
        return;
      }
      if (ev.key === 'Escape') {
        slashPop.classList.remove('on');
        tcPop.classList.remove('on');
        tblBar.classList.remove('on');
      }
      if (ev.key === '/' && ev.target && ev.target.classList && ev.target.classList.contains('dock-p')) {
        var curTxt = (ev.target.textContent || '').trim();
        if (!curTxt) {
          ev.preventDefault();
          openSlashMenu(ev.target);
        }
      }
    });

    // --- Rich HTML Copy-Paste (Word / Google Docs / Notion) -----------------
    canvas.addEventListener('paste', function (ev) {
      if (state.mode === 'viewing' || !ev.clipboardData || !DK.api) return;
      var html = ev.clipboardData.getData && ev.clipboardData.getData('text/html');
      if (!html || !/<(h[1-3]|table|ul|ol|strong|b|em|i|p)\b/i.test(html)) return;
      ev.preventDefault();
      var targetP = ev.target && ev.target.closest ? ev.target.closest('.dock-p[data-block-id]') : null;
      var afterId = targetP ? targetP.dataset.blockId : null;
      if (!docApiSession || docApiSession.model !== state.doc) syncDocApi();
      docApiSession.insert({ afterBlockId: afterId, html: html });
    });

    function updateFloatbar() {
      if (state.mode === 'viewing' || typeof window === 'undefined' || !window.getSelection) {
        floatbar.classList.remove('on');
        return;
      }
      var sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount || !String(sel.toString() || '').trim()) {
        floatbar.classList.remove('on');
        return;
      }
      var range = sel.getRangeAt(0);
      if (!canvas.contains(range.commonAncestorContainer)) {
        floatbar.classList.remove('on');
        return;
      }
      if (typeof range.getBoundingClientRect !== 'function' || typeof el.getBoundingClientRect !== 'function') return;
      var rr = range.getBoundingClientRect();
      var er = el.getBoundingClientRect();
      if (!rr || (!rr.width && !rr.height)) { floatbar.classList.remove('on'); return; }
      floatbar.classList.add('on');
      floatbar.style.left = Math.max(8, Math.round(rr.left - er.left + rr.width / 2 - 75)) + 'px';
      floatbar.style.top = Math.max(48, Math.round(rr.top - er.top - 42)) + 'px';
    }
    canvas.addEventListener('mouseup', updateFloatbar);
    canvas.addEventListener('keyup', updateFloatbar);
    canvas.addEventListener('scroll', function () { floatbar.classList.remove('on'); });

    function load() {
      el.setAttribute('data-dock-state', 'loading');
      var directDoc = cfg.document;
      if (directDoc && typeof directDoc !== 'string') {
        var bytesPromise;
        if (directDoc instanceof Uint8Array) bytesPromise = Promise.resolve(directDoc);
        else if (directDoc instanceof ArrayBuffer) bytesPromise = Promise.resolve(new Uint8Array(directDoc));
        else if (typeof directDoc.arrayBuffer === 'function') {
          if (directDoc.name) { cfg.fileName = directDoc.name; docname.textContent = directDoc.name.replace(/\.docx$/i, ''); }
          bytesPromise = directDoc.arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
        } else if (Array.isArray(directDoc.blocks)) {
          state.doc = directDoc;
          syncDocApi();
          if (cfg.documentMode || cfg.mode) setMode(cfg.documentMode || cfg.mode);
          rerender();
          el.setAttribute('data-dock-state', 'ready');
          dispatch(el, 'dock:ready', { dock: api });
          return Promise.resolve();
        }
        if (bytesPromise) {
          return bytesPromise.then(function (u8) { return DK.docx.parseDocx(u8); }).then(function (doc) {
            state.doc = doc;
            setDirty(false);
            syncDocApi();
            if (cfg.documentMode || cfg.mode) setMode(cfg.documentMode || cfg.mode);
            rerender();
            el.setAttribute('data-dock-state', 'ready');
            dispatch(el, 'dock:ready', { dock: api });
          });
        }
      }
      if (!cfg.src) {
        state.doc = blankDoc();
        syncDocApi();
        if (cfg.documentMode || cfg.mode) setMode(cfg.documentMode || cfg.mode);
        rerender();
        el.setAttribute('data-dock-state', 'ready');
        dispatch(el, 'dock:ready', { dock: api });
        return Promise.resolve();
      }
      return fetch(cfg.src, { credentials: 'same-origin' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.arrayBuffer();
        })
        .then(function (buf) { return DK.docx.parseDocx(new Uint8Array(buf)); })
        .then(function (doc) {
          state.doc = doc;
          setDirty(false);
          syncDocApi();
          if (cfg.documentMode || cfg.mode) setMode(cfg.documentMode || cfg.mode);
          rerender();
          el.setAttribute('data-dock-state', 'ready');
          dispatch(el, 'dock:ready', { dock: api });
        })
        .catch(function (err) {
          el.setAttribute('data-dock-state', 'error');
          pages.innerHTML = '';
          var msg = h('div', null, t.engineError + ': ' + err.message);
          msg.style.cssText = 'padding:40px;text-align:center;color:#b3261e';
          pages.appendChild(msg);
          dispatch(el, 'dock:error', { phase: 'load', error: err });
        });
    }

    var api = {
      config: cfg,
      get document() { return state.doc; },
      get doc() { return (docApiSession && docApiSession.model === state.doc) ? docApiSession : syncDocApi(); },
      get mode() { return state.mode || (state.track ? 'suggesting' : 'editing'); },
      setMode: setMode,
      setTheme: setTheme,
      setViewMode: setViewMode,
      checkForUpdates: checkForUpdates,
      openInspector: function (tab) {
        if (tab) inspectorTab = tab;
        if (chatPanel && chatPanel.classList.contains('on')) chatToggle(false);
        inspectorEl.classList.add('on');
        renderInspector();
        if (!state.zoomManual) setTimeout(function () { try { fitToWidth(); } catch (e) {} }, 20);
        return api;
      },
      export: function (opts) {
        opts = opts || {};
        flush();
        var sess = api.doc;
        var fmt = (opts.format || 'docx').toLowerCase();
        if (fmt === 'docx') return sess ? sess.export.toDocx() : DK.docx.serializeDocx(state.doc);
        if (fmt === 'html') return sess.export.toHtml();
        if (fmt === 'markdown' || fmt === 'md') return sess.export.toMarkdown();
        if (fmt === 'text' || fmt === 'txt') return sess.export.toText();
        if (fmt === 'json') return sess.export.toJson();
        if (fmt === 'pdf') return sess.export.toPdf(opts);
        throw new Error('unsupported export format: ' + fmt);
      },
      get dirty() { return state.dirty; },
      get pageCount() { return state.pageCount; },
      save: doSave,
      download: doDownload,
      exportPdf: doExportPdf,
      openMailMerge: openMailMergeModal,
      openSignSeal: openSignSealModal,
      openVerifySeal: openVerifySealModal,
      chat: {
        toggle: chatToggle,
        open: function () { return chatToggle(true); },
        close: function () { return chatToggle(false); },
        send: sendChatMessage,
        isOpen: function () { return chatPanel.classList.contains('on'); },
      },
      newDocument: newDocument,
      undo: undo,
      redo: redo,
      insertImage: insertImageFile,
      updateToc: function () {
        if (!state.doc) return api;
        flush();
        var res = DK.ops.updateToc(state.doc);
        rerender();
        setDirty(true);
        dispatch(el, 'dock:change', { reason: 'update-toc' });
        return res;
      },
      setZoom: setZoom,
      fitToWidth: fitToWidth,

      fitZoom: fitZoom,
      updateRibbonFade: updateRibbonFade,
      find: openFind,
      replace: openFindReplace,
      reload: load,
      chat: {
        send: sendChatMessage,
        toggle: chatToggle,
        open: function () { return chatToggle(true); },
        close: function () { return chatToggle(false); },
      },
      loadDoc: function (doc, opts) {
        if (!doc || !Array.isArray(doc.blocks)) throw new Error('loadDoc: invalid document');
        state.doc = doc;
        if (opts && opts.fileName) { cfg.fileName = opts.fileName; }
        setDirty(false);
        syncDocApi();
        rerender();
        el.setAttribute('data-dock-state', 'ready');
        dispatch(el, 'dock:loaded', { dock: api });
        return api;
      },
      destroy: function () {
        try { if (presenceSource) presenceSource.close(); } catch (e) { /* ignore */ }
        try { if (collabSource) collabSource.close(); } catch (e) { /* ignore */ }
        if (fitObserver) { fitObserver.disconnect(); fitObserver = null; }
        if (onWindowResize && typeof window !== 'undefined' && window.removeEventListener) {
          window.removeEventListener('resize', onWindowResize);
          onWindowResize = null;
        }
        if (typeof window !== 'undefined' && window.removeEventListener) {
          window.removeEventListener('resize', onResize);
        }
        delete el.__dock;
        el.innerHTML = '';
        el.removeAttribute('data-dock-state');
      },
    };
    el.__dock = api;

    applyFeatures();
    if (cloud) {
      if (featureOn('presence')) presenceStart();
      if (featureOn('collab')) collabStart();
    }
    load();
    updateRibbonFade();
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

  globalThis.DockAnythingEditor = { mount: mount, scan: scan, i18n: I18N };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { scan(); });
  } else {
    scan();
  }
})();

/* --- editor/embed.js --- */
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

  var VERSION = '2.1.0';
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

