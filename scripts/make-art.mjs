#!/usr/bin/env node
/*
 * Generates the hero line-art (site/art/hero.svg).
 * Vector, white-on-transparent, engraving-style: document seal inside orbital
 * rings with ticks, feather wings and constellation marks.
 *
 * Run: node scripts/make-art.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT_DIR = path.join(ROOT, 'site', 'art');
const C = 320; // centre
const R = (n) => Math.round(n * 100) / 100;
const pt = (a, r) => [R(C + Math.cos(a) * r), R(C + Math.sin(a) * r)];
const DEG = Math.PI / 180;

const parts = [];

// seeded pseudo-random so the art is stable between builds
let seed = 42;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

// --- outer tick ring -------------------------------------------------------
let ticks = '';
for (let i = 0; i < 180; i++) {
  const a = (i / 180) * Math.PI * 2;
  const long = i % 15 === 0;
  const r1 = long ? 276 : 288;
  const [x1, y1] = pt(a, r1);
  const [x2, y2] = pt(a, 300);
  ticks += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke-opacity="${long ? 0.62 : 0.22}"/>`;
}
parts.push(`<g class="ring-ticks" stroke-width="${1}">${ticks}</g>`);

// --- rings ---------------------------------------------------------------
parts.push(`<circle class="spin-slow" cx="${C}" cy="${C}" r="300" stroke-opacity=".16"/>`);
parts.push(`<circle class="spin-rev dash-draw" cx="${C}" cy="${C}" r="252" stroke-opacity=".4" stroke-dasharray="2 10"/>`);
parts.push(`<circle class="pulse-ring" cx="${C}" cy="${C}" r="214" stroke-opacity=".3"/>`);
parts.push(`<circle class="spin-slow" cx="${C}" cy="${C}" r="168" stroke-opacity=".22" stroke-dasharray="26 14 3 14"/>`);

// --- feather wings -------------------------------------------------------
for (const side of [-1, 1]) {
  let wing = '';
  for (let i = 0; i < 11; i++) {
    const a0 = -62 * DEG + i * 5.4 * DEG;
    const sweep = (78 + i * 6) * DEG;
    const r0 = 96 + i * 3;
    const r1 = 210 + i * 10;
    const [x1, y1] = pt(Math.PI / 2 + a0, r0);
    const [x2, y2] = pt(Math.PI / 2 + a0, r1);
    const cx1 = C + side * (60 + i * 9);
    const cy1 = C - 150 - i * 6;
    wing += `<path d="M${x1} ${y1} Q${R(cx1)} ${R(cy1)} ${x2} ${y2}" stroke-opacity="${R(0.5 - i * 0.026)}"/>`;
  }
  parts.push(`<g class="wing" stroke-width="1.1">${wing}</g>`);
}

// --- eight arms with diamond nodes ---------------------------------------
let arms = '';
for (let i = 0; i < 8; i++) {
  const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
  const [x1, y1] = pt(a, 122);
  const [x2, y2] = pt(a, 236);
  const mx = R((x1 + x2) / 2 + Math.cos(a + Math.PI / 2) * 26);
  const my = R((y1 + y2) / 2 + Math.sin(a + Math.PI / 2) * 26);
  const [nx, ny] = pt(a, 244);
  arms += `<path d="M${x1} ${y1} Q${mx} ${my} ${x2} ${y2}" stroke-opacity=".55"/>` +
    `<path d="M${nx} ${R(ny - 5)} L${R(nx + 5)} ${ny} L${nx} ${R(ny + 5)} L${R(nx - 5)} ${ny} Z" stroke-opacity=".8" fill="#E00000"/>`;
}
parts.push(`<g class="arms" stroke-width="1.2">${arms}</g>`);

// --- central document ----------------------------------------------------
parts.push(`<g class="sheet" stroke-width="1.8" stroke-opacity=".96">
  <path d="M246 176 h104 l44 44 v196 a10 10 0 0 1 -10 10 h-138 a10 10 0 0 1 -10 -10 v-230 a10 10 0 0 1 10 -10 z"/>
  <path d="M350 176 v44 h44" stroke-opacity=".85"/>
  <path d="M266 250 h108 M266 274 h108 M266 298 h78 M266 322 h96 M266 346 h64 M266 370 h92" stroke-opacity=".5"/>
</g>`);

// seal
parts.push(`<g class="seal" stroke-width="1.4">
  <circle cx="320" cy="404" r="19" stroke-opacity=".85"/>
  <path d="M312 404 l6 7 12 -15" stroke-opacity=".95"/>
</g>`);

// --- constellation -------------------------------------------------------
let stars = '';
for (let i = 0; i < 14; i++) {
  const a = rnd() * Math.PI * 2;
  const r = 120 + rnd() * 150;
  const [x, y] = pt(a, r);
  stars += `<circle class="twinkle" cx="${x}" cy="${y}" r="${R(1.2 + rnd() * 1.6)}" fill="#F2F2F2" stroke="none" style="animation-delay:${R(rnd() * 4)}s"/>`;
}
parts.push(`<g class="stars" stroke="none">${stars}</g>`);

// cardinal crosshairs
let cross = '';
for (const a of [0, 90, 180, 270]) {
  const [x1, y1] = pt(a * DEG, 306);
  const [x2, y2] = pt(a * DEG, 318);
  cross += `<path d="M${x1} ${y1} L${x2} ${y2}" stroke-opacity=".7"/>`;
}
parts.push(`<g stroke-width="1.4">${cross}</g>`);

const style = `<style>
  .spin-slow{transform-box:fill-box;transform-origin:center;animation:dk-spin 90s linear infinite}
  .spin-rev{transform-box:fill-box;transform-origin:center;animation:dk-spin 64s linear infinite reverse}
  .dash-draw{animation:dk-dash 16s linear infinite}
  .pulse-ring{transform-box:fill-box;transform-origin:center;animation:dk-pulse 7s ease-in-out infinite}
  .twinkle{animation:dk-tw 4.2s ease-in-out infinite}
  @keyframes dk-spin{to{transform:rotate(360deg)}}
  @keyframes dk-dash{to{stroke-dashoffset:-240}}
  @keyframes dk-pulse{0%,100%{opacity:.4}50%{opacity:.95}}
  @keyframes dk-tw{0%,100%{opacity:.18}50%{opacity:.92}}
  @media (prefers-reduced-motion: reduce){*{animation:none!important}}
</style>`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640" fill="none" stroke="#F2F2F2" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Ilustrasi dokumen di dalam cincin orbit">
${style}
${parts.join('\n')}
</svg>
`;

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'hero.svg'), svg);
console.log(`site/art/hero.svg — ${svg.length} bytes, ${parts.length} layers`);