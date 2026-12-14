#!/usr/bin/env node
/*
 * Build the zero-server standalone browser bundle:
 *   engine/{zip,xml,docx,ops,doc-api}.js + editor/dock-anything.js + editor/embed.js
 *   -> dist/dock-anything.standalone.js
 *
 * Drop ONE <script src="dock-anything.standalone.js"></script> into any HTML,
 * React, Vue, Svelte, Laravel, Django, Rails, Go, or Java page — zero backend,
 * zero Docker container, zero bundler, zero npm dependencies.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const PARTS = [
  'engine/zip.js',
  'engine/xml.js',
  'engine/docx.js',
  'engine/ops.js',
  'engine/pdf-writer.js',
  'engine/doc-api.js',
  'editor/dock-anything.js',
  'editor/embed.js',
];

const chunks = PARTS.map((rel) => {
  let src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  if (rel === 'editor/embed.js') {
    src = src.replace(/var VERSION = '[^']+';/, "var VERSION = '" + pkg.version + "';");
  }
  return '/* --- ' + rel + ' --- */\n' + src + '\n';
});

const banner =
  '/*! DockAnything Standalone v' + pkg.version + ' — Zero-Dependency, Container-Free Browser DOCX Editor & Document API (MIT)\n' +
  ' *  Usage: <script src="dock-anything.standalone.js"></script>\n' +
  ' *         <dock-anything-editor standalone theme="modern" mode="editing"></dock-anything-editor>\n' +
  ' */\n';

const outPath = path.join(ROOT, 'dist', 'dock-anything.standalone.js');
const content = banner + chunks.join('\n');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, content);

const rawBytes = Buffer.byteLength(content);
const gzBytes = zlib.gzipSync(Buffer.from(content)).length;
console.log(
  'standalone bundle: ' + path.relative(ROOT, outPath) +
  ' (' + (rawBytes / 1024).toFixed(1) + ' KB raw, ' + (gzBytes / 1024).toFixed(1) + ' KB gzip, v' + pkg.version + ')'
);
