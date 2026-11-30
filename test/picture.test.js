import { test } from 'node:test';
import assert from 'node:assert/strict';
import { picturePath, isPicturePath, pictureProblem, firstImage, MAX_PICTURE } from '../js/picture.js';
import { buildImageText, imagePromptOf, DEFAULT_IMAGE_PROMPT } from '../js/recall.js';

test('picture paths and checks', () => {
  assert.equal(picturePath('image/png'), 'picture/today.png');
  assert.equal(picturePath('image/JPEG'), 'picture/today.jpg');
  assert.equal(picturePath('image/x-unknown'), 'picture/today.png');
  assert.ok(isPicturePath('picture/today.webp'));
  assert.ok(!isPicturePath('prepared.md'));
  assert.equal(pictureProblem({ type: 'image/png', size: 1000 }), null);
  assert.match(pictureProblem({ type: 'text/plain', size: 10 }), /isn’t a picture/);
  assert.match(pictureProblem({ type: 'image/png', size: MAX_PICTURE + 1 }), /too big/);
  assert.match(pictureProblem(null), /isn’t a picture/);
  assert.deepEqual(firstImage([{ type: 'text/html' }, { type: 'image/webp', n: 1 }, { type: 'image/png' }]), { type: 'image/webp', n: 1 });
  assert.equal(firstImage([]), null);
  assert.equal(firstImage(undefined), null);
});

test('picture prompt: today’s cards as one numbered list across areas, in order', () => {
  const sections = [
    { name: 'Armenian', cards: [{ body: 'fence\nցանկապատ' }, { body: '**wheat**\nցորեն' }] },
    { name: 'English', cards: [] },
    { name: 'General', cards: [{ body: 'list — список' }] }
  ];
  const t = buildImageText('Make a picture:\n{cards}\nThanks', sections);
  assert.equal(t, 'Make a picture:\n1. fence\n   ցանկապատ\n2. wheat\n   ցորեն\n3. list — список\nThanks\n');
  // no placeholder: the list goes at the end; card text with "{cards}" isn't replaced again
  assert.equal(buildImageText('Draw', [{ name: 'A', cards: [{ body: 'x {cards}' }] }]), 'Draw\n\n1. x {cards}\n');
  assert.match(buildImageText('{cards}', []), /\(no cards\)/);
  assert.equal(imagePromptOf({}), DEFAULT_IMAGE_PROMPT);
  assert.equal(imagePromptOf({ imagePrompt: '  ' }), DEFAULT_IMAGE_PROMPT);
  assert.equal(imagePromptOf({ imagePrompt: 'mine {cards}' }), 'mine {cards}');
  assert.ok(DEFAULT_IMAGE_PROMPT.includes('{cards}'));
});
