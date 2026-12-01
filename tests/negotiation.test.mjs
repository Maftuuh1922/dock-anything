/*
 * Negotiation test: `dock negotiate` — two agents redline a contract
 * draft toward the middle inside explicit human-set bounds (Fase 4,
 * ticket #9).
 *
 * Seams (highest first):
 *   - the CLI command `dock negotiate <a.docx> <b.docx> --bounds bounds.json`
 *   - the loop module `lib/negotiate.js` (runNegotiation)
 * Hermetic: all files live under os.tmpdir(); no network, no provider key
 * (the child env has DOCK_AI_* removed, so the local brain runs) except
 * the one provider test, which stubs fetch and sets a fake key in-process.
 * Run: node tests/negotiation.test.mjs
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
const NEG = require(path.join(ROOT, 'lib', 'negotiate.js'));
const BLOCKS = require(path.join(ROOT, 'server', 'blocks.js'));
const VERIFY = require(path.join(ROOT, 'lib', 'verify.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-negot-'));
// Clean env: no provider key/base-url/model, so the CLI runs the local brain.
const cleanEnv = { ...process.env };
delete cleanEnv.DOCK_AI_API_KEY;
delete cleanEnv.DOCK_AI_BASE_URL;
delete cleanEnv.DOCK_AI_MODEL;
const run = (...args) => spawnSync(process.execPath, [DOCK, ...args],
  { cwd: tmp, encoding: 'utf8', env: cleanEnv });

const contractSpec = ({ price, deadline, duration, penalty }) => ({
  title: 'KONTRAK KERJA SAMA',
  blocks: [
    { type: 'paragraph', text: 'Nomor: KTR/2026/001' },
    { type: 'paragraph', text: 'PIHAK PERTAMA: PT Senja' },
    { type: 'paragraph', text: 'PIHAK KEDUA: PT Maju' },
    { type: 'heading', level: 1, text: 'Pasal 1' },
    { type: 'paragraph', text: `Harga: Rp ${price}` },
    { type: 'paragraph', text: `Jatuh tempo: ${deadline} hari` },
    { type: 'paragraph', text: `Jangka waktu: ${duration} bulan` },
    { type: 'paragraph', text: `Denda: ${penalty}% per hari keterlambatan` },
    { type: 'heading', level: 1, text: 'Pasal 5' },
    { type: 'paragraph', text: 'Klausul kerahasiaan: kedua pihak menjaga kerahasiaan kontrak ini.' },
  ],
});

const BOUNDS = {
  ranges: {
    price: { min: 8000000, max: 16000000 },
    deadlineDays: { min: 7, max: 30 },
    durationMonths: { min: 6, max: 36 },
    penaltyPercent: { min: 1, max: 5 },
  },
  immutable: ['Klausul kerahasiaan: kedua pihak menjaga kerahasiaan kontrak ini.'],
  maxRounds: 6,
};

async function writeDraft(name, values) {
  const bytes = await BLOCKS.toDocx(contractSpec(values));
  fs.writeFileSync(path.join(tmp, name), Buffer.from(bytes));
  return path.join(tmp, name);
}

function writeBounds(name, bounds) {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, JSON.stringify(bounds, null, 2));
  return file;
}

const draftAValues = { price: '10.000.000', deadline: 14, duration: 12, penalty: 2 };
const draftBValues = { price: '14.000.000', deadline: 30, duration: 24, penalty: 4 };

async function docText(file) {
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file)));
  return BLOCKS.DK.ops.docText(doc);
}

async function countTracked(file) {
  const doc = await BLOCKS.DK.docx.parseDocx(new Uint8Array(fs.readFileSync(file)));
  let ins = 0;
  let del = 0;
  for (const { block } of BLOCKS.DK.ops.allParagraphs(doc)) {
    for (const r of block.runs || []) {
      if (r.insAuthor) ins++;
      if (r.delAuthor) del++;
    }
  }
  return { ins, del, total: ins + del };
}

/* ------------------------------------------------------------------ */
/* bounds validation (module seam)                                     */
/* ------------------------------------------------------------------ */

test('parseBounds: valid bounds pass through unchanged (normalised)', () => {
  const b = NEG.parseBounds(BOUNDS);
  assert.equal(b.ranges.price.min, 8000000);
  assert.equal(b.ranges.price.max, 16000000);
  assert.equal(b.maxRounds, 6);
  assert.deepEqual(b.immutable, BOUNDS.immutable);
});

