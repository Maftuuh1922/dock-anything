import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(import.meta.dirname, '..');
const PROOF = (await import(path.join(ROOT, 'lib', 'proofing.js'))).default;
const BLOCKS = (await import(path.join(ROOT, 'server', 'blocks.js'))).default;
const tmp = fs.mkdtempSync(path.join(process.env.DOCK_TEST_TMP || os.tmpdir(), 'dock-proof-'));

test('checkText catches mechanical mistakes', () => {
  const issues = PROOF.checkText('Ini  ada kata kata ganda , dan (kurung.');
  const rules = issues.map((i) => i.rule);
  assert.ok(rules.includes('double-space'));
  assert.ok(rules.includes('double-word'));
  assert.ok(rules.includes('space-before-punct'));
  assert.ok(rules.includes('unbalanced-bracket'));
  assert.equal(PROOF.checkText('Kalimat yang bersih dan rapi.').length, 0);
});

test('unbalanced quotes are reported once', () => {
  const issues = PROOF.checkText('Dia bilang "halo tanpa penutup.');
  assert.equal(issues.filter((i) => i.rule === 'unbalanced-quote').length, 1);
});

test('checkFile reports block ids and ok flag', async () => {
  const bytes = await BLOCKS.toDocx({
    title: 'Uji',
    blocks: [
      { type: 'paragraph', text: 'Kata kata berulang.' },
      { type: 'paragraph', text: 'Bersih.' },
    ],
  });
  const file = path.join(tmp, 'bad.docx');
  fs.writeFileSync(file, Buffer.from(bytes));
  const report = await PROOF.checkFile(file);
  assert.equal(report.ok, false);
  assert.ok(report.issues.length >= 1);
  assert.ok(report.issues.every((i) => typeof i.blockId === 'string' && i.blockId.length > 0));
  assert.match(PROOF.toText(report), /temuan/);
});

test('a clean document is ok', async () => {
  const bytes = await BLOCKS.toDocx({ blocks: [{ type: 'paragraph', text: 'Satu kalimat benar.' }] });
  const file = path.join(tmp, 'clean.docx');
  fs.writeFileSync(file, Buffer.from(bytes));
  const report = await PROOF.checkFile(file);
  assert.equal(report.ok, true);
  assert.match(PROOF.toText(report), /bersih/);
});
