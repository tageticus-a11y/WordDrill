// "Card prompt" (pure): on a queue note (Preparation → Queue), copies a prompt for an AI (the user's Gemini skill)
// that turns the note into a card, with a few words the user already learned (picked at random from the area's
// archive) to use in the example sentences, so the examples are made of familiar words.
// Settings per area: state.json "cardPrompts" = { <area key>: { on, line, known, prompt } }. An area without an
// entry uses the default: on for the Armenian area (key "armenian"), off for the others.

import { plainText } from './markdown.js';

export const DEFAULT_CARD_PROMPT = `New word: {word}
Known words: {known}`;

// line: which line of an archived card holds the word (Armenian cards start with the English meaning, so 2;
// an English card would be 1); known: how many learned words to pick
export const CARD_PROMPT_DEFAULTS = { armenian: { on: true, line: 2, known: 2 } };
const OFF = { on: false, line: 1, known: 2 };

const clampInt = (v, min, max, dflt) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt; };

/** The setting of one area: { on, line, known, prompt (the text in use), custom (a saved prompt) } */
export function cardPromptOf(state, key) {
  const all = state && state.cardPrompts && typeof state.cardPrompts === 'object' ? state.cardPrompts : {};
  const base = CARD_PROMPT_DEFAULTS[key] || OFF;
  const saved = all[key] && typeof all[key] === 'object' ? all[key] : {};
  const custom = typeof saved.prompt === 'string' && saved.prompt.trim() ? saved.prompt : null;
  return {
    on: typeof saved.on === 'boolean' ? saved.on : base.on,
    line: clampInt(saved.line, 1, 9, base.line),
    known: clampInt(saved.known, 0, 5, base.known),
    prompt: custom || DEFAULT_CARD_PROMPT,
    custom: !!custom
  };
}

/**
 * The word of a card: its line-th non-empty line (as plain text), without what is in brackets (a plural ending
 * like "(ներ)"), quotes, and the punctuation at its ends. '' when there is no such line or it is too long to be
 * a word or a short phrase.
 */
export function wordOf(body, line) {
  const lines = plainText(String(body || '')).split('\n').map(l => l.trim()).filter(Boolean);
  let w = lines[line - 1] || '';
  w = w.replace(/\s*[(（\[][^)）\]]*[)）\]]/g, '')              // (ներ), (ձվեր), [notes]
    .replace(/^[\s“”"«»„'‘’]+|[\s“”"«»„'‘’]+$/g, '')          // quotes
    .replace(/^[\s.,;:!?։՝՞՜—-]+|[\s.,;:!?։՝՞՜—-]+$/g, '')   // punctuation at the ends (Armenian too)
    .replace(/\s+/g, ' ').trim();
  return w.length > 40 ? '' : w;
}

/**
 * Picks n learned words at random, each from a different file where possible, then from different cards.
 * pools: [{ path, words: [string] }] (a file's words); exclude: a word not to pick (the new one). rand: () => 0…1.
 */
export function pickKnown(pools, n, exclude = '', rand = Math.random) {
  const skip = new Set([String(exclude).trim().toLowerCase()]);
  const left = pools.map(p => ({ path: p.path, words: [...new Set(p.words.filter(Boolean))] })).filter(p => p.words.length);
  const out = [];
  const take = p => {
    const ok = p.words.filter(w => !skip.has(w.toLowerCase()));
    if (!ok.length) return false;
    const w = ok[Math.floor(rand() * ok.length)];
    skip.add(w.toLowerCase());
    out.push(w);
    return true;
  };
  // one word per file, the files in random order; then more from any file
  for (const p of shuffle(left, rand)) { if (out.length >= n) break; take(p); }
  while (out.length < n && left.some(p => p.words.some(w => !skip.has(w.toLowerCase())))) take(left[Math.floor(rand() * left.length)]);
  return out;
}
const shuffle = (xs, rand) => {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

/** The prompt with {word} (the note's text) and {known} (the picked words, comma-separated) */
export function buildCardPrompt(prompt, word, known) {
  const knownText = known.length ? known.join(', ') : 'none';
  let p = String(prompt || DEFAULT_CARD_PROMPT);
  const hasWord = p.includes('{word}'), hasKnown = p.includes('{known}');
  p = p.replace(/\{word\}|\{known\}/g, m => (m === '{word}' ? String(word).trim() : knownText));
  if (!hasWord) p += '\n\nNew word: ' + String(word).trim();
  if (!hasKnown) p += '\nKnown words: ' + knownText;
  return p.trim() + '\n';
}
