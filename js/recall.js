// Recall practice (pure): the cards typed from memory before Today's list is shown, the text copied for an AI
// spelling check, and what is typed under each collapsed Weekly check card. The typing itself stays in this
// browser (localStorage); each checked round is also kept as an attempt in attempts.md (Dropbox, see ops.js
// attemptOps) until a card is remembered, so the AI can compare with earlier attempts.

import { plainText } from './markdown.js';

// {typed}, {cards} and {previous} are replaced; the text between {if previous} and {end} is left out when there are
// no earlier attempts (the first round after a card was remembered, or when they are switched off).
export const DEFAULT_CHECK_PROMPT = `I'm memorizing words and phrases (Armenian, English, Russian). Below is what I just typed from memory, and the real cards.

Match each typed entry to its card yourself: the order may differ, and some cards may be missing because I couldn't recall them.
For each typed entry, say whether it is right. If not, write the correct version and put the wrong or missing letters in **bold**.
Then list the cards I didn't recall at all.
Ignore formatting, punctuation and letter case unless they change the meaning.
Sometimes I invent or slightly change the sentences in usage examples. Don't treat that as a mistake: check the spelling, the grammar and whether the sentence sounds natural, and give me feedback on that instead of comparing it with the original.
For misspelled words, give a short tip on how to memorize the correct spelling (a sound-alike, a visual hook, or anything else).
{if previous}
I have practised these cards before; my earlier attempts are below, oldest first. After the check, add a short "Progress" part:
- Learned: what I got wrong or missed before and got right now.
- Still wrong: mistakes I keep making (the same word, the same letters), so I can focus on them; give these a different memory tip than before.
- New mistakes: what I got right before but wrong now.
- One line on the overall trend.
{end}
Keep the answer short.

What I typed now:
{typed}
{if previous}
My earlier attempts:
{previous}
{end}
The cards:
{cards}`;

/** The prompt from state.json (Settings), or the default one */
export const promptOf = state => (state && typeof state.aiPrompt === 'string' && state.aiPrompt.trim()) ? state.aiPrompt : DEFAULT_CHECK_PROMPT;

/** Shortcut for Copy for AI check (state.json aiShortcut; '' = none), in the format of shortcutOf (js/timer.js) */
export const DEFAULT_COPY_SHORTCUT = 'Ctrl+Shift+Digit1';
export const copyShortcutOf = state => (state && typeof state.aiShortcut === 'string' ? state.aiShortcut : DEFAULT_COPY_SHORTCUT);

/** Today's typed cards: the saved ones if they are from this date, otherwise a fresh empty list */
export function recallFor(saved, date) {
  if (saved && saved.date === date && Array.isArray(saved.items)) return saved;
  return { date, items: [] };
}

/** Weekly check: text typed per card id ({ date, byId }), kept for this date only */
export function checkTypedFor(saved, date) {
  if (saved && saved.date === date && saved.byId && typeof saved.byId === 'object') return saved;
  return { date, byId: {} };
}

/** Typed entries that have text */
export const typedTexts = recall => recall.items.map(i => String(i.text || '').trim()).filter(Boolean);

// The picture prompt (Today → Picture → Copy picture prompt): state.json "imagePrompt", null or empty = the default.
// {cards} is replaced with today's cards as one numbered list in order (all areas), so the scenes follow it.
export const DEFAULT_IMAGE_PROMPT = `Create one picture that helps me memorize the words and phrases listed below (Armenian, English, Russian).
- Turn each item into a vivid, concrete scene or object that shows its meaning.
- Link them into one continuous chain in the given order: each scene grows out of the previous one, intertwined with it, so the whole picture reads from top to bottom or from left to right.
- Make it memorable: exaggerated, a little funny, bright colours, clear shapes.
- Put a small number (1, 2, 3…) next to each scene, matching the list. Don't write any other text or letters in the picture.

{cards}`;
export const imagePromptOf = state => (state && typeof state.imagePrompt === 'string' && state.imagePrompt.trim()) ? state.imagePrompt : DEFAULT_IMAGE_PROMPT;
/** The picture prompt with today's cards (sections: [{ name, cards: [{ body }] }]) as one numbered list */
export function buildImageText(prompt, sections) {
  const items = sections.flatMap(s => s.cards.map(c => plainText(c.body).trim())).filter(Boolean);
  const list = items.length ? numbered(items) : '(no cards)';
  let p = String(prompt || '');
  const has = p.includes('{cards}');
  p = p.replace(/\{cards\}/g, () => list);
  if (!has) p += '\n\n' + list;
  return p.trim() + '\n';
}

// "1. first line" with the following lines indented under it
const numbered = texts => texts.map((t, i) => {
  const lines = t.split('\n').map(l => l.trimEnd()).filter(l => l.trim());
  const pad = ' '.repeat(String(i + 1).length + 2);
  return (i + 1) + '. ' + lines.map((l, j) => (j ? pad : '') + l).join('\n');
}).join('\n');

/** The body of an attempt card (attempts.md): the typed entries as a numbered list */
export const attemptBody = typed => numbered(typed);
/** Earlier attempts (attempt cards) as the text for {previous}, oldest first: "Attempt 1 (2026-12-10 08:15):\n1. …" */
export function previousText(cards) {
  return cards.slice().sort((a, b) => String((a.meta || {}).at || '').localeCompare(String((b.meta || {}).at || '')))
    .map((c, i) => 'Attempt ' + (i + 1) + ((c.meta || {}).at ? ' (' + c.meta.at + ')' : '') + ':\n' + String(c.body || '').trim())
    .join('\n\n');
}

/**
 * The text for the AI check. sections: [{ name, cards: [{ body }] }]; previous: the earlier attempts as text
 * (previousText) or '' for none.
 * {typed}, {cards} and {previous} in the prompt mark where the lists go; without them the lists are added at the
 * end. Text between {if previous} and {end} is kept only when there are earlier attempts.
 */
export function buildCheckText(prompt, typed, sections, previous = '') {
  const typedText = typed.length ? numbered(typed) : '(nothing typed)';
  const cardsText = sections.filter(s => s.cards.length)
    .map(s => (s.name ? s.name + ':\n' : '') + numbered(s.cards.map(c => plainText(c.body))))
    .join('\n\n') || '(no cards)';
  const prev = String(previous || '').trim();
  let p = String(prompt || '').replace(/\{if previous\}([\s\S]*?)\{end\}/g, (m, inner) => (prev ? inner : ''));
  const hasTyped = p.includes('{typed}'), hasCards = p.includes('{cards}'), hasPrev = p.includes('{previous}');
  p = p.replace(/\n{3,}/g, '\n\n');   // where a left-out block was (before the lists go in: they have no empty lines)
  // one pass: card text may contain "{cards}"
  p = p.replace(/\{typed\}|\{cards\}|\{previous\}/g, m => (m === '{typed}' ? typedText : m === '{cards}' ? cardsText : prev || '(none)'));
  if (!hasTyped) p += '\n\nWhat I typed:\n' + typedText;
  if (prev && !hasPrev) p += '\n\nMy earlier attempts (oldest first):\n' + prev;
  if (!hasCards) p += '\n\nThe cards:\n' + cardsText;
  return p.trim() + '\n';
}
