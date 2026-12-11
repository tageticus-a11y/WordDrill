import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CHECK_PROMPT, buildCheckText, attemptBody, previousText } from '../js/recall.js';
import { applyOp, attemptOps, clearAttemptsOps, ATTEMPTS } from '../js/ops.js';
import { parseDoc, serializeDoc, allCards } from '../js/format.js';
import { cardPromptOf, wordOf, pickKnown, buildCardPrompt, DEFAULT_CARD_PROMPT } from '../js/cardprompt.js';

const sections = [{ name: 'Armenian', cards: [{ body: 'fence\nցանկապատ' }] }, { name: 'English', cards: [{ body: 'intertwined' }] }];
const run = (doc, ops) => ops.reduce((d, op) => applyOp(op, ATTEMPTS, d), doc);

test('attempts: a round is added once and updated in place; all are erased; the file round-trips', () => {
  let doc = parseDoc('');
  doc = run(doc, attemptOps(doc, 'r1', attemptBody(['ցանկապատ', 'intertwind']), '2026-12-10 08:15'));
  // the same round again: no new card; changed text: an edit
  assert.deepEqual(attemptOps(doc, 'r1', attemptBody(['ցանկապատ', 'intertwind']), '2026-12-10 08:20'), []);
  doc = run(doc, attemptOps(doc, 'r1', attemptBody(['ցանկապատ', 'intertwined']), '2026-12-10 08:20'));
  doc = run(doc, attemptOps(doc, 'r2', attemptBody(['ցանկապատ']), '2026-12-10 13:02'));
  const cards = allCards(doc);
  assert.deepEqual(cards.map(c => c.id), ['r1', 'r2']);
  assert.equal(cards[0].body, '1. ցանկապատ\n2. intertwined');
  assert.equal(cards[0].meta.at, '2026-12-10 08:15');
  // replaying is harmless (idempotent ops)
  assert.deepEqual(run(doc, attemptOps(parseDoc(''), 'r2', attemptBody(['ցանկապատ']), '2026-12-10 13:02')), doc);
  // saved and read back: the time (with its space) survives
  const back = parseDoc(serializeDoc(doc));
  assert.deepEqual(allCards(back).map(c => [c.id, c.meta.at, c.body]), cards.map(c => [c.id, c.meta.at, c.body]));
  // ✓ Remembered erases them all
  assert.equal(allCards(run(doc, clearAttemptsOps(doc))).length, 0);
  assert.deepEqual(clearAttemptsOps(parseDoc('')), []);
});

test('AI check: earlier attempts go in only when there are some; the {if previous} block too', () => {
  const prev = previousText([
    { id: 'b', meta: { at: '2026-12-10 13:02' }, body: '1. ցանկապատ' },
    { id: 'a', meta: { at: '2026-12-10 08:15' }, body: '1. ցանկապատ\n2. intertwind' }
  ]);
  assert.equal(prev, 'Attempt 1 (2026-12-10 08:15):\n1. ցանկապատ\n2. intertwind\n\nAttempt 2 (2026-12-10 13:02):\n1. ցանկապատ');
  const none = buildCheckText(DEFAULT_CHECK_PROMPT, ['ցանկապատ'], sections);
  assert.ok(!none.includes('Progress') && !none.includes('earlier attempts') && !none.includes('{'));
  assert.ok(!/\n\n\n/.test(none));
  // the user's own additions (v47): changed example sentences are checked, not compared; spelling tips
  assert.ok(none.includes('invent or slightly change the sentences') && none.includes('memorize the correct spelling'));
  assert.ok(none.includes('What I typed now:\n1. ցանկապատ\n\nThe cards:\nArmenian:'));
  const withPrev = buildCheckText(DEFAULT_CHECK_PROMPT, ['ցանկապատ'], sections, prev);
  assert.ok(withPrev.includes('"Progress"'));
  assert.ok(withPrev.includes('My earlier attempts:\nAttempt 1 (2026-12-10 08:15):\n1. ցանկապատ\n2. intertwind'));
  assert.ok(withPrev.indexOf('My earlier attempts') < withPrev.indexOf('The cards:'));
  assert.ok(!withPrev.includes('{'));
  // an older custom prompt without {previous}: the attempts are added at the end, only when there are some
  const old = 'Check:\n{typed}\n{cards}';
  assert.ok(buildCheckText(old, ['x'], sections, prev).includes('My earlier attempts (oldest first):\nAttempt 1'));
  assert.ok(!buildCheckText(old, ['x'], sections, '').includes('earlier'));
  // {previous} with nothing: "(none)"
  assert.ok(buildCheckText('{typed}\n{previous}\n{cards}', ['x'], sections).includes('(none)'));
});

