/*
 * Website (ticket #19) static checks — no browser needed.
 * Verifies the 7 GPT artworks as JPG q82 at the specified sizes, the
 * Hermes layout sections in site/index.html, the English positioning copy,
 * and that docs/ is the rebuilt output of site/ (assets copied through).
 * Run: node tests/site-assets.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SITE = path.join(ROOT, 'site');
const DOCS = path.join(ROOT, 'docs');

/** Read JPEG dimensions from the SOF marker (zero dependencies). */
function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let off = 2;
  while (off < buf.length - 9) {
    if (buf[off] !== 0xff) { off += 1; continue; }
    const marker = buf[off + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      off += 2;
      continue;
    }
    const len = buf.readUInt16BE(off + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
    }
    off += 2 + len;
  }
  return null;
}

function readJpeg(rel) {
  const p = path.join(ROOT, rel);
  assert.ok(fs.existsSync(p), `${rel} exists`);
  const buf = fs.readFileSync(p);
  assert.equal(buf[0], 0xff, `${rel} starts with JPEG SOI`);
  assert.equal(buf[1], 0xd8, `${rel} starts with JPEG SOI`);
  assert.equal(buf[buf.length - 2], 0xff, `${rel} ends with JPEG EOI`);
  assert.equal(buf[buf.length - 1], 0xd9, `${rel} ends with JPEG EOI`);
  return { buf, size: jpegSize(buf), bytes: buf.length };
}

const FEATURES = ['01', '02', '03', '04', '05', '06'];

test('hero art: JPG 1200x1800 in site/assets', () => {
  const { size, bytes } = readJpeg('site/assets/hero-art.jpg');
  assert.deepEqual(size, { width: 1200, height: 1800 });
  assert.ok(bytes < 1024 * 1024, `hero-art.jpg is lightweight (${bytes} bytes)`);
});

for (const n of FEATURES) {
  test(`feature art ${n}: JPG 760x507 in site/assets`, () => {
    const { size, bytes } = readJpeg(`site/assets/feature-${n}.jpg`);
    assert.deepEqual(size, { width: 760, height: 507 });
    assert.ok(bytes < 500 * 1024, `feature-${n}.jpg is lightweight (${bytes} bytes)`);
  });
}

test('platform section: real editor screenshot as a site asset', () => {
  const { size, bytes } = readJpeg('site/assets/editor-ui.jpg');
  assert.ok(size.width >= 1000 && size.height >= 500,
    `editor-ui.jpg is a real screenshot (${size.width}x${size.height})`);
  assert.ok(bytes < 500 * 1024, `editor-ui.jpg is lightweight (${bytes} bytes)`);
});

test('site copy: English positioning, one package, no SuperDoc claim', () => {
  const raw = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  const html = raw.replace(/\s+/g, ' ');
  assert.match(html, /<html lang="en"/);
  assert.match(html, /the Dock way/i);
  assert.match(html, /CLI \+ MCP \+ REST \+ agent kit \+ AI chat \+ embeddable SDK \+ prompt pack/);
  assert.doesNotMatch(html, /SuperDoc/);
  for (const id of ['super doc', 'superdoc']) assert.doesNotMatch(html.toLowerCase(), new RegExp(id));
  // no leftover Indonesian on-screen copy
  for (const s of ['Coba demo', 'Beri bintang', 'Buat apa saja', 'Tiga cara',
    'Yang benar-benar jalan', 'Halaman ini hasil build', 'Dokumen asli, editor asli',
    'Ketik apa pun', 'Pasang di web', 'Agent yang menyunting']) {
    assert.doesNotMatch(html, new RegExp(s), `no Indonesian UI string: ${s}`);
  }
});

