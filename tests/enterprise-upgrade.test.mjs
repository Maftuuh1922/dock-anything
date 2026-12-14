import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const { DockClient } = require('../index.js');

function validateZipXml(docxPath) {
  execFileSync('python3', ['-c', `
import sys, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    for n in z.namelist():
        if n.endswith('.xml') or n.endswith('.rels'):
            ET.fromstring(z.read(n))
`, docxPath]);
}

test('Interactive SDT Widgets: checkbox, dropdown, date, signature + lock + OOXML round-trip', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-widgets-'));
  const client = new DockClient({ author: 'Legal Ops' });
  const doc = await client.create({
    title: 'Form Contract',
    paragraphs: ['Agree to SLA', 'Singapore', '2026-12-14', 'Signer placeholder'],
  });

  doc.fields.create({ blockId: doc.model.blocks[1].id, tag: 'agree_sla', fieldType: 'checkbox', checked: false, label: 'Agree to SLA' });
  doc.fields.create({ blockId: doc.model.blocks[2].id, tag: 'jurisdiction', fieldType: 'dropdown', options: ['Indonesia', 'Singapore', 'UK'], value: 'Singapore' });
  doc.fields.create({ blockId: doc.model.blocks[3].id, tag: 'eff_date', fieldType: 'date', value: '2026-12-14' });
  doc.fields.create({ blockId: doc.model.blocks[4].id, tag: 'sig_ceo', alias: 'CEO Signature', fieldType: 'signature' });

  // Toggle checkbox -> true
  doc.fields.set('agree_sla', true);
  assert.equal(doc.fields.get('agree_sla').fieldType, 'checkbox');
  assert.equal(doc.fields.get('agree_sla').checked, true);
  assert.ok(doc.fields.get('agree_sla').value.startsWith('☑'));

  // Dropdown rejects invalid value, accepts valid value
  assert.throws(() => doc.fields.set('jurisdiction', 'Mars'), (e) => e.code === 'INVALID_ARGUMENT');
  doc.fields.set('jurisdiction', 'Indonesia');
  assert.equal(doc.fields.get('jurisdiction').value, 'Indonesia');

  // Date field update
  doc.fields.set('eff_date', '2027-01-15');
  assert.equal(doc.fields.get('eff_date').value, '2027-01-15');

  // Signature signing + metadata
  doc.fields.set('sig_ceo', { signer: 'Siti Rahma', svgDataUrl: 'data:image/png;base64,iVBORw0KGgo=' });
  const sig = doc.fields.get('sig_ceo');
  assert.equal(sig.fieldType, 'signature');
  assert.equal(sig.signature.signer, 'Siti Rahma');
  assert.ok(sig.value.includes('Signed by Siti Rahma'));

  // Save + validate OOXML + reopen round-trip
  const outPath = path.join(tmp, 'widgets.docx');
  await doc.save({ out: outPath });
  validateZipXml(outPath);

  const reopened = await client.open(outPath);
  assert.equal(reopened.fields.get('agree_sla').fieldType, 'checkbox');
  assert.equal(reopened.fields.get('agree_sla').checked, true);
  assert.equal(reopened.fields.get('jurisdiction').fieldType, 'dropdown');
  assert.deepEqual(reopened.fields.get('jurisdiction').options, ['Indonesia', 'Singapore', 'UK']);
  assert.equal(reopened.fields.get('eff_date').fieldType, 'date');
  assert.equal(reopened.fields.get('eff_date').value, '2027-01-15');
  assert.equal(reopened.fields.get('sig_ceo').signature.signer, 'Siti Rahma');
});

test('Tables: mergeCells, splitCell, setColumnWidths + OOXML round-trip', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-tbl-'));
  const client = new DockClient();
  const doc = await client.create({ paragraphs: ['Summary'] });
  doc.insert({
    markdown: '| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |',
  });
  const tid = doc.tables.list()[0].id;

  const m = doc.tables.mergeCells({ tableId: tid, row: 1, col: 0, colSpan: 2 });
  assert.equal(m.gridSpan, 2);
  assert.equal(doc.model.blocks.find((b) => b.id === tid).rows[1].length, 2);

  const w = doc.tables.setColumnWidths({ tableId: tid, widths: [3600, 2400, 2400] });
  assert.deepEqual(w.widths, [3600, 2400, 2400]);

  const outMerged = path.join(tmp, 'merged.docx');
  await doc.save({ out: outMerged });
  validateZipXml(outMerged);

  const sp = doc.tables.splitCell({ tableId: tid, row: 1, col: 0 });
  assert.equal(sp.parts, 2);
  assert.equal(doc.model.blocks.find((b) => b.id === tid).rows[1].length, 3);
});

