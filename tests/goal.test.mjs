/*
 * Goal test: `dock goal` — generate → verify → fix → verify loop (Fase 1).
 *
 * Seam: the CLI command `dock goal` and the loop module `lib/goal.js`.
 * Hermetic: all files live under os.tmpdir(); no network, no provider key
 * (the child env has DOCK_AI_* removed, so the local brain runs).
 * Run: node tests/goal.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DOCK = path.join(ROOT, 'bin', 'dock.js');
const GOAL = require(path.join(ROOT, 'lib', 'goal.js'));
const BLOCKS = require(path.join(ROOT, 'server', 'blocks.js'));
const VERIFY = require(path.join(ROOT, 'lib', 'verify.js'));

const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const fmtId = (d) => `${d.getDate()} ${MONTHS_ID[d.getMonth()]} ${d.getFullYear()}`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-goal-'));
// Clean env: no provider key/base-url/model, so the CLI runs the local brain.
const cleanEnv = { ...process.env };
delete cleanEnv.DOCK_AI_API_KEY;
delete cleanEnv.DOCK_AI_BASE_URL;
delete cleanEnv.DOCK_AI_MODEL;
const run = (...args) => spawnSync(process.execPath, [DOCK, ...args],
  { cwd: tmp, encoding: 'utf8', env: cleanEnv });
const runJson = (...args) => JSON.parse(run(...args).stdout);
const docText = async (file) => {
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(path.join(tmp, file))));
  return BLOCKS.DK.ops.docText(doc);
};

/* ------------------------------------------------------------------ */
/* goal field in the block spec                                        */
/* ------------------------------------------------------------------ */

test('goal field lives in the block spec (build preserves it, schema documents it)', () => {
  assert.ok(BLOCKS.SCHEMA.properties.goal, 'SCHEMA must document the goal field');
  assert.equal(BLOCKS.SCHEMA.properties.goal.type, 'string');
  const doc = BLOCKS.build({ goal: 'buatkan faktur untuk PT Senja', title: 'FAKTUR', blocks: [] });
  assert.equal(doc.goal, 'buatkan faktur untuk PT Senja');
  // A spec without goal still builds exactly as before.
  const plain = BLOCKS.build({ title: 'X', blocks: [{ type: 'paragraph', text: 'isi' }] });
  assert.equal(plain.goal, undefined);
});

test('dock generate accepts a spec with a goal field and reports it in --json', async () => {
  fs.writeFileSync(path.join(tmp, 'goal-spec.json'), JSON.stringify({
    goal: 'buatkan faktur untuk PT Senja',
    title: 'FAKTUR',
    blocks: [{ type: 'paragraph', text: 'Untuk: PT Senja' }],
  }));
  const res = run('generate', 'goal-spec.json', 'goal-spec.docx', '--json');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const j = JSON.parse(res.stdout);
  assert.equal(j.goal, 'buatkan faktur untuk PT Senja');
  assert.equal(j.verify.ok, true);
  assert.match(await docText('goal-spec.docx'), /Untuk: PT Senja/);
});

/* ------------------------------------------------------------------ */
/* goal parsing (local generator)                                      */
/* ------------------------------------------------------------------ */

test('parseGoal: faktur untuk PT Senja, jatuh tempo 14 hari', () => {
  const p = GOAL.parseGoal('buatkan faktur untuk PT Senja, jatuh tempo 14 hari');
  assert.equal(p.kind, 'invoice');
  assert.equal(p.slots.client, 'PT Senja');
  assert.equal(p.slots.dueDays, 14);
});

test('parseGoal: kontrak dengan PT Senja; unknown goal returns null', () => {
  const p = GOAL.parseGoal('buatkan kontrak kerja sama dengan PT Senja');
  assert.equal(p.kind, 'kontrak');
  assert.equal(p.slots.client, 'PT Senja');
  assert.equal(GOAL.parseGoal('buatkan analisis pasar kopi arabika 2027'), null);
  assert.equal(GOAL.parseGoal('tulis puisi tentang hujan di bulan Juni'), null);
});

/* ------------------------------------------------------------------ */
/* CLI happy path                                                      */
/* ------------------------------------------------------------------ */