test('site layout: hero, features, platform, how-it-works sections with their own art', () => {
  const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  assert.match(html, /<section class="hero">/);
  assert.match(html, /src="assets\/hero-art\.jpg"/);
  assert.match(html, /id="platform"/);
  assert.match(html, /src="assets\/editor-ui\.jpg"/);
  assert.match(html, /id="how"/);
  for (const n of FEATURES) {
    assert.match(html, new RegExp(`src="assets/feature-${n}\\.jpg"`), `feature ${n} art wired in`);
  }
  const cards = [...html.matchAll(/<article class="card">([\s\S]*?)<\/article>/g)];
  assert.equal(cards.length, 6, 'six feature cards');
  for (const [, body] of cards) {
    assert.match(body, /<img[^>]+src="assets\/feature-\d\d\.jpg"/, 'each card has its own art');
    assert.match(body, /<h3>/, 'each card has a title');
    assert.match(body, /<p>/, 'each card has text');
  }
  const stepChunks = html.split('<div class="step">').slice(1);
  assert.equal(stepChunks.length, 3, 'exactly three how-it-works steps');
  for (const chunk of stepChunks) {
    assert.match(chunk, /<img[^>]+src="assets\//, 'each step has art or a screenshot');
  }
  assert.doesNotMatch(html, /art\/hero\.svg/, 'old hero illustration is gone');
});

test('hero layout CSS: two columns on desktop, art below the headline on mobile', () => {
  const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  const css = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
  assert.match(css, /\.hero \.grid\s*\{[^}]*grid-template-columns:\s*1\.06fr\s+\.94fr/);
  // every .art order rule must place the art after the headline (never -1 / above)
  for (const m of css.matchAll(/\.art\s*\{[^}]*order:\s*(-?\d+)/g)) {
    assert.ok(Number(m[1]) >= 1, `.art order is ${m[1]}, never above the headline`);
  }
  assert.match(css, /\.art\s*\{[^}]*order:\s*2/);
});

test('hero grid keeps the page gutter: no flush-to-edge hero at any width', () => {
  const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  const css = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
  const grid = css.match(/\.hero \.grid\s*\{([^}]*)\}/);
  assert.ok(grid, '.hero .grid rule exists');
  const pad = grid[1].match(/padding:\s*([^;]+);/);
  assert.ok(pad, '.hero .grid sets padding');
  // split on spaces outside parens: clamp(52px, 7vw, 96px) is one value
  const parts = [];
  let cur = '', depth = 0;
  for (const ch of pad[1].trim()) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ' ' && depth === 0) { if (cur) { parts.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) parts.push(cur);
  assert.ok(parts.length >= 2, `.hero .grid padding has a horizontal component (${pad[1]})`);
  const horiz = parts[1];
  assert.notEqual(horiz, '0', '.hero .grid horizontal padding is 0 — hero touches the viewport edge');
  assert.match(horiz, /var\(--pad\)/, '.hero .grid horizontal padding is the page gutter');
});

test('touch targets: buttons reach 44px on small screens', () => {
  const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  const css = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
  const mq620 = css.match(/@media \(max-width: 620px\) \{\n([\s\S]*?)\n  \}/);
  assert.ok(mq620, '620px media block exists');
  // min-height, not just padding: .btn sets line-height 14px, so 13px padding
  // alone is only 40px, and .btn.small (8px padding) would beat a padding rule
  // on specificity. min-height covers regular and small buttons alike.
  assert.match(mq620[1], /\.btn\s*\{[^}]*min-height:\s*44px/,
    '.btn gets min-height 44px at 620px (44px touch target, covers .btn.small too)');
});

test('mobile nav: hamburger button toggles the section nav', () => {
  const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  assert.match(html, /<button[^>]*class="nav-toggle"[^>]*>/);
  assert.match(html, /aria-controls="site-nav"/);
  assert.match(html, /<nav[^>]*id="site-nav"/);
  assert.match(html, /navToggle\.addEventListener\('click'/);
  assert.match(html, /classList\.toggle\('open'\)/);
});

test('mobile nav CSS: hamburger replaces the link row at 1120px, dropdown panel when open', () => {
  const html = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  const css = (html.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
  assert.match(css, /\.nav-toggle\s*\{[^}]*display:\s*none/);
  const mq1120 = css.match(/@media \(max-width: 1120px\) \{\n([\s\S]*?)\n  \}/);
  assert.ok(mq1120, '1120px media block exists');
  assert.match(mq1120[1], /\.nav-toggle\s*\{[^}]*display:\s*inline-flex/);
  assert.match(mq1120[1], /\.nav nav\s*\{[^}]*display:\s*none/);
  assert.match(css, /\.nav\.open nav\s*\{[^}]*display:\s*flex/);
  assert.match(css, /\.nav\.open nav\s*\{[^}]*position:\s*absolute/);
});

test('docs/ is rebuilt from site/: assets copied through with identical bytes', () => {
  const built = fs.readFileSync(path.join(DOCS, 'index.html'), 'utf8');
  assert.match(built, /src="assets\/hero-art\.jpg"/);
  assert.match(built, /id="platform"/);
  assert.match(built, /id="how"/);
  for (const f of ['hero-art.jpg', 'editor-ui.jpg', ...FEATURES.map((n) => `feature-${n}.jpg`)]) {
    const src = fs.readFileSync(path.join(SITE, 'assets', f));
    const dst = path.join(DOCS, 'assets', f);
    assert.ok(fs.existsSync(dst), `docs/assets/${f} exists`);
    assert.ok(fs.readFileSync(dst).equals(src), `docs/assets/${f} matches site/assets/${f}`);
  }
});
