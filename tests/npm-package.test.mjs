/*
 * npm package test: the published tarball must contain everything `dock`
 * needs at runtime — and nothing it doesn't.
 *
 * Seam: the file list `npm pack --dry-run --json` reports for this package.
 * The expected set is computed from the repo itself (filesystem walk +
 * the static files the server/CLI read), never from package.json's `files`
 * list — so the test fails when a runtime file is dropped from packaging.
 *
 * Run: node tests/npm-package.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// All files under `dir`, relative to ROOT, forward slashes.
function walkFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(ROOT, p).split(path.sep).join('/'));
    }
  };
  walk(path.join(ROOT, dir));
  return out;
}

// The tarball file list, computed once per run.
let packed = null;
function packFiles() {
  if (packed) return packed;
  const raw = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const parsed = JSON.parse(raw);
  // Shape: [{ id, name, version, ..., files: [{ path, size, mode }] }]
  const entry = Array.isArray(parsed) ? parsed[0] : parsed;
  const list = entry.files || [];
  packed = new Set(list.map((f) => String(f.path).replace(/^package\//, '')));
  return packed;
}

function missing(files) {
  const set = packFiles();
  return files.filter((f) => !set.has(f));
}

function present(files) {
  const set = packFiles();
  return files.filter((f) => set.has(f));
}

// ---------------------------------------------------------------------------
// 1. Every runtime JS file ships
// ---------------------------------------------------------------------------

test('tarball contains every runtime JS file', () => {
  const jsDirs = ['bin', 'engine', 'server', 'lib', 'editor', 'scripts'];
  const jsFiles = jsDirs.flatMap((d) => walkFiles(d)).filter((f) => f.endsWith('.js') || f.endsWith('.cjs') || f.endsWith('.mjs'));
  assert.ok(jsFiles.length > 20, `expected many runtime JS files, found ${jsFiles.length}`);
  const gone = missing(jsFiles);
  assert.deepEqual(gone, [], `runtime JS files missing from tarball: ${gone.join(', ')}`);
});

// ---------------------------------------------------------------------------
// 2. Every static file the server and CLI read at runtime ships
// ---------------------------------------------------------------------------

test('tarball contains every static file read at runtime', () => {
  // server/http.js serves / and /doc from demo/, /dock-anything.embed.js
  // from dist/; bin/dock.js `build` reads site/ via scripts/build-site.cjs;
  // server/api.js + bin/dock.js read prompts/.
  const required = [
    'demo/index.html',
    'demo/sample.docx',
    'dist/dock-anything.embed.js',
    ...walkFiles('site'),
    ...walkFiles('prompts'),
    'README.md',
    'LICENSE',
    'CHANGELOG.md',
    'package.json',
    'install.sh',
    'Dockerfile',
  ];
  const gone = missing(required);
  assert.deepEqual(gone, [], `static runtime files missing from tarball: ${gone.join(', ')}`);
});

// ---------------------------------------------------------------------------
// 3. Dev-only and junk files stay out
// ---------------------------------------------------------------------------

test('tarball excludes dev-only and junk files', () => {
  const set = packFiles();
  const bad = [...set].filter((f) =>
    f.startsWith('tests/') ||
    f.startsWith('docs/') ||
    f.startsWith('specs/') ||
    f.startsWith('.github/') ||
    f.startsWith('server/saved/') ||
    f.endsWith('.tgz') ||
    f === 'AGENTS.md' ||
    f === 'ROADMAP.md' ||
    f === 'GLOSSARY.md' ||
    f === '.gitignore' ||
    f === '.npmignore');
  assert.deepEqual(bad, [], `files that must not ship: ${bad.join(', ')}`);
});

// ---------------------------------------------------------------------------
// 4. Publish metadata is complete
// ---------------------------------------------------------------------------

test('package.json publish metadata is complete', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'dock-anything');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'version must be semver');
  assert.ok(pkg.description && pkg.description.length > 10, 'description required');
  assert.equal(pkg.license, 'MIT');
  assert.ok(pkg.repository && pkg.repository.url.includes('github.com/Maftuuh1922/dock-anything'), 'repository URL required');
  assert.equal(pkg.bin && pkg.bin.dock, 'bin/dock.js');
  assert.ok(pkg.bin && pkg.bin['dock-anything'] === 'bin/dock.js', 'dock-anything bin alias required');
  assert.ok(pkg.engines && /18/.test(pkg.engines.node), 'engines.node must require Node 18+');
  assert.ok(Array.isArray(pkg.keywords) && pkg.keywords.includes('docx'), 'keywords required');
  assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, 'files list required');
});
