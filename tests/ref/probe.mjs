/* Probe hermes-agent.nousresearch.com computed styles + full-page screenshot */
import { chromium } from '/data/home/flower-web/node_modules/playwright-core/index.mjs';

const b = await chromium.launch({
  executablePath: '/data/home/.hermes/tools/chromium-1208/chrome-linux64/chrome',
  headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const pg = await b.newPage({ viewport: { width: 1440, height: 900 } });
await pg.goto('https://hermes-agent.nousresearch.com/', { waitUntil: 'load', timeout: 60000 });
await pg.waitForTimeout(3500);
const info = await pg.evaluate(() => {
  const pick = (el) => {
    if (!el) return null;
    const s = getComputedStyle(el);
    return {
      tag: el.tagName, cls: String(el.className || '').slice(0, 48),
      bg: s.backgroundColor, color: s.color,
      font: s.fontFamily.slice(0, 40), size: s.fontSize, weight: s.fontWeight,
      ls: s.letterSpacing, lh: s.lineHeight, radius: s.borderRadius,
      border: s.borderTopWidth + ' ' + s.borderTopColor,
      pad: s.paddingTop + ' ' + s.paddingLeft,
    };
  };
  const secs = Array.from(document.querySelectorAll('section')).slice(0, 10).map(pick);
  const divs = Array.from(document.querySelectorAll('main > div, main > section > div'))
    .slice(0, 6).map(pick);
  return {
    body: pick(document.body),
    h1: pick(document.querySelector('h1')),
    h2: pick(document.querySelector('h2')),
    nav: pick(document.querySelector('header') || document.querySelector('nav')),
    btn: pick(document.querySelector('a[href*="install"]')),
    secs, divs,
    scrollH: document.body.scrollHeight,
    fonts: Array.from(document.querySelectorAll('link[rel=stylesheet]')).map((l) => l.href).slice(0, 5),
  };
});
console.log(JSON.stringify(info, null, 1).slice(0, 4000));
await pg.screenshot({ path: '/data/home/dock-anything/tests/ref/hermes-full.png', fullPage: true });
await b.close();