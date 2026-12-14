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
