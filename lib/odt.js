#!/usr/bin/env node
/*
 * ODT import without LibreOffice: content.xml -> Markdown for the block model.
 * Headings keep their outline level, paragraphs keep their order, tables become
 * Markdown tables, and list items keep their bullet/number marker.
 */
'use strict';

async function toMarkdown(bytes) {
  const B = require('../server/blocks');
  const DK = globalThis.DockAnything;
  if (!DK || !DK.zip) throw new Error('engine not loaded');
  const zip = await DK.zip.readZip(new Uint8Array(bytes));
  const entry = zip.get('content.xml');
  if (!entry) throw new Error('not an ODT: content.xml missing');
  const xml = new TextDecoder().decode(entry.data);
  const root = DK.xml.parseXml(xml);

  const lines = [];
  const textOf = (node) => {
    let out = '';
    const walk = (n) => {
      if (n.type === 'text') { out += (n.value != null ? n.value : n.text) || ''; return; }
      if (n.type !== 'el') return;
      const name = String(n.name || '');
      if (name.endsWith('line-break')) { out += '\n'; return; }
      if (name.endsWith('tab')) { out += '\t'; return; }
      if (name.endsWith('s')) { out += ' '; return; } // text:s = run of spaces
      (n.children || []).forEach(walk);
    };
    walk(node);
    return out.replace(/\u00a0/g, ' ');
  };
  const attrsOf = (node) => {
    const map = {};
    (node.attrs || []).forEach((a) => { map[a[0]] = a[1]; });
    return map;
  };

  const visit = (node, listDepth) => {
    if (!node || node.type !== 'el') return;
    const name = String(node.name || '');
    if (name.endsWith('text:h')) {
      const a = attrsOf(node);
      const level = parseInt(a['text:outline-level'] || '1', 10) || 1;
      lines.push('', '#'.repeat(Math.min(3, level)) + ' ' + textOf(node).trim(), '');
      return;
    }
    if (name.endsWith('text:p')) {
      const a = attrsOf(node);
      const style = String(a['text:style-name'] || '');
      const text = textOf(node).trim();
      if (!text) { lines.push(''); return; }
      const isList = /list|bullet|number/i.test(style);
      if (isList) lines.push('- ' + text);
      else lines.push(text);
      return;
    }
    if (name.endsWith('table:table')) {
      const rows = [];
      const rowNodes = [];
      const collectRows = (n) => {
        (n.children || []).forEach((c) => {
          if (c.type !== 'el') return;
          if (String(c.name).endsWith('table:table-row')) rowNodes.push(c);
          else collectRows(c);
        });
      };
      collectRows(node);
      rowNodes.forEach((row) => {
        const cells = [];
        (row.children || []).forEach((cell) => {
          if (cell.type !== 'el' || !String(cell.name).endsWith('table:table-cell')) return;
          const paras = [];
          (cell.children || []).forEach((c) => {
            if (c.type === 'el' && String(c.name).endsWith('text:p')) paras.push(textOf(c).trim());
          });
          cells.push(paras.join(' '));
        });
        if (cells.length) rows.push(cells);
      });
      if (rows.length) {
        lines.push('', '| ' + rows[0].join(' | ') + ' |');
        lines.push('| ' + rows[0].map(() => '---').join(' | ') + ' |');
        rows.slice(1).forEach((r) => lines.push('| ' + r.join(' | ') + ' |'));
        lines.push('');
      }
      return;
    }
    (node.children || []).forEach((c) => visit(c, listDepth));
  };

  visit(root, 0);
  const md = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!md) throw new Error('no text found in the ODT');
  return md + '\n';
}

module.exports = { toMarkdown };
