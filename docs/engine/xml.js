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