test('card prompt: on for Armenian by default, configurable per area', () => {
  assert.deepEqual(cardPromptOf({}, 'armenian'), { on: true, line: 2, known: 2, prompt: DEFAULT_CARD_PROMPT, custom: false });
  assert.equal(cardPromptOf({}, 'english').on, false);
  assert.equal(cardPromptOf({ cardPrompts: { english: { on: true } } }, 'english').line, 1);
  const s = cardPromptOf({ cardPrompts: { armenian: { on: false, line: '3', known: 9, prompt: 'Card: {word} / {known}' } } }, 'armenian');
  assert.deepEqual(s, { on: false, line: 3, known: 5, prompt: 'Card: {word} / {known}', custom: true });
  assert.equal(cardPromptOf({ cardPrompts: 'junk' }, 'armenian').on, true);
});

test('card prompt: the word of an archived card, without brackets, quotes or end punctuation', () => {
  assert.equal(wordOf('“Apartment; flat.”\nբնակարան (ներ)\n> Մենք նոր բնակարան ենք վարձել։', 2), 'բնակարան');
  assert.equal(wordOf('“Egg.”\nձու (ձվեր)', 2), 'ձու');
  assert.equal(wordOf('“To approach.”\n**մոտենալ**', 2), 'մոտենալ');
  assert.equal(wordOf('\n\n“Thick.”\n\nհաստ։', 2), 'հաստ');
  assert.equal(wordOf('intertwined — переплетённый\nmore', 1), 'intertwined — переплетённый');
  assert.equal(wordOf('only one line', 2), '');
  assert.equal(wordOf('“x”\n' + 'շատ երկար տող '.repeat(5), 2), '');   // a sentence, not a word
});

test('card prompt: known words from different files first, never the new word, no repeats', () => {
  let i = 0;
  const seq = [0.1, 0.9, 0.5, 0.3, 0.7, 0.2, 0.8, 0.4, 0.6];
  const rand = () => seq[i++ % seq.length];
  const pools = [{ path: 'archive/armenian/2026-11.md', words: ['տուն', 'ջուր'] }, { path: 'archive/armenian/2026-12.md', words: ['հաց'] }];
  const two = pickKnown(pools, 2, '', rand);
  assert.equal(two.length, 2);
  assert.ok(two.includes('հաց'));                                  // one from each file
  assert.equal(new Set(two).size, 2);
  // one file only: two different words from it
  assert.deepEqual(pickKnown([{ path: 'a', words: ['տուն', 'ջուր'] }], 2, '', rand).sort(), ['ջուր', 'տուն']);
  // the new word is never picked; too few words: as many as there are
  assert.deepEqual(pickKnown([{ path: 'a', words: ['տուն', 'ջուր'] }], 2, 'տուն', rand), ['ջուր']);
  assert.deepEqual(pickKnown([], 2), []);
  assert.deepEqual(pickKnown([{ path: 'a', words: ['', 'տուն', 'տուն'] }], 3, '', rand), ['տուն']);
});

test('card prompt: the text', () => {
  assert.equal(buildCardPrompt(DEFAULT_CARD_PROMPT, ' բնակարան \n', ['տուն', 'հաց']), 'New word: բնակարան\nKnown words: տուն, հաց\n');
  assert.equal(buildCardPrompt(DEFAULT_CARD_PROMPT, 'x', []), 'New word: x\nKnown words: none\n');
  assert.equal(buildCardPrompt('Make a card.', 'x', ['a']), 'Make a card.\n\nNew word: x\nKnown words: a\n');
});
