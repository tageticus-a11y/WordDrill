import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOp, challengeResultOps, clearChallengeOps, CHALLENGE } from '../js/ops.js';
import { parseDoc, serializeDoc, allCards } from '../js/format.js';
import { challengeOf, buildChallenge, challengeId, challengeWordsFor, DEFAULT_CHALLENGE_PROMPT, CHALLENGE_DEFAULTS } from '../js/challenge.js';

const run = (doc, ops) => ops.reduce((d, op) => applyOp(op, CHALLENGE, d), doc);

test('translation challenge: one result a day, updated in place; earlier days cleared on request; round trip', () => {
  let doc = parseDoc('');
  doc = run(doc, challengeResultOps(doc, '2026-12-17', 'Correct: **placeholder** feedback', ['a fence']));
  doc = run(doc, challengeResultOps(doc, '2026-12-18', 'first try', ['a gate']));
  assert.deepEqual(challengeResultOps(doc, '2026-12-18', 'first try', ['a gate']), []);
  doc = run(doc, challengeResultOps(doc, '2026-12-18', 'second try ձեռք', ['a gate']));
  const cards = allCards(doc);
  assert.deepEqual(cards.map(c => c.id), ['c20261217', 'c20261218']);
  assert.equal(cards[1].body, 'second try ձեռք');
  assert.equal(cards[1].meta.date, '2026-12-18');
  assert.equal(cards[1].meta.words, 'a gate');
  assert.equal(challengeId('2026-12-18'), 'c20261218');
  // replay is harmless
  assert.deepEqual(run(doc, challengeResultOps(parseDoc(''), '2026-12-17', 'Correct: **placeholder** feedback', ['a fence'])), doc);
  const back = parseDoc(serializeDoc(doc));
  assert.deepEqual(allCards(back).map(c => [c.id, c.meta.date, c.meta.words, c.body]), cards.map(c => [c.id, c.meta.date, c.meta.words, c.body]));
  // Clear: the earlier days go, today's stays
  assert.deepEqual(allCards(run(doc, clearChallengeOps(doc, '2026-12-18'))).map(c => c.id), ['c20261218']);
  assert.deepEqual(clearChallengeOps(parseDoc(''), '2026-12-18'), []);
});

test('translation challenge: settings with defaults, the prompt, today\'s words', () => {
  assert.deepEqual(challengeOf({}), { ...CHALLENGE_DEFAULTS, prompt: DEFAULT_CHALLENGE_PROMPT, custom: false });
  assert.equal(challengeOf({}).area, 'armenian');
  const c = challengeOf({ challenge: { on: false, area: 'english', line: 40, words: 0, prompt: 'Use {word} now' } });
  assert.deepEqual([c.on, c.area, c.line, c.words, c.custom], [false, 'english', 9, 1, true]);
  assert.equal(challengeOf({ challenge: { prompt: '  ' } }).custom, false);
  assert.ok(buildChallenge(DEFAULT_CHALLENGE_PROMPT, ['to approach']).includes(': to approach\n'));
  assert.ok(!buildChallenge(DEFAULT_CHALLENGE_PROMPT, ['x']).includes('{word}'));
  assert.equal(buildChallenge('Use {word} now', ['a', 'b']), 'Use a, b now');
  assert.equal(buildChallenge('Translate.', ['a']), 'Translate.\n\nWord: a');
  assert.ok(buildChallenge('Use {word}', []).includes('any simple'));
  assert.deepEqual(challengeWordsFor({ date: '2026-12-18', words: ['a'] }, '2026-12-18'), ['a']);
  assert.equal(challengeWordsFor({ date: '2026-12-17', words: ['a'] }, '2026-12-18'), null);
  assert.equal(challengeWordsFor(null, '2026-12-18'), null);
});
