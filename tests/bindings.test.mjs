/*
 * Bindings test (Fase 3, ticket #7): `dock bind` + `dock refresh` through
 * the CLI seam — `node bin/dock.js` in a temp dir, real .docx files, real
 * sources. Hermetic: JSON/CSV files live under os.tmpdir(), the URL source
 * is a local http server on 127.0.0.1, commands run through the shell.
 * The URL server runs as its own child process: the test process blocks in
 * spawnSync while the CLI runs, so an in-process server could never answer.
 * Run: node tests/bindings.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DOCK = path.join(ROOT, 'bin', 'dock.js');

// Load the engine for zip inspection of generated files.
for (const f of ['zip.js', 'xml.js', 'docx.js', 'ops.js']) {
  new Function(fs.readFileSync(path.join(ROOT, 'engine', f), 'utf8'))();
}
const DK = globalThis.DockAnything;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-bind-'));
const run = (...args) => spawnSync(process.execPath, [DOCK, ...args], { cwd: tmp, encoding: 'utf8' });
const ok = (res, msg) => {
  assert.equal(res.status, 0, `${msg} — exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  return res.stdout;
};
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(tmp, file))).digest('hex');
const textOf = (file) => ok(run('text', file), `text ${file}`);
const mdOf = (file) => {
  ok(run('export', 'render', file, file.replace(/\.docx$/i, '') + '.md', '--format', 'md'), `export ${file}`);
  return fs.readFileSync(path.join(tmp, file.replace(/\.docx$/i, '') + '.md'), 'utf8');
};
const structureOf = (file) => JSON.parse(ok(run('structure', file, '--json'), `structure ${file}`)).blocks;
const bindingsOf = async (file) => {
  const entries = await DK.zip.readZip(new Uint8Array(fs.readFileSync(path.join(tmp, file))));
  const part = entries.get('dock/bindings.json');
  assert.ok(part, `${file} must carry a dock/bindings.json part`);
  return JSON.parse(new TextDecoder().decode(part.data));
};

const SPEC = {
  title: 'Faktur',
  blocks: [
    { type: 'paragraph', text: 'Belum terisi' },
    { type: 'table', header: ['Item', 'Jumlah'], rows: [['Jasa desain', '100000'], ['Total', '100000']] },
  ],
};

let serverProc;
let baseUrl;
before(() => {
  fs.writeFileSync(path.join(tmp, 'spec.json'), JSON.stringify(SPEC, null, 2));
  fs.writeFileSync(path.join(tmp, 'data.json'), JSON.stringify({ harga: 100000, total: 100000 }, null, 2));
  fs.writeFileSync(path.join(tmp, 'data2.json'), JSON.stringify({ harga: 555000, total: 555000 }, null, 2));
  fs.writeFileSync(path.join(tmp, 'data.csv'), 'Item,Harga\n"Jasa, desain",75000\nKonsultasi,50000\n');
  fs.writeFileSync(path.join(tmp, 'url-server.mjs'), [
    "import http from 'node:http';",
    "const server = http.createServer((req, res) => {",
    "  res.writeHead(200, { 'content-type': 'application/json' });",
    "  res.end(JSON.stringify({ status: 'LUNAS', total: 100000 }));",
    "});",
    "server.listen(0, '127.0.0.1', () => console.log('PORT ' + server.address().port));",
    '',
  ].join('\n'));
  serverProc = spawn(process.execPath, [path.join(tmp, 'url-server.mjs')], { cwd: tmp });
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('url server did not start')), 10000);
    serverProc.stdout.on('data', (d) => {
      buf += String(d);
      const m = /PORT (\d+)/.exec(buf);
      if (m) { clearTimeout(timer); baseUrl = `http://127.0.0.1:${m[1]}`; resolve(); }
    });
    serverProc.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
});
after(() => { if (serverProc) serverProc.kill(); });

const freshDoc = (name) => {
  ok(run('generate', 'spec.json', name), `generate ${name}`);
  return name;
};

test('bind paragraph to JSON file resolves the value and persists the binding', async () => {
  const file = freshDoc('json.docx');
  const para = structureOf(file).find((b) => b.text === 'Belum terisi');
  assert.ok(para, 'placeholder paragraph must exist');
  const out = ok(run('bind', file, para.id, '--json-file', 'data.json', '--path', 'harga'), 'bind json');
  assert.match(out, /bind .* → 100000/);
  assert.match(textOf(file), /100000/);
  assert.doesNotMatch(textOf(file), /Belum terisi/);
  const store = await bindingsOf(file);
  assert.equal(store.version, 1);
  assert.equal(store.bindings.length, 1);
  assert.equal(store.bindings[0].source.kind, 'json');
  assert.equal(store.bindings[0].source.ref, 'data.json');
  assert.equal(store.bindings[0].lastValue, '100000');
  // A refresh in a separate process re-resolves the persisted binding.
  const out2 = ok(run('refresh', file), 'refresh after bind');
  assert.match(out2, /verify: PASS/);
  assert.match(textOf(file), /100000/);
});

test('bind table cell to CSV file (quoted commas parse)', async () => {
  const file = freshDoc('csv.docx');
  const table = structureOf(file).find((b) => b.type === 'table');
  assert.ok(table, 'table must exist');
  // Row 0 is the first data row; its Item contains a comma inside quotes,
  // so a naive split would shift the Harga column.
  const out = ok(run('bind', file, `${table.id}/r1c1`, '--csv-file', 'data.csv', '--row', '0', '--column', 'Harga'), 'bind csv');
  assert.match(out, /bind .* → 75000/);
  assert.match(mdOf(file), /\| Jasa desain \| 75000 \|/);
  const store = await bindingsOf(file);
  assert.equal(store.bindings[0].source.kind, 'csv');
});

test('bind paragraph to URL resolves JSON over HTTP', async () => {
  const file = freshDoc('url.docx');
  const para = structureOf(file).find((b) => b.text === 'Belum terisi');
  const out = ok(run('bind', file, para.id, '--url', `${baseUrl}/status`, '--path', 'status'), 'bind url');
  assert.match(out, /bind .* → LUNAS/);
  assert.match(textOf(file), /LUNAS/);
  const store = await bindingsOf(file);
  assert.equal(store.bindings[0].source.kind, 'url');
});

test('bind paragraph to command output (plain text and JSON with --path)', async () => {
  const file = freshDoc('cmd.docx');
  const para = structureOf(file).find((b) => b.text === 'Belum terisi');
  const out = ok(run('bind', file, para.id, '--command', "printf 'lunas'"), 'bind command text');
  assert.match(out, /bind .* → lunas/);
  assert.match(textOf(file), /lunas/);

  const file2 = freshDoc('cmd2.docx');
  const para2 = structureOf(file2).find((b) => b.text === 'Belum terisi');
  const out2 = ok(run('bind', file2, para2.id, '--command',
    `node -e "console.log(JSON.stringify({total: 42}))"`, '--path', 'total'), 'bind command json');
  assert.match(out2, /bind .* → 42/);
  assert.match(textOf(file2), /42/);
});

test('refresh updates the document when one number in the source changes', async () => {
  const file = freshDoc('refresh.docx');
  const blocks = structureOf(file);
  const para = blocks.find((b) => b.text === 'Belum terisi');
  const table = blocks.find((b) => b.type === 'table');
  ok(run('bind', file, para.id, '--json-file', 'data.json', '--path', 'harga'), 'bind para');
  ok(run('bind', file, `${table.id}/r1c1`, '--json-file', 'data.json', '--path', 'harga'), 'bind row cell');
  ok(run('bind', file, `${table.id}/r2c1`, '--json-file', 'data.json', '--path', 'total'), 'bind total cell');
  // One changed number in the source (harga and total move together).
  fs.writeFileSync(path.join(tmp, 'data.json'), JSON.stringify({ harga: 250000, total: 250000 }, null, 2));
  const out = ok(run('refresh', file), 'refresh');
  assert.match(out, /250000/);
  assert.match(out, /verify: PASS/);
  assert.match(mdOf(file), /\| Jasa desain \| 250000 \|/);
  assert.match(mdOf(file), /\| Total \| 250000 \|/);
});

test('refresh that fails re-verification reports the failing checks and does not write', async () => {
  const file = freshDoc('fail.docx');
  const blocks = structureOf(file);
  const table = blocks.find((b) => b.type === 'table');
  ok(run('bind', file, `${table.id}/r1c1`, '--json-file', 'data.json', '--path', 'harga'), 'bind row cell');
  ok(run('bind', file, `${table.id}/r2c1`, '--json-file', 'data.json', '--path', 'total'), 'bind total cell');
  // Only the row amount changes: the total row no longer equals the row sum.
  fs.writeFileSync(path.join(tmp, 'data.json'), JSON.stringify({ harga: 300000, total: 250000 }, null, 2));
  const before = sha(file);
  const res = run('refresh', file);
  assert.equal(res.status, 1, `refresh must exit 1\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout, /refresh .*FAIL|verify: FAIL/);
  assert.match(res.stdout, /table totals match row sums/);
  assert.match(res.stdout, /\[bukti:/);
  assert.equal(sha(file), before, 'a failed refresh must not write the document');
  assert.match(mdOf(file), /\| Jasa desain \| 250000 \|/);
});

test('bind to a missing source fails without writing', () => {
  const file = freshDoc('missing.docx');
  const para = structureOf(file).find((b) => b.text === 'Belum terisi');
  const before = sha(file);
  const res = run('bind', file, para.id, '--json-file', 'tidak-ada.json', '--path', 'harga');
  assert.equal(res.status, 1, `bind must exit 1\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stderr, /tidak-ada\.json/);
  assert.equal(sha(file), before, 'a failed bind must not write the document');
});

test('refresh with no bindings exits 0', () => {
  const file = freshDoc('nobind.docx');
  const out = ok(run('refresh', file), 'refresh no bindings');
  assert.match(out, /tidak ada binding/);
});

test('orphaned binding fails loudly and does not write', async () => {
  const file = freshDoc('orphan.docx');
  const para = structureOf(file).find((b) => b.text === 'Belum terisi');
  ok(run('bind', file, para.id, '--json-file', 'data.json', '--path', 'harga'), 'bind para');
  ok(run('writer', 'remove', file, para.id), 'remove bound paragraph');
  const before = sha(file);
  const res = run('refresh', file);
  assert.equal(res.status, 1, `refresh must exit 1\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /binding/i);
  assert.equal(sha(file), before, 'an orphaned binding must not write the document');
});

test('re-binding the same target replaces the old binding', async () => {
  const file = freshDoc('rebind.docx');
  const para = structureOf(file).find((b) => b.text === 'Belum terisi');
  ok(run('bind', file, para.id, '--json-file', 'data.json', '--path', 'harga'), 'bind data.json');
  ok(run('bind', file, para.id, '--json-file', 'data2.json', '--path', 'harga'), 're-bind data2.json');
  const store = await bindingsOf(file);
  assert.equal(store.bindings.length, 1, 'one binding per target');
  assert.equal(store.bindings[0].source.ref, 'data2.json');
  assert.match(textOf(file), /555000/);
});

/* ------------------------------------------------------------------ */
/* refresh --all (ticket #21, story 17): every document derived from   */
/* a changed source, not one file at a time                            */
/* ------------------------------------------------------------------ */

