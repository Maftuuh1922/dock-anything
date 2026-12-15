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