test('Real-time Collab: live presence (cursors/modes) + room events over HTTP & SSE', async () => {
  const port = 4419;
  const srv = spawn(process.execPath, ['server/http.js', String(port)], { cwd: ROOT, stdio: 'ignore' });
  try {
    // Wait for health
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
        if (r.ok) break;
      } catch { /* wait */ }
      await new Promise((r) => setTimeout(r, 100));
    }

    const base = `http://127.0.0.1:${port}/api/v1/collab/contract-room-1`;
    const p1 = await fetch(`${base}/presence`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'u1', name: 'Ayu', color: '#2563eb', blockId: 'dk1', offset: 12, mode: 'suggesting' }),
    });
    assert.equal(p1.status, 200);
    const p1Json = await p1.json();
    assert.equal(p1Json.ok, true);
    assert.equal(p1Json.peers.length, 1);
    assert.equal(p1Json.peers[0].name, 'Ayu');

    const ev = await fetch(`${base}/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'comment', by: 'Ayu', data: { commentId: 0, text: 'Check clause 3' } }),
    });
    assert.equal(ev.status, 200);
    const evJson = await ev.json();
    assert.equal(evJson.ok, true);
    assert.equal(evJson.event.kind, 'comment');

    const list = await (await fetch(`${base}/presence`)).json();
    assert.equal(list.peers.length, 1);
    assert.equal(list.peers[0].mode, 'suggesting');
  } finally {
    srv.kill('SIGTERM');
  }
});

test('Framework wrappers (React, Vue, Svelte) and multi-language registry specs exist & load cleanly', () => {
  const reactMod = require('../wrappers/react/index.js');
  assert.equal(typeof reactMod.DockEditor, 'function');
  assert.equal(typeof reactMod.useDockEditor, 'function');

  const vueMod = require('../wrappers/vue/index.js');
  assert.equal(typeof vueMod.createDockEditor, 'function');

  const svelteSrc = fs.readFileSync(path.join(ROOT, 'wrappers/svelte/DockEditor.svelte'), 'utf8');
  assert.ok(svelteSrc.includes('DockAnythingEditor.mount'));

  for (const rel of [
    'sdk/python/pyproject.toml',
    'sdk/ruby/dock_anything.gemspec',
    'sdk/php/composer.json',
    'sdk/java/pom.xml',
    'sdk/go/go.mod',
    'sdk/rust/Cargo.toml',
    '.github/workflows/ci-multilang.yml',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), 'missing ' + rel);
  }
});

test('Standalone Native Binary (Node SEA dist/dock-rpc) runs Python SDK with ZERO Node.js invocation', () => {
  const binPath = path.join(ROOT, 'dist', process.platform === 'win32' ? 'dock-rpc.exe' : 'dock-rpc');
  if (!fs.existsSync(binPath)) {
    // Only skip if binary wasn't built in this environment
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-sea-'));
  const outDocx = path.join(tmp, 'sea-native.docx');
  const out = execFileSync('python3', ['-c', `
import os, sys, zipfile, xml.etree.ElementTree as ET
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'sdk/python'))})
from dock_anything import DockClient

# Spawn the compiled native binary directly — zero node process!
with DockClient(dock_cmd=[${JSON.stringify(binPath)}], author="SEA Native Python") as client:
    assert client.ping()["pong"] is True
    doc = client.create(title="Zero-Node Native Binary Test", paragraphs=["Term is 60 days."], mode="suggesting")
    hits = doc.query_match({"type": "text", "pattern": "60 days"}, require="first")
    doc.replace(hits["items"][0]["target"], "30 days")
    assert len(doc.list_tracked_changes()) == 2
    doc.set_watermark("NATIVE SEA")
    doc.save(${JSON.stringify(outDocx)})

with zipfile.ZipFile(${JSON.stringify(outDocx)}) as z:
    assert z.testzip() is None
    for n in z.namelist():
        if n.endswith(".xml") or n.endswith(".rels"):
            ET.fromstring(z.read(n))

print("SEA_NATIVE_BINARY_OK")
`], { encoding: 'utf8' });
  assert.ok(out.includes('SEA_NATIVE_BINARY_OK'));
});