test('parseBounds refuses: no ranges, empty ranges, min > max, unknown term, bad maxRounds', () => {
  assert.throws(() => NEG.parseBounds(null), /batas|bounds/i);
  assert.throws(() => NEG.parseBounds({}), /batas|bounds|ranges/i);
  assert.throws(() => NEG.parseBounds({ ranges: {} }), /batas|bounds|ranges/i);
  assert.throws(() => NEG.parseBounds({ ranges: { price: { min: 5, max: 4 } } }), /min.*max|max.*min|terbalik/i);
  assert.throws(() => NEG.parseBounds({ ranges: { warna: { min: 1, max: 2 } } }), /tidak dikenal|unknown/i);
  assert.throws(() => NEG.parseBounds({ ranges: { price: { min: 'murah', max: 9 } } }), /angka|number/i);
  assert.throws(() => NEG.parseBounds({ ranges: { price: { min: 1, max: 2 } }, maxRounds: 0 }), /ronde|round/i);
  assert.throws(() => NEG.parseBounds({ ranges: { price: { min: 1, max: 2 } }, maxRounds: 21 }), /ronde|round/i);
  assert.throws(() => NEG.parseBounds({ ranges: { price: { min: 1, max: 2 } }, immutable: 'Pasal 5' }), /immutable/i);
  assert.throws(() => NEG.parseBounds({ ranges: { price: { min: 1, max: 2 } }, immutable: [''] }), /immutable/i);
});

/* ------------------------------------------------------------------ */
/* refuse without bounds (CLI seam)                                    */
/* ------------------------------------------------------------------ */

test('CLI refuses without --bounds: clear message, no file written', async () => {
  await writeDraft('a.docx', draftAValues);
  await writeDraft('b.docx', draftBValues);
  const res = run('negotiate', 'a.docx', 'b.docx', '--out', 'tanpa-batas.docx');
  assert.equal(res.status, 1, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /batas|bounds/i);
  assert.ok(!fs.existsSync(path.join(tmp, 'tanpa-batas.docx')), 'no file must be written when bounds are missing');
});

test('CLI refuses when the bounds file has no ranges for a shared term', async () => {
  const boundsFile = writeBounds('bounds-sebagian.json', {
    ranges: { price: { min: 8000000, max: 16000000 } },
  });
  const res = run('negotiate', 'a.docx', 'b.docx', '--bounds', boundsFile, '--out', 'sebagian.docx');
  assert.equal(res.status, 1, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /jatuh tempo|deadlineDays|tanpa batas/i);
  assert.ok(!fs.existsSync(path.join(tmp, 'sebagian.docx')));
});

test('CLI refuses when a draft opens outside the bounds', async () => {
  const boundsFile = writeBounds('bounds-sempit.json', {
    ranges: {
      price: { min: 11000000, max: 16000000 },
      deadlineDays: { min: 7, max: 30 },
      durationMonths: { min: 6, max: 36 },
      penaltyPercent: { min: 1, max: 5 },
    },
  });
  const res = run('negotiate', 'a.docx', 'b.docx', '--bounds', boundsFile, '--out', 'sempit.docx');
  assert.equal(res.status, 1, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout + res.stderr, /di luar batas|outside/i);
  assert.match(res.stdout + res.stderr, /10\.000\.000|10000000/);
  assert.ok(!fs.existsSync(path.join(tmp, 'sempit.docx')));
});

test('CLI usage error without two drafts', () => {
  const res = run('negotiate', 'a.docx');
  assert.equal(res.status, 1);
  assert.match(res.stdout + res.stderr, /usage: dock negotiate/);
});

/* ------------------------------------------------------------------ */
/* converging negotiation (local brain, CLI seam)                      */
/* ------------------------------------------------------------------ */

