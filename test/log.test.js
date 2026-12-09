import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLog, trimLog, localTime, opBrief, cardBrief, docBrief, LOG_MAX } from '../js/log.js';
import { parseDoc } from '../js/format.js';
import { moveOp, addOp } from '../js/ops.js';

const memStore = () => { const m = {}; return { get: k => m[k] ?? null, set: (k, v) => { m[k] = JSON.parse(JSON.stringify(v)); }, m }; };

test('log: local times, kept for a few days and capped; saved to storage', async () => {
  let now = new Date(2026, 11, 9, 22, 15, 3, 120).getTime();
  assert.equal(localTime(now), '2026-12-09 22:15:03.120');
  const store = memStore();
  const log = createLog(store, 'wd.log', () => now);
  log.add('start', { v: '45' });
  now += 1000;
  log.add('commit', { msg: 'Card deleted.' });
  assert.deepEqual(log.entries().map(e => e.k), ['start', 'commit']);
  assert.equal(log.entries()[1].t, '2026-12-09 22:15:04.120');
  log.flush();
  assert.equal(store.m['wd.log'].length, 2);
  // one JSON object per line
  assert.deepEqual(log.text().trim().split('\n').map(l => JSON.parse(l).k), ['start', 'commit']);
  assert.equal(log.changes(), 2);
  // a new page load reads it back; entries older than 3 days go
  now += 4 * 86400000;
  const again = createLog(store, 'wd.log', () => now);
  assert.equal(again.entries().length, 0);
  // capped at the newest LOG_MAX
  const many = Array.from({ length: LOG_MAX + 10 }, (_, i) => ({ t: localTime(now), k: 'x', i }));
  const kept = trimLog(many, now);
  assert.equal(kept.length, LOG_MAX);
  assert.equal(kept[kept.length - 1].i, LOG_MAX + 9);
  // broken storage: starts empty
  assert.deepEqual(createLog({ get: () => 'junk', set() {} }, 'k').entries(), []);
});

test('log: ops, cards and files in short (first line only, Unicode-safe)', () => {
  const card = { id: 'k1', meta: { added: '2026-12-01', moved: '2026-12-08' }, body: '\nբնակարան (ներ)\napartment; flat\n> example' };
  assert.deepEqual(cardBrief(card), { id: 'k1', text: 'բնակարան (ներ)', meta: { added: '2026-12-01', moved: '2026-12-08' } });
  assert.equal(cardBrief({ id: 'x', body: 'a'.repeat(100) }).text, 'a'.repeat(60) + '…');
  const mv = opBrief(moveOp('current.md', 'week/3-wed.md', 'Armenian', card, { moved: '2026-12-09' }));
  assert.deepEqual(mv, { type: 'move', from: 'current.md', to: 'week/3-wed.md', section: 'Armenian',
    card: { id: 'k1', text: 'բնակարան (ներ)', meta: { added: '2026-12-01', moved: '2026-12-09' } } });
  const add = opBrief({ ...addOp('prepared.md', 'English', 'new word\nmeaning', '2026-12-09'), index: 0 });
  assert.equal(add.index, 0);
  assert.equal(add.card.text, 'new word');
  assert.equal(opBrief({ type: 'edit', path: 'current.md', id: 'k1', body: 'changed\nmore' }).text, 'changed');
  const doc = parseDoc('## Armenian\n<!-- card id=a -->\none\n<!-- card id=b -->\ntwo\n## English\n');
  assert.deepEqual(docBrief(doc), { Armenian: ['a one', 'b two'] });
});
