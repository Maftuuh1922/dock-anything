/*
 * Site build: site/index.html → <out>/index.html with version/asset stamping.
 * Zero dependencies. Used by `npm run build` and `dock build`.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function kb(bytes) {
  return Math.round(bytes / 1024);
}

async function buildSite(outDir) {
  const out = path.resolve(outDir || path.join(ROOT, 'docs'));
  fs.mkdirSync(out, { recursive: true });

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  let html = fs.readFileSync(path.join(ROOT, 'site', 'index.html'), 'utf8');

  const engineBytes = ['zip.js', 'xml.js', 'docx.js', 'ops.js']
    .map((f) => fs.statSync(path.join(ROOT, 'engine', f)).size)
    .reduce((a, b) => a + b, 0);

  html = html
    .replace(/\{\{VERSION\}\}/g, pkg.version)
    .replace(/\{\{ENGINE_KB\}\}/g, String(kb(engineBytes)));

  const index = path.join(out, 'index.html');
  fs.writeFileSync(index, html);

  const assets = [];
  const copy = (from, name) => {
    if (!fs.existsSync(from)) return;
    const dest = path.join(out, name);
    if (path.resolve(from) === path.resolve(dest)) { assets.push(name); return; }
    fs.copyFileSync(from, dest);
    assets.push(name);
  };

  copy(path.join(ROOT, 'demo', 'sample.docx'), 'sample.docx');

  // ship the engine + editor inside the built page so Pages (and any static host)
  // can serve it from one folder
  const engineOut = path.join(out, 'engine');
  fs.mkdirSync(engineOut, { recursive: true });
  for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js', 'pdf-writer.js', 'doc-api.js']) {
    fs.copyFileSync(path.join(ROOT, 'engine', f), path.join(engineOut, f));
    assets.push('engine/' + f);
  }
  const artDir = path.join(ROOT, 'site', 'art');
  if (fs.existsSync(artDir)) {
    const artOut = path.join(out, 'art');
    fs.mkdirSync(artOut, { recursive: true });
    for (const f of fs.readdirSync(artDir)) {
      fs.copyFileSync(path.join(artDir, f), path.join(artOut, f));
      assets.push('art/' + f);
    }
  }

  // GPT artwork + real editor screenshot (ticket #19)
  const assetsDir = path.join(ROOT, 'site', 'assets');
  if (fs.existsSync(assetsDir)) {
    const assetsOut = path.join(out, 'assets');
    fs.mkdirSync(assetsOut, { recursive: true });
    for (const f of fs.readdirSync(assetsDir)) {
      fs.copyFileSync(path.join(assetsDir, f), path.join(assetsOut, f));
      assets.push('assets/' + f);
    }
  }

  const fontsOut = path.join(out, 'fonts');
  fs.mkdirSync(fontsOut, { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'site', 'fonts'))) {
    fs.copyFileSync(path.join(ROOT, 'site', 'fonts', f), path.join(fontsOut, f));
    assets.push('fonts/' + f);
  }

  const editorOut = path.join(out, 'editor');
  fs.mkdirSync(editorOut, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'site', 'maker.js'), path.join(out, 'maker.js'));
  assets.push('maker.js');

  fs.copyFileSync(path.join(ROOT, 'editor', 'dock-anything.js'),
    path.join(editorOut, 'dock-anything.js'));
  assets.push('editor/dock-anything.js');

  // Ship the zero-server standalone playground (works on GitHub Pages or file://)
  const standaloneBundle = path.join(ROOT, 'dist', 'dock-anything.standalone.js');
  if (fs.existsSync(standaloneBundle)) {
    fs.copyFileSync(standaloneBundle, path.join(out, 'dock-anything.standalone.js'));
    assets.push('dock-anything.standalone.js');
  }
  const standaloneHtml = path.join(ROOT, 'demo', 'standalone.html');
  if (fs.existsSync(standaloneHtml)) {
    const pgHtml = fs.readFileSync(standaloneHtml, 'utf8')
      .replace(/src="\/dock-anything\.standalone\.js"/g, 'src="./dock-anything.standalone.js"');
    fs.writeFileSync(path.join(out, 'playground.html'), pgHtml, 'utf8');
    assets.push('playground.html');
  }

  // hero image: prefer the clean visual capture, else the existing docs copy
  const shotSources = [
    path.join(out, 'screenshot.png'),
    path.join(ROOT, 'tests', 'visual-home.png'),
    path.join(ROOT, 'tests', 'e2e-screenshot.png'),
  ];
  const shot = shotSources.find((p) => fs.existsSync(p));
  if (shot) copy(shot, 'screenshot.png');
  else assets.push('screenshot.png (missing)');

  return { index, bytes: html.length, assets, out };
}

module.exports = { buildSite };

if (require.main === module) {
  buildSite(process.argv[2]).then((r) => {
    console.log(`built ${path.relative(process.cwd(), r.index)} (${r.bytes} bytes)`);
    console.log(`assets: ${r.assets.join(', ')}`);
  }).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}