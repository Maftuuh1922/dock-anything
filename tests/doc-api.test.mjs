/*
 * Canonical Document API + Headless Node SDK + Agent Toolkit tests.
 * Verifies Query -> Target -> Mutate -> Receipt, modes, per-change tracked
 * changes, threaded comments, SDT content controls, tables, bookmarks,
 * watermarks, redline compare, mutation plans, history groups, and round-trip
 * OOXML ZIP + XML validity.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import sdk, { DockClient, createAgentToolkit } from '../index.mjs';

const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-api-'));

function validateZipXmlPython(filePath) {
  const py = `
import zipfile, xml.etree.ElementTree as ET, sys
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    names = z.namelist()
    assert 'word/document.xml' in names
    for n in names:
        if n.endswith('.xml') or n.endswith('.rels'):
            ET.fromstring(z.read(n))
print(len(names))
`;
  const out = execFileSync('python3', ['-c', py, filePath], { encoding: 'utf8' });
  assert.ok(Number(out.trim()) >= 4, 'valid OOXML zip entries');
}

test('Query -> Target -> Mutate -> Receipt + stale target protection', async () => {
  const client = new DockClient({ user: { name: 'Legal AI' } });
  const doc = await client.create({
    title: 'Master Services Agreement',
    paragraphs: [
      'Payment terms are Net 60 days from invoice receipt.',
      'Governing law is the Republic of Indonesia.',
    ],
  });

  const q1 = doc.query.match({ select: { type: 'text', pattern: 'Net 60 days' }, require: 'single' });
  assert.equal(q1.count, 1);
  const target = q1.items[0].target;
  assert.equal(target.revision, 1);

  const receipt = doc.replace({ target, text: 'Net 30 days', changeMode: 'tracked' });
  assert.equal(receipt.ok, true);
  assert.equal(receipt.status, 'applied');
  assert.equal(receipt.operation, 'replace');
  assert.equal(receipt.previousRevision, 1);
  assert.equal(receipt.revision, 2);
  assert.equal(receipt.changeMode, 'tracked');

  // Reusing stale target from revision 1 must be rejected cleanly
  assert.throws(() => {
    doc.replace({ target, text: 'Net 15 days' });
  }, (e) => e.code === 'STALE_TARGET');

  await client.dispose();
});

test('Document modes: editing, suggesting (auto-tracked), viewing (read-only)', async () => {
  const client = new DockClient({ author: 'Reviewer' });
  const doc = await client.create({ paragraphs: ['Initial clause alpha.'] });

  doc.setMode('suggesting');
  const q = doc.query.match({ select: { type: 'text', pattern: 'alpha' }, require: 'first' });
  const r = doc.replace({ target: q.items[0].target, text: 'beta' });
  assert.equal(r.changeMode, 'tracked');
  assert.equal(doc.trackChanges.list().length, 2); // 1 del + 1 ins

  doc.setMode('viewing');
  assert.throws(() => {
    doc.insert({ text: 'blocked in viewing mode' });
  }, (e) => e.code === 'MODE_READ_ONLY');

  doc.setMode('editing');
  const ins = doc.insert({ text: 'Allowed again.' });
  assert.equal(ins.ok, true);
});

test('Per-change Tracked Changes: individual accept and reject', async () => {
  const client = new DockClient({ author: 'Counsel' });
  const doc = await client.create({
    paragraphs: ['Fee is $1000.', 'Notice period is 14 days.'],
    documentMode: 'suggesting',
  });

  const q1 = doc.query.match({ select: { type: 'text', pattern: '$1000' }, require: 'first' });
  doc.replace({ target: q1.items[0].target, text: '$1500' });

  const q2 = doc.query.match({ select: { type: 'text', pattern: '14 days' }, require: 'first' });
  doc.replace({ target: q2.items[0].target, text: '30 days' });

  const all = doc.trackChanges.list();
  assert.equal(all.length, 4); // 2 deletions + 2 insertions

  // Accept only the first change (deletion of $1000) and insertion of $1500, reject 30 days
  const del1000 = all.find((c) => c.kind === 'delete' && c.text === '$1000');
  doc.trackChanges.decide({ id: del1000.id, decision: 'accept' });

  const after1 = doc.trackChanges.list();
  const ins1500 = after1.find((c) => c.kind === 'insert' && c.text === '$1500');
  doc.trackChanges.decide({ id: ins1500.id, decision: 'accept' });

  const after2 = doc.trackChanges.list();
  const ins30 = after2.find((c) => c.kind === 'insert' && c.text === '30 days');
  doc.trackChanges.decide({ id: ins30.id, decision: 'reject' });

  const after3 = doc.trackChanges.list();
  const del14 = after3.find((c) => c.kind === 'delete' && c.text === '14 days');
  doc.trackChanges.decide({ id: del14.id, decision: 'reject' });

  assert.equal(doc.trackChanges.list().length, 0);
  const txt = doc.export.toText();
  assert.match(txt, /Fee is \$1500\./);
  assert.match(txt, /Notice period is 14 days\./);
});

test('Threaded Comments: add, reply, resolve, delete + round-trip persistence', async () => {
  const client = new DockClient({ author: 'Alice' });
  const doc = await client.create({ paragraphs: ['Clause 1: Confidentiality obligations.'] });
  const pId = doc.model.blocks[0].id;

  const added = doc.comments.add({ blockId: pId, text: 'Should this survive termination for 3 years?', author: 'Alice' });
  assert.ok(Number.isInteger(added.commentId) && added.commentId >= 0);

  const rep = doc.comments.reply({ commentId: added.commentId, text: 'Yes, let us make it 3 years.', author: 'Bob' });
  assert.ok(rep.commentId > added.commentId);

  doc.comments.resolve({ commentId: added.commentId, resolved: true, author: 'Alice' });

  const outFile = path.join(tmp, 'threaded-comments.docx');
  await doc.save({ out: outFile });
  validateZipXmlPython(outFile);

  const reopened = await client.open(outFile);
  const threads = reopened.comments.list();
  assert.equal(threads.length, 1);
  assert.equal(threads[0].resolved, true);
  assert.equal(threads[0].replies.length, 1);
  assert.equal(threads[0].replies[0].author, 'Bob');
  assert.match(threads[0].replies[0].text, /3 years/);

  reopened.comments.delete({ commentId: threads[0].id });
  assert.equal(reopened.comments.list().length, 0);
});

test('Content Controls (SDT Fields): create, fill, tracked fill, lock enforcement + round-trip', async () => {
  const client = new DockClient({ author: 'Ops' });
  const doc = await client.create({ paragraphs: ['[Client Name]', '[Contract Value]'] });

  doc.fields.create({ blockId: doc.model.blocks[0].id, tag: 'client_name', alias: 'Client Name' });
  doc.fields.create({ blockId: doc.model.blocks[1].id, tag: 'contract_value', alias: 'Contract Value' });

  assert.equal(doc.fields.list().length, 2);

  doc.fields.set('client_name', 'PT Nusantara Digital');
  doc.fields.set('contract_value', 'Rp 250.000.000', { changeMode: 'tracked' });
  doc.fields.lock('client_name', 'sdtContentLocked');

  assert.throws(() => {
    doc.fields.set('client_name', 'Unauthorized Change');
  }, (e) => e.code === 'FIELD_LOCKED');

  const outFile = path.join(tmp, 'sdt-fields.docx');
  await doc.save({ out: outFile });
  validateZipXmlPython(outFile);

  const reopened = await client.open(outFile);
  const f1 = reopened.fields.get('client_name');
  assert.equal(f1.value, 'PT Nusantara Digital');
  assert.equal(f1.lock, 'sdtContentLocked');
  const f2 = reopened.fields.get('contract_value');
  assert.equal(f2.value, 'Rp 250.000.000');
  assert.ok(reopened.trackChanges.list().length >= 1);
});

test('Table operations, styles, bookmarks, watermarks & redline compare + round-trip', async () => {
  const client = new DockClient({ author: 'Editor' });
  const doc = await client.create({ title: 'Quarterly Report' });

  doc.insert({
    markdown: '| Item | Qty | Price |\n| --- | --- | --- |\n| Widget A | 10 | $100 |\n| Widget B | 5 | $200 |',
  });
  const tables = doc.tables.list();
  assert.equal(tables.length, 1);
  const tid = tables[0].id;

  doc.tables.addRow({ tableId: tid, cells: ['Widget C', '8', '$160'] });
  doc.tables.addColumn({ tableId: tid, cells: ['Status', 'OK', 'OK', 'Pending'] });
  doc.tables.setCell({ tableId: tid, row: 3, col: 3, text: 'Shipped' });
  doc.tables.applyStyle({ tableId: tid, style: 'executive' });

  assert.equal(doc.tables.getCell({ tableId: tid, row: 3, col: 3 }).text, 'Shipped');

  // Bookmarks + Watermark
  doc.bookmarks.add({ blockId: doc.model.blocks[0].id, name: 'ExecSummary' });
  assert.equal(doc.bookmarks.list().length, 1);
  doc.watermark.set({ text: 'CONFIDENTIAL', color: '#94a3b8', opacity: 0.3, diagonal: true });
  assert.equal(doc.watermark.get().text, 'CONFIDENTIAL');

  const outFile = path.join(tmp, 'rich-report.docx');
  await doc.save({ out: outFile });
  validateZipXmlPython(outFile);

  const reopened = await client.open(outFile);
  assert.equal(reopened.watermark.get().text, 'CONFIDENTIAL');
  assert.equal(reopened.bookmarks.list()[0].name, 'ExecSummary');
  assert.equal(reopened.tables.list()[0].rows, 4);
  assert.equal(reopened.tables.list()[0].cols, 4);

  // Redline Compare
  const v1 = await client.create({ paragraphs: ['The fee is $500 per month.', 'Cancel anytime with 30 days notice.'] });
  const v2 = await client.create({ paragraphs: ['The fee is $750 per month.', 'Cancel anytime with 30 days notice.', 'Late fees apply after 10 days.'] });
  const cmp = await v1.compareWith(v2, { author: 'CompareBot' });
  assert.equal(cmp.ok, true);
  assert.ok(cmp.trackedChanges >= 3);
  const cmpOut = path.join(tmp, 'redline-compare.docx');
  await v1.save({ out: cmpOut });
  validateZipXmlPython(cmpOut);
});

test('Mutation Plan dry-run + Atomic Apply + Grouped Undo + Agent Toolkit', async () => {
  const client = new DockClient({ author: 'Agent' });
  const doc = await client.create({ paragraphs: ['Alpha clause.', 'Beta clause.'] });

  const q1 = doc.query.match({ select: { type: 'text', pattern: 'Alpha' }, require: 'first' });
  const q2 = doc.query.match({ select: { type: 'text', pattern: 'Beta' }, require: 'first' });

  const ops = [
    { op: 'replace', target: q1.items[0].target, text: 'Gamma' },
    { op: 'replace', target: q2.items[0].target, text: 'Delta' },
  ];
  const preview = doc.plan(ops);
  assert.equal(preview.valid, true);
  // Dry-run must NOT mutate live doc
  assert.match(doc.export.toText(), /Alpha/);

  const applied = doc.applyPlan(ops);
  assert.equal(applied.ok, true);
  assert.equal(applied.count, 2);
  assert.match(doc.export.toText(), /Gamma/);
  assert.match(doc.export.toText(), /Delta/);

  // Single undo rolls back the ENTIRE atomic plan!
  doc.history.undo();
  assert.match(doc.export.toText(), /Alpha/);
  assert.match(doc.export.toText(), /Beta/);

  // Agent Toolkit (OpenAI / Anthropic / Vercel)
  const tk = createAgentToolkit({ provider: 'openai', enforceChangeMode: 'tracked' });
  assert.ok(tk.tools.length >= 8);
  assert.equal(tk.tools[0].type, 'function');
  const hit = tk.dispatch(doc, 'doc_query', { type: 'text', pattern: 'Alpha', require: 'first' });
  const rec = tk.dispatch(doc, 'doc_replace', { target: hit.items[0].target, text: 'Omega' });
  assert.equal(rec.changeMode, 'tracked');
  assert.ok(doc.trackChanges.list().length >= 1);
  assert.ok(sdk.DockClient === DockClient);
});
