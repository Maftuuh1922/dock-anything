import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CRDT = (await import(path.join(ROOT, 'lib', 'crdt.js'))).default;
const { Replica } = CRDT;

/** Fresh replica that has already seen base's op log. */
function fork(site, base) {
  const replica = new Replica(site);
  if (base) replica.importOps(base.exportOps());
  return replica;
}

/** Deduplicated union of several replicas' logs. */
function unionOps(...replicas) {
  const seen = new Set();
  const out = [];
  for (const replica of replicas) {
    for (const op of JSON.parse(replica.exportOps())) {
      const key = `${op.type}:${op.id.site}:${op.id.seq}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(op);
      }
    }
  }
  return out;
}

/** Deterministic Fisher-Yates, so a failure is reproducible. */
function shuffled(input, seed) {
  const out = input.slice();
  let state = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

test('local editing keeps characters at the requested visible position', () => {
  const r = new Replica('alice');
  r.insert(0, 'abc');
  r.insert(1, 'X');
  assert.equal(r.text(), 'aXbc');
  r.insert(2, 'Y');
  assert.equal(r.text(), 'aXYbc');
  r.insert(0, 'Z');
  assert.equal(r.text(), 'ZaXYbc');
  assert.equal(r.length, 6);
  assert.equal(r.snapshot(), r.text());
});

test('(a) concurrent inserts at the same position converge', () => {
  const seed = new Replica('seed');
  seed.insert(0, 'AC');

  const alice = fork('alice', seed);
  const bob = fork('bob', seed);
  const aliceOps = alice.insert(1, 'B');
  const bobOps = bob.insert(1, 'X');
  assert.equal(alice.text(), 'ABC');
  assert.equal(bob.text(), 'AXC');

  alice.importOps(bobOps);
  bob.importOps(aliceOps);

  // Equal Lamport clocks: the higher site id ('bob' > 'alice') goes first.
  assert.equal(alice.text(), 'AXBC');
  assert.equal(bob.text(), 'AXBC');
  assert.deepEqual(alice.text(), bob.text());

  // A multi-character run stays contiguous under a concurrent run.
  const pair = new Replica('seed');
  pair.insert(0, '[]');
  const a2 = fork('alice', pair);
  const b2 = fork('bob', pair);
  a2.insert(1, 'ab');
  b2.insert(1, 'xy');
  a2.importOps(b2.exportOps());
  b2.importOps(a2.exportOps());
  assert.equal(a2.text(), '[xyab]');
  assert.equal(b2.text(), '[xyab]');
});

test('(b) concurrent insert and delete converge', () => {
  const seed = new Replica('seed');
  seed.insert(0, 'abcdef');

  const alice = fork('alice', seed);
  const bob = fork('bob', seed);
  const deleteOps = alice.delete(2, 2); // c, d
  const insertOps = bob.insert(2, 'XY'); // before c, anchored after b

  alice.importOps(insertOps);
  bob.importOps(deleteOps);
  assert.equal(alice.text(), 'abXYef');
  assert.equal(bob.text(), 'abXYef');
  assert.equal(alice.opCount, bob.opCount);

  // A remote insert anchored to a concurrently deleted character survives:
  // the tombstone stays in the tree so the anchor remains valid.
  const base = new Replica('seed');
  base.insert(0, 'abc');
  const a2 = fork('alice', base);
  const b2 = fork('bob', base);
  a2.delete(1, 1); // b becomes a tombstone
  b2.insert(2, 'X'); // typed after b, before seeing the delete
  a2.importOps(b2.exportOps());
  assert.equal(a2.text(), 'aXc');
});

test('ops may arrive before their anchor or before their insert', () => {
  const source = new Replica('source');
  source.insert(0, 'abc');
  const ops = JSON.parse(source.exportOps());

  const late = new Replica('late');
  late.importOps([ops[2], ops[1], ops[0]]);
  assert.equal(late.text(), 'abc');

  const del = source.delete(1, 1)[0];
  const doomed = new Replica('doomed');
  doomed.importOps([del, ...ops]);
  assert.equal(doomed.text(), 'ac');
});

test('(c) applying ops in different orders converges', () => {
  const seed = new Replica('seed');
  seed.insert(0, 'hello world');
  const alice = fork('alice', seed);
  const bob = fork('bob', seed);

  alice.insert(5, ' beautiful');
  alice.delete(0, 1);
  bob.delete(6, 5);
  bob.insert(6, '!');

  alice.importOps(bob.exportOps());
  bob.importOps(alice.exportOps());
  const expected = 'ello beautiful !';
  assert.equal(alice.text(), expected);
  assert.equal(bob.text(), expected);

  const all = unionOps(seed, alice, bob);
  assert.ok(all.some((op) => op.type === 'delete'), 'delete ops included');
  assert.ok(all.some((op) => op.type === 'insert'), 'insert ops included');

  const orders = {
    'in order': all,
    'reverse order': all.slice().reverse(),
    'deletes before inserts': [
      ...all.filter((op) => op.type === 'delete'),
      ...all.filter((op) => op.type === 'insert'),
    ],
  };
  for (let i = 0; i < 25; i++) orders[`shuffle ${i + 1}`] = shuffled(all, i + 1);

  let replaySite = 0;
  for (const [label, ops] of Object.entries(orders)) {
    const replica = new Replica(`replay-${replaySite++}`);
    const changed = replica.importOps(ops);
    assert.equal(changed, all.length, label);
    assert.equal(replica.text(), expected, label);
  }
});

test('(d) an offline replica replays queued ops and converges', () => {
  const seed = new Replica('seed');
  seed.insert(0, 'draft');
  const online = fork('online', seed);
  const offline = fork('offline', seed);

  const queue = [];
  queue.push(...offline.insert(0, 'my '));
  queue.push(...offline.delete(7, 1)); // drop the final 't'
  assert.equal(offline.text(), 'my draf');
  assert.equal(queue.length, 4);

  online.insert(5, '!');
  assert.equal(online.text(), 'draft!');

  // Reconnect: the offline queue travels as JSON, then the online log backfills.
  const replayed = online.importOps(JSON.stringify(queue));
  assert.equal(replayed, queue.length);
  assert.equal(online.text(), 'my draf!');

  offline.importOps(online.exportOps());
  assert.equal(offline.text(), 'my draf!');
  assert.equal(offline.text(), online.text());
  // Replaying the same queue again is harmless.
  assert.equal(online.importOps(JSON.stringify(queue)), 0);
});

test('(e) applying the same op twice is idempotent', () => {
  const source = new Replica('source');
  const inserts = source.insert(0, 'hello');
  const deletes = source.delete(1, 2);

  const sink = new Replica('sink');
  sink.importOps(source.exportOps());
  const beforeText = sink.text();
  const beforeCount = sink.opCount;
  const beforeJson = sink.exportOps();

  assert.equal(sink.apply(inserts[0]), false);
  assert.equal(sink.apply(deletes[0]), false);
  assert.equal(sink.importOps(source.exportOps()), 0);
  assert.equal(sink.text(), beforeText);
  assert.equal(sink.opCount, beforeCount);
  assert.equal(sink.exportOps(), beforeJson);

  // An orphan op is a no-op the second time too, before its anchor arrives.
  const orphan = new Replica('orphan');
  assert.equal(orphan.apply(inserts[2]), true);
  assert.equal(orphan.apply(inserts[2]), false);
  assert.equal(orphan.text(), '');
  orphan.apply(inserts[1]);
  orphan.apply(inserts[0]);
  assert.equal(orphan.text(), 'hel');
});

test('ops export/import as JSON and keep Unicode characters intact', () => {
  const r = new Replica('site-a');
  const ops = r.insert(0, 'é🌍');
  assert.equal(ops.length, 2);

  const parsed = JSON.parse(r.exportOps());
  assert.deepEqual(parsed[0], {
    type: 'insert',
    id: { site: 'site-a', seq: 1 },
    anchor: null,
    ch: 'é',
  });
  assert.deepEqual(parsed[1].anchor, { site: 'site-a', seq: 1 });
  assert.equal(parsed[1].ch, '🌍');
  assert.equal(r.length, 2, 'one op per Unicode code point, not UTF-16 unit');

  const other = new Replica('site-b');
  assert.equal(other.importOps(r.exportOps()), 2);
  assert.equal(other.text(), 'é🌍');
  other.delete(0, 1);
  assert.equal(other.text(), '🌍');
  assert.deepEqual(JSON.parse(other.exportOps()).at(-1), {
    type: 'delete',
    id: { site: 'site-a', seq: 1 },
  });
});
