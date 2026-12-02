#!/usr/bin/env node
/*
 * Build the embed bundle: editor/embed.js -> dist/dock-anything.embed.js.
 *
 * The embed source is already a single zero-dependency file, so "building"
 * is a copy with a banner plus the package version injected — no bundler,
 * no transpilation. The built file is committed (like the rest of dist/)
 * so a static host can serve it straight from a checkout.
 *
 * Run: node scripts/build-embed.cjs   (or: npm run build:embed)
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'editor', 'embed.js');
const OUT = path.join(ROOT, 'dist', 'dock-anything.embed.js');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
let src = fs.readFileSync(SRC, 'utf8');
if (!/var VERSION = '[^']+';/.test(src)) {
  throw new Error('editor/embed.js: VERSION line not found — refusing to build');
}
src = src.replace(/var VERSION = '[^']+';/, "var VERSION = '" + pkg.version + "';");

const banner =
  '/*! DockAnything embed v' + pkg.version + ' — one-line editor for your SaaS.\n' +
  ' *  <script src="<your-server>/dock-anything.embed.js"></script>\n' +
  ' *  <dock-anything-editor api="<your-server>" file="kontrak.docx"></dock-anything-editor>\n' +
  ' *  Docs: docs/embed.md — built by scripts/build-embed.cjs from editor/embed.js.\n' +
  ' */\n';

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, banner + src);
console.log('embed bundle: ' + path.relative(ROOT, OUT) + ' (' + Buffer.byteLength(banner + src) + ' bytes, v' + pkg.version + ')');
