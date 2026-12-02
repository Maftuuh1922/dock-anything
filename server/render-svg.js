#!/usr/bin/env node
/*
 * SVG export: the same HTML render, wrapped in an <svg><foreignObject>.
 * Text stays text (selectable, searchable) instead of becoming pixels, and the
 * wrapper is a single self-contained file any vector tool can open.
 */
'use strict';

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * @param {string} html full HTML document from the block renderer
 * @param {{width?:number,height?:number,title?:string}} opts page size in px
 */
function htmlToSvg(html, opts = {}) {
  const width = opts.width || 794;   // A4 at 96 dpi
  const height = opts.height || 1123;
  const title = opts.title || 'document';
  // Keep body markup only; the wrapper supplies the document element.
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(String(html));
  const inner = bodyMatch ? bodyMatch[1] : String(html);
  const styleMatch = /<style[^>]*>([\s\S]*?)<\/style>/i.exec(String(html));
  const css = styleMatch ? styleMatch[1] : '';

  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xhtml="http://www.w3.org/1999/xhtml" ` +
    `width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">\n` +
    `<title>${escapeXml(title)}</title>\n` +
    `<rect width="100%" height="100%" fill="#ffffff"/>\n` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">\n` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;min-height:${height}px;background:#fff">` +
    (css ? `<style>${css}</style>` : '') +
    inner +
    '</div>\n</foreignObject>\n</svg>\n';
}

module.exports = { htmlToSvg };