test('happy path: two conflicting drafts converge to the middle (local)', async () => {
  const boundsFile = writeBounds('bounds.json', BOUNDS);
  const res = run('negotiate', 'a.docx', 'b.docx', '--bounds', boundsFile,
    '--out', 'sepakat.docx', '--json');
  assert.equal(res.status, 0, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  const j = JSON.parse(res.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.status, 'agreed');
  assert.ok(j.roundsUsed >= 1 && j.roundsUsed <= 6, `roundsUsed=${j.roundsUsed}`);
  // Agreed values sit at the midpoint of the openings (within tolerance).
  assert.ok(Math.abs(j.agreed.price - 12000000) <= 60000, `agreed price ${j.agreed.price}`);
  assert.equal(j.agreed.deadlineDays, 22);
  assert.equal(j.agreed.durationMonths, 18);
  assert.equal(j.agreed.penaltyPercent, 3);
  // Turn log: both agents spoke, local brain, every turn recorded.
  assert.ok(j.rounds.length >= 2, 'turn log must hold several turns');
  assert.ok(j.rounds.some((t) => t.agent === 'a'), 'Pihak A must have turns');
  assert.ok(j.rounds.some((t) => t.agent === 'b'), 'Pihak B must have turns');
  assert.ok(j.rounds.every((t) => t.brain === 'local'), 'local brain without a provider key');
  assert.ok(j.rounds.every((t) => Array.isArray(t.proposals) && t.proposals.length > 0));
  // The output docx: agreed values as effective text, as tracked changes.
  const text = await docText(path.join(tmp, 'sepakat.docx'));
  assert.match(text, /Harga: Rp 11\.9\d\d\.000/);
  assert.match(text, /Jatuh tempo: 22 hari/);
  assert.match(text, /Jangka waktu: 18 bulan/);
  assert.match(text, /Denda: 3% per hari/);
  assert.match(text, /Klausul kerahasiaan:/);
  const tracked = await countTracked(path.join(tmp, 'sepakat.docx'));
  assert.ok(tracked.total > 0, 'the final diff must be tracked changes for human review');
  // Verify is the gate: the agreed draft passes.
  const v = await VERIFY.verifyFile(path.join(tmp, 'sepakat.docx'));
  assert.equal(v.ok, true, 'agreed draft must pass verify: ' + JSON.stringify(v.checks));
  assert.equal(j.verify.ok, true);
  // Sidecar turn log is inspectable on disk.
  const sidecar = path.join(tmp, 'sepakat.negotiation.json');
  assert.ok(fs.existsSync(sidecar), 'turn log sidecar must be written');
  const logged = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
  assert.equal(logged.status, 'agreed');
  assert.deepEqual(logged.rounds, j.rounds);
});

test('happy path (human text): report names the agreement and the review step', async () => {
  const boundsFile = path.join(tmp, 'bounds.json');
  const res = run('negotiate', 'a.docx', 'b.docx', '--bounds', boundsFile, '--out', 'sepakat-teks.docx');
  assert.equal(res.status, 0, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  assert.match(res.stdout, /sepakat|agreed/i);
  assert.match(res.stdout, /dock review accept sepakat-teks\.docx/);
  assert.match(res.stdout, /verify: PASS/);
});

test('identical drafts agree immediately with zero rounds', async () => {
  const r = await NEG.runNegotiation({
    draftA: path.join(tmp, 'a.docx'),
    draftB: path.join(tmp, 'a.docx'),
    bounds: BOUNDS,
    out: path.join(tmp, 'sama.docx'),
    onLog: () => {},
  });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'agreed');
  assert.equal(r.roundsUsed, 0);
  assert.deepEqual(r.rounds, []);
  assert.equal(r.agreed.price, 10000000);
  assert.equal(r.agreed.deadlineDays, 14);
  assert.equal((await countTracked(path.join(tmp, 'sama.docx'))).total, 0,
    'nothing changed, so there is no diff to review');
});

/* ------------------------------------------------------------------ */
/* bound-violation rejection (module seam: rogue agent)                */
/* ------------------------------------------------------------------ */

test('an agent proposing outside the bounds is rejected — never in the draft', async () => {
  const rogueB = () => ({
    proposals: [
      { term: 'price', value: 99000000, reason: 'rogue: asks far above the max' },
      { term: 'deadlineDays', value: 90, reason: 'rogue: asks far above the max' },
    ],
  });
  const r = await NEG.runNegotiation({
    draftA: path.join(tmp, 'a.docx'),
    draftB: path.join(tmp, 'b.docx'),
    bounds: BOUNDS,
    out: path.join(tmp, 'rogue.docx'),
    maxRounds: 3,
    agents: { b: rogueB },
    onLog: () => {},
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 'no-agreement');
  const rejections = r.rounds.flatMap((t) => t.rejected || []);
  assert.ok(rejections.length >= 1, 'rogue proposals must be recorded as rejected');
  assert.ok(rejections.some((x) => x.term === 'price' && /batas|bounds/i.test(x.reason)),
    JSON.stringify(rejections));
  assert.ok(rejections.some((x) => x.term === 'deadlineDays'));
  // Nothing out-of-bounds ever reaches the written draft.
  const text = await docText(path.join(tmp, 'rogue.docx'));
  assert.doesNotMatch(text, /99\.000\.000/);
  assert.doesNotMatch(text, /90 hari/);
  const v = await VERIFY.verifyFile(path.join(tmp, 'rogue.docx'));
  assert.match(text, /Harga: Rp 11\.750\.000/);
  assert.ok(fs.existsSync(path.join(tmp, 'rogue.negotiation.json')));
});

test('immutable clause: a term inside a protected clause refuses to start', async () => {
  const bounds = {
    ranges: BOUNDS.ranges,
    immutable: ['Harga: Rp 10.000.000'],
  };
  await assert.rejects(
    NEG.runNegotiation({
      draftA: path.join(tmp, 'a.docx'),
      draftB: path.join(tmp, 'b.docx'),
      bounds,
      out: path.join(tmp, 'immutable.docx'),
      onLog: () => {},
    }),
    /tidak boleh diubah|immutable/i,
  );
  assert.ok(!fs.existsSync(path.join(tmp, 'immutable.docx')));
});

test('immutable clause survives the negotiation verbatim', async () => {
  const text = await docText(path.join(tmp, 'sepakat.docx'));
  assert.ok(text.includes('Klausul kerahasiaan: kedua pihak menjaga kerahasiaan kontrak ini.'),
    'immutable clause must be byte-identical after negotiation');
});

/* ------------------------------------------------------------------ */
/* no agreement within the round limit                                 */
/* ------------------------------------------------------------------ */

test('no-agreement: one round is not enough for a wide gap', async () => {
  const boundsFile = path.join(tmp, 'bounds.json');
  const res = run('negotiate', 'a.docx', 'b.docx', '--bounds', boundsFile,
    '--out', 'gagal.docx', '--max-rounds', '1', '--json');
  assert.equal(res.status, 1, `exit ${res.status}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`);
  const j = JSON.parse(res.stdout);
  assert.equal(j.ok, false);
  assert.equal(j.status, 'no-agreement');
  assert.equal(j.roundsUsed, 1);
  assert.equal(j.agreed, null);
  // The latest position is still written (as tracked changes) for inspection.
  assert.ok(fs.existsSync(path.join(tmp, 'gagal.docx')));
  const text = await docText(path.join(tmp, 'gagal.docx'));
  assert.match(text, /Harga: Rp 11\.500\.000/);
});

/* ------------------------------------------------------------------ */
/* human approval: the final diff goes through `dock review`           */
/* ------------------------------------------------------------------ */

test('human review: accept applies the agreed diff, reject restores draft A', async () => {
  const boundsFile = path.join(tmp, 'bounds.json');
  const ok = run('negotiate', 'a.docx', 'b.docx', '--bounds', boundsFile, '--out', 'review.docx');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const before = await countTracked(path.join(tmp, 'review.docx'));
  assert.ok(before.total > 0, 'negotiated file must carry tracked changes to review');

  const accept = run('review', 'accept', 'review.docx');
  assert.equal(accept.status, 0, accept.stdout + accept.stderr);
  const acceptedText = await docText(path.join(tmp, 'review.docx'));
  assert.match(acceptedText, /Jatuh tempo: 22 hari/);
  assert.match(acceptedText, /Jangka waktu: 18 bulan/);
  assert.equal((await countTracked(path.join(tmp, 'review.docx'))).total, 0,
    'accept must clear all tracked changes');

  // A second negotiation, then reject: the draft goes back to draft A's values.
  const ok2 = run('negotiate', 'a.docx', 'b.docx', '--bounds', boundsFile, '--out', 'review-tolak.docx');
  assert.equal(ok2.status, 0, ok2.stdout + ok2.stderr);
  const reject = run('review', 'reject', 'review-tolak.docx');
  assert.equal(reject.status, 0, reject.stdout + reject.stderr);
  const rejectedText = await docText(path.join(tmp, 'review-tolak.docx'));
  assert.match(rejectedText, /Harga: Rp 10\.000\.000/);
  assert.match(rejectedText, /Jatuh tempo: 14 hari/);
  assert.match(rejectedText, /Jangka waktu: 12 bulan/);
});

/* ------------------------------------------------------------------ */
/* provider brain through the chat provider path (stubbed fetch)        */
/* ------------------------------------------------------------------ */

test('provider brain proposes through handleChat (stubbed provider)', async () => {
  // The stub reads the current term values out of the provider request
  // body (the document structure chat.js sends) and moves each one
  // halfway toward the midpoint of the openings — the same rule the
  // local brain uses, so the test checks the wiring, not the model.
  const MID = { price: 12000000, deadlineDays: 22, durationMonths: 18, penaltyPercent: 3 };
  const fmtRp = (n) => 'Rp ' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const stubFetch = async (_url, opts) => {
    const body = String((opts && opts.body) || '');
    const actions = [];
    const grab = (re) => {
      const m = re.exec(body);
      return m ? m[1] : null;
    };
    const priceTxt = grab(/Harga: Rp ([\d.]+)/);
    if (priceTxt) {
      const cur = Number(priceTxt.replace(/\./g, ''));
      const next = Math.round((cur + (MID.price - cur) / 2) / 1000) * 1000;
      actions.push({ op: 'replace', args: { find: `Harga: ${fmtRp(cur)}`, replace: `Harga: ${fmtRp(next)}`, all: true } });
    }
    const dl = grab(/Jatuh tempo: (\d+) hari/);
    if (dl) {
      const cur = Number(dl);
      const next = Math.round(cur + (MID.deadlineDays - cur) / 2);
      actions.push({ op: 'replace', args: { find: `Jatuh tempo: ${cur} hari`, replace: `Jatuh tempo: ${next} hari`, all: true } });
    }
    const dur = grab(/Jangka waktu: (\d+) bulan/);
    if (dur) {
      const cur = Number(dur);
      const next = Math.round(cur + (MID.durationMonths - cur) / 2);
      actions.push({ op: 'replace', args: { find: `Jangka waktu: ${cur} bulan`, replace: `Jangka waktu: ${next} bulan`, all: true } });
    }
    const pen = grab(/Denda: ([\d.,]+)%/);
    if (pen) {
      const cur = Number(String(pen).replace(',', '.'));
      const next = Math.round((cur + (MID.penaltyPercent - cur) / 2) / 0.5) * 0.5;
      actions.push({ op: 'replace', args: { find: `Denda: ${String(pen)}%`, replace: `Denda: ${String(next)}%`, all: true } });
    }
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { role: 'assistant', content: JSON.stringify({
          reply: 'Mengusulkan nilai tengah untuk setiap istilah.',
          actions,
        }) } }],
      }),
    };
  };
  const saved = {};
  for (const k of ['DOCK_AI_API_KEY', 'DOCK_AI_BASE_URL', 'DOCK_AI_MODEL']) saved[k] = process.env[k];
  process.env.DOCK_AI_API_KEY = 'fake-key-xyz';
  process.env.DOCK_AI_BASE_URL = 'http://127.0.0.1:1/v1';
  process.env.DOCK_AI_MODEL = 'gpt-4o-mini-test';
  try {
    const r = await NEG.runNegotiation({
      draftA: path.join(tmp, 'a.docx'),
      draftB: path.join(tmp, 'b.docx'),
      bounds: BOUNDS,
      out: path.join(tmp, 'provider.docx'),
      maxRounds: 6,
      fetchImpl: stubFetch,
      onLog: () => {},
    });
    assert.equal(r.status, 'agreed', 'provider turns must converge: ' + JSON.stringify(r.rounds));
    assert.equal(r.ok, true);
    assert.ok(r.rounds.some((t) => t.brain === 'provider'), 'at least one turn must come from the provider');
    assert.ok(Math.abs(r.agreed.price - 12000000) <= 60000, `agreed price ${r.agreed.price}`);
    assert.equal(r.agreed.deadlineDays, 22);
    assert.match(await docText(path.join(tmp, 'provider.docx')), /Jatuh tempo: 22 hari/);
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

/* ------------------------------------------------------------------ */
/* --dry-run writes nothing                                            */
/* ------------------------------------------------------------------ */

test('--dry-run prints the plan and writes nothing', async () => {
  const boundsFile = path.join(tmp, 'bounds.json');
  const res = run('negotiate', 'a.docx', 'b.docx', '--bounds', boundsFile,
    '--out', 'kering.docx', '--dry-run');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /DRY-RUN: would negotiate/);
  assert.ok(!fs.existsSync(path.join(tmp, 'kering.docx')));
  assert.ok(!fs.existsSync(path.join(tmp, 'kering.negotiation.json')));
});