test('happy path: faktur goal passes verify with no human in the middle', async () => {
  const res = run('goal', 'buatkan faktur untuk PT Senja, jatuh tempo 14 hari', 'faktur.docx');
  assert.equal(res.status, 0, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.ok(fs.existsSync(path.join(tmp, 'faktur.docx')), 'docx must be written');
  assert.match(res.stdout, /\[1\/3\] generate/);
  assert.match(res.stdout, /verify: PASS/);
  assert.match(res.stdout, /placeholder: tidak ada/);
  assert.match(res.stdout, /keputusan manusia:/);
  assert.match(res.stdout, /asumsi:/);
  const v = await VERIFY.verifyFile(path.join(tmp, 'faktur.docx'));
  assert.equal(v.ok, true, 'the written docx must pass dock verify: ' + JSON.stringify(v.checks));
  const text = await docText('faktur.docx');
  assert.match(text, /PT Senja/);
  const due = new Date(Date.now() + 14 * 86400000);
  assert.match(text, new RegExp(`Jatuh tempo: ${fmtId(due)}`));
  assert.doesNotMatch(text, /___/);
});

test('happy path --json: report carries goal, iterations and empty placeholders', () => {
  const j = runJson('goal', 'buatkan faktur untuk PT Senja, jatuh tempo 14 hari', 'faktur-json.docx', '--json');
  assert.equal(j.ok, true);
  assert.equal(j.goal, 'buatkan faktur untuk PT Senja, jatuh tempo 14 hari');
  assert.equal(j.kind, 'invoice');
  assert.equal(j.stopped, 'pass');
  assert.equal(j.attempts, 1);
  assert.equal(j.iterations.length, 1);
  assert.equal(j.iterations[0].action, 'generate');
  assert.equal(j.iterations[0].verify.ok, true);
  assert.deepEqual(j.placeholders, []);
  assert.ok(j.decisions.length >= 1, 'a passing goal still names human decisions');
  assert.ok(j.assumptions.length >= 1, 'template defaults must be named, not hidden');
  assert.equal(j.spec.goal, j.goal, 'the final spec carries the goal field');
});

/* ------------------------------------------------------------------ */
/* iteration limit + placeholder report                                */
/* ------------------------------------------------------------------ */

test('iteration limit: --max-iterations 1 stops the kontrak loop', async () => {
  const res = run('goal', 'buatkan kontrak kerja sama dengan PT Senja', 'kontrak-1.docx', '--max-iterations', '1');
  assert.equal(res.status, 1, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout, /batas iterasi/);
  assert.match(res.stdout, /verify: FAIL/);
  assert.match(res.stdout, /berkedudukan di/);
  assert.ok(fs.existsSync(path.join(tmp, 'kontrak-1.docx')), 'best-effort docx is still written');
  const v = await VERIFY.verifyFile(path.join(tmp, 'kontrak-1.docx'));
  assert.equal(v.ok, false);
  assert.match(await docText('kontrak-1.docx'), /PT Senja/);
});

test('placeholder report: kontrak goal names the placeholder and the human decision', () => {
  const j = runJson('goal', 'buatkan kontrak kerja sama dengan PT Senja', 'kontrak.docx', '--json');
  assert.equal(j.ok, false);
  assert.equal(j.stopped, 'no-fix', 'local fixer has no address value, so the loop stops early');
  assert.equal(j.iterations.length, 2, 'generate + one fix attempt');
  assert.equal(j.iterations[0].action, 'generate');
  assert.equal(j.iterations[1].action, 'fix');
  assert.deepEqual(j.iterations[1].changes, []);
  assert.equal(j.placeholders.length, 1);
  assert.match(j.placeholders[0].context, /berkedudukan di/);
  assert.match(j.placeholders[0].decision, /alamat/i);
  assert.ok(j.decisions.some((d) => /alamat/i.test(d)), 'decisions must name the address');
  const res = run('goal', 'buatkan kontrak kerja sama dengan PT Senja', 'kontrak-tty.docx');
  assert.match(res.stdout, /placeholder:/);
  assert.match(res.stdout, /berkedudukan di/);
  assert.match(res.stdout, /keputusan manusia:/);
});

/* ------------------------------------------------------------------ */
/* no model / usage errors                                             */
/* ------------------------------------------------------------------ */

test('no model: unknown goal stops with a clear message and writes no file', () => {
  const res = run('goal', 'buatkan analisis pasar kopi arabika 2027', 'analisis.docx');
  assert.equal(res.status, 1);
  assert.match(res.stdout + res.stderr, /tidak ada model|tidak ada provider/i);
  assert.match(res.stdout + res.stderr, /faktur/);
  assert.ok(!fs.existsSync(path.join(tmp, 'analisis.docx')), 'no file must be written when nothing can be generated');
});

test('goal without arguments is a usage error', () => {
  const res = run('goal');
  assert.equal(res.status, 1);
  assert.match(res.stdout + res.stderr, /usage: dock goal/);
});

test('--dry-run prints the plan and writes nothing', () => {
  const res = run('goal', 'buatkan faktur untuk PT Senja', 'kering.docx', '--dry-run');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /DRY-RUN: would run goal/);
  assert.ok(!fs.existsSync(path.join(tmp, 'kering.docx')));
});