const runIn = (dir) => (...args) => spawnSync(process.execPath, [DOCK, ...args],
  { cwd: dir, encoding: 'utf8' });

test('refresh --all updates every bound document in the workspace', () => {
  const dir = path.join(tmp, 'all');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(SPEC, null, 2));
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ harga: 100000, total: 100000 }, null, 2));
  const runAll = runIn(dir);
  const okAll = (res, msg) => {
    assert.equal(res.status, 0, `${msg} — exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    return res.stdout;
  };
  for (const name of ['a.docx', 'b.docx', 'c.docx']) okAll(runAll('generate', 'spec.json', name), `generate ${name}`);
  for (const name of ['a.docx', 'b.docx']) {
    const para = JSON.parse(okAll(runAll('structure', name, '--json'), `structure ${name}`))
      .blocks.find((b) => b.text === 'Belum terisi');
    okAll(runAll('bind', name, para.id, '--json-file', 'data.json', '--path', 'harga'), `bind ${name}`);
  }
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ harga: 250000, total: 250000 }, null, 2));
  const out = okAll(runAll('refresh', '--all', '--json'), 'refresh --all');
  const res = JSON.parse(out);
  assert.equal(res.ok, true, out);
  assert.equal(res.files.length, 3, out);
  const byFile = Object.fromEntries(res.files.map((f) => [f.file, f]));
  assert.equal(byFile['a.docx'].ok, true);
  assert.equal(byFile['b.docx'].ok, true);
  assert.equal(byFile['c.docx'].ok, true, 'a document without bindings is reported, not an error');
  assert.equal(byFile['c.docx'].bindings, 0);
  assert.match(okAll(runAll('text', 'a.docx'), 'text a'), /250000/);
  assert.match(okAll(runAll('text', 'b.docx'), 'text b'), /250000/);
  assert.match(okAll(runAll('text', 'c.docx'), 'text c'), /Belum terisi/);
});

test('refresh --all reports a verify-breaking document without writing it', () => {
  const dir = path.join(tmp, 'all-broken');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ harga: 100000, total: 100000 }, null, 2));
  const runAll = runIn(dir);
  const okAll = (res, msg) => {
    assert.equal(res.status, 0, `${msg} — exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
    return res.stdout;
  };
  const spec = {
    title: 'Faktur',
    blocks: [
      { type: 'table', header: ['Item', 'Jumlah'], rows: [['Jasa', '100000'], ['Total', '100000']] },
    ],
  };
  fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(spec, null, 2));
  okAll(runAll('generate', 'spec.json', 'd.docx'), 'generate d');
  const table = JSON.parse(okAll(runAll('structure', 'd.docx', '--json'), 'structure d'))
    .blocks.find((b) => b.type === 'table');
  okAll(runAll('bind', 'd.docx', `${table.id}/r1c1`, '--json-file', 'data.json', '--path', 'harga'), 'bind d');
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ harga: 250000, total: 100000 }, null, 2));
  const before = sha(path.join('all-broken', 'd.docx'));
  const res = runAll('refresh', '--all', '--json');
  assert.equal(res.status, 1, `refresh --all must exit 1\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.files.length, 1);
  assert.equal(parsed.files[0].ok, false);
  assert.match(JSON.stringify(parsed.files[0].verify), /table totals match row sums/);
  assert.equal(sha(path.join('all-broken', 'd.docx')), before, 'the broken document must not be written');
});
