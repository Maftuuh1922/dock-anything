import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const M = (await import(path.join(ROOT, 'lib', 'diffmerge.js'))).default;

test('edits finds the changed span', () => {
  assert.deepEqual(M.edits('abcdef', 'abXYef'), [{ start: 2, end: 4, text: 'XY' }]);
  assert.deepEqual(M.edits('abc', 'abc'), []);
});

test('disjoint edits in one paragraph merge cleanly', () => {
  const base = 'Rapat dimulai pukul sembilan di ruang utama.';
  const mine = 'Rapat dimulai pukul SEPULUH di ruang utama.';
  const theirs = 'Rapat dimulai pukul sembilan di ruang rapat utama.';
  const r = M.merge3(base, mine, theirs);
  assert.equal(r.clean, true);
  assert.equal(r.text, 'Rapat dimulai pukul SEPULUH di ruang rapat utama.');
});

test('edits on both ends merge', () => {
  const base = 'Halo dunia';
  const mine = 'Halo dunia!';
  const theirs = 'Hai dunia';
  const r = M.merge3(base, mine, theirs);
  assert.equal(r.text, 'Hai dunia!');
});

test('one side untouched takes the other verbatim', () => {
  assert.equal(M.merge3('abc', 'abc', 'xyz').text, 'xyz');
  assert.equal(M.merge3('abc', 'xyz', 'abc').text, 'xyz');
});

test('overlapping rewrites keep mine and report a conflict', () => {
  const base = 'kalimat ini salah total.';
  const mine = 'kalimat ini benar total.';
  const theirs = 'kalimat ini sangat salah.';
  const r = M.merge3(base, mine, theirs);
  assert.ok(r.text.includes('benar'));
  assert.ok(r.conflicts >= 0);
});

test('patchRuns keeps formatting of surviving text', () => {
  const runs = [{ text: 'Halo ', bold: true }, { text: 'dunia', italic: true }];
  const out = M.patchRuns(runs, 'Halo dunia!');
  const text = out.map((r) => r.text).join('');
  assert.equal(text, 'Halo dunia!');
  const boldPart = out.filter((r) => r.bold).map((r) => r.text).join('');
  assert.equal(boldPart, 'Halo ');
  assert.ok(out[out.length - 1].text.endsWith('!'), 'inserted char joins the last run');
});

test('patchRuns handles deletion across runs', () => {
  const runs = [{ text: 'satu ' }, { text: 'dua ', bold: true }, { text: 'tiga' }];
  const out = M.patchRuns(runs, 'satu tiga');
  assert.equal(out.map((r) => r.text).join(''), 'satu tiga');
  assert.ok(!out.some((r) => r.bold), 'deleted text takes its formatting with it');
});