/* ------------------------------------------------------------------ */
/* loop module: bound + fix behaviour at the runGoal seam               */
/* ------------------------------------------------------------------ */

test('runGoal stops at the iteration limit when fixes never pass', async () => {
  const stubBrain = async ({ spec }) => ({
    spec: { ...spec, blocks: [...spec.blocks, { type: 'paragraph', text: 'Perbaikan percobaan.' }] },
    changes: [{ what: 'tambah paragraf percobaan', why: 'stub brain: selalu mengubah, tidak pernah memperbaiki' }],
  });
  const out = path.join(tmp, 'limit.docx');
  const r = await GOAL.runGoal({
    goal: 'buatkan kontrak kerja sama dengan PT Senja',
    out, maxIterations: 3, brain: stubBrain, onLog: () => {},
  });
  assert.equal(r.ok, false);
  assert.equal(r.stopped, 'limit');
  assert.equal(r.attempts, 3);
  assert.equal(r.iterations.length, 3);
  assert.equal(r.iterations[1].changes[0].what, 'tambah paragraf percobaan');
  assert.equal(r.iterations[2].action, 'fix');
  assert.ok(fs.existsSync(out));
});

test('runGoal passes on the second attempt when the brain fixes the placeholder', async () => {
  const fixingBrain = async ({ spec }) => {
    const next = JSON.parse(JSON.stringify(spec));
    let fixed = false;
    for (const b of next.blocks) {
      if (typeof b.text === 'string' && b.text.includes('berkedudukan di ________________')) {
        b.text = b.text.replace('berkedudukan di ________________', 'berkedudukan di Bandung');
        fixed = true;
      }
    }
    if (!fixed) return null;
    return {
      spec: next,
      changes: [{ what: '"berkedudukan di ___" → "berkedudukan di Bandung"', why: 'nilai dari tujuan (stub)' }],
    };
  };
  const r = await GOAL.runGoal({
    goal: 'buatkan kontrak kerja sama dengan PT Senja',
    out: path.join(tmp, 'fixed.docx'), maxIterations: 3, brain: fixingBrain, onLog: () => {},
  });
  assert.equal(r.ok, true);
  assert.equal(r.stopped, 'pass');
  assert.equal(r.attempts, 2);
  assert.equal(r.iterations.length, 2);
  assert.deepEqual(r.placeholders, []);
});

/* ------------------------------------------------------------------ */
/* provider brain through the chat provider path (stubbed fetch)        */
/* ------------------------------------------------------------------ */

test('provider brain fixes a placeholder via handleChat (stubbed provider)', async () => {
  const stubFetch = async () => ({
    ok: true,
    json: async () => ({
      choices: [{ message: { role: 'assistant', content: JSON.stringify({
        reply: 'Mengisi alamat berkedudukan.',
        actions: [{ op: 'replace', args: {
          find: 'berkedudukan di ________________',
          replace: 'berkedudukan di Bandung',
          all: true,
        } }],
      }) } }],
    }),
  });
  const saved = {};
  for (const k of ['DOCK_AI_API_KEY', 'DOCK_AI_BASE_URL', 'DOCK_AI_MODEL']) saved[k] = process.env[k];
  process.env.DOCK_AI_API_KEY = 'fake-key-xyz';
  process.env.DOCK_AI_BASE_URL = 'http://127.0.0.1:1/v1';
  process.env.DOCK_AI_MODEL = 'gpt-4o-mini-test';
  try {
    const r = await GOAL.runGoal({
      goal: 'buatkan kontrak kerja sama dengan PT Senja',
      out: path.join(tmp, 'provider.docx'),
      maxIterations: 3,
      brain: (args) => GOAL.providerFix({ ...args, fetchImpl: stubFetch }),
      onLog: () => {},
    });
    assert.equal(r.ok, true, 'provider fix must reach PASS: ' + JSON.stringify(r.iterations));
    assert.equal(r.stopped, 'pass');
    assert.equal(r.attempts, 2);
    assert.equal(r.iterations[1].brain, 'provider');
    assert.match(await docText('provider.docx'), /berkedudukan di Bandung/);
    assert.doesNotMatch(await docText('provider.docx'), /___/);
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
