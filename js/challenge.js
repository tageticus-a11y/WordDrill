// Daily translation challenge (pure): the Translate tab copies a prompt that asks an AI for a short English
// sentence built around a word the user already learned (picked at random from an area's archive); the user
// translates it into Armenian in the AI chat and saves the AI's feedback in the tab. The tab has a red dot
// until today's result is saved. Results live in challenge.md (one card per day, id "c" + the date); the
// previous day's stays until the user clears it, so there is no history to track.
// Settings: state.json "challenge" = { on, area, line, words, prompt }; missing values use CHALLENGE_DEFAULTS.

export const DEFAULT_CHALLENGE_PROMPT = `Daily translation challenge. I'm learning Armenian and I'm still a beginner.

1. Write one short, simple English sentence (5 to 10 words) built around this word I have already learned (its meaning is given in English, so don't show me the Armenian): {word}
Build the rest of the sentence from very common, everyday words. Show only the English sentence, then wait for my answer.

2. I will reply with my Armenian translation. Then check it:
- Say whether it is right.
- Give a correct, natural translation (and a common alternative if there is one).
- Put my mistakes in **bold** and explain each one in a few words (spelling, grammar, word choice, word order).
- End with one short tip to remember.
Keep the answer short.`;

// line: the line of an archived card the word is taken from. Armenian cards start with the English meaning,
// so line 1 gives the meaning (nothing is given away); line 2 would give the Armenian word itself.
export const CHALLENGE_DEFAULTS = { on: true, area: 'armenian', line: 1, words: 1 };

const clampInt = (v, min, max, dflt) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt; };

/** The setting in use: { on, area, line, words, prompt (the text in use), custom (a saved prompt) } */
export function challengeOf(state) {
  const s = state && state.challenge && typeof state.challenge === 'object' ? state.challenge : {};
  const custom = typeof s.prompt === 'string' && s.prompt.trim() ? s.prompt : null;
  return {
    on: typeof s.on === 'boolean' ? s.on : CHALLENGE_DEFAULTS.on,
    area: typeof s.area === 'string' && s.area ? s.area : CHALLENGE_DEFAULTS.area,
    line: clampInt(s.line, 1, 9, CHALLENGE_DEFAULTS.line),
    words: clampInt(s.words, 1, 3, CHALLENGE_DEFAULTS.words),
    prompt: custom || DEFAULT_CHALLENGE_PROMPT,
    custom: !!custom
  };
}

/** The prompt with {word} replaced (several words joined with commas); without the placeholder they go at the end */
export function buildChallenge(prompt, words) {
  const list = words.length ? words.join(', ') : '(any simple everyday word)';
  return prompt.includes('{word}') ? prompt.split('{word}').join(list) : prompt.trimEnd() + '\n\nWord: ' + list;
}

/** The id of a day's result in challenge.md */
export const challengeId = date => 'c' + date.replace(/-/g, '');

/** Today's picked words, kept on this device ({date, words}) so copying again gives the same sentence word */
export const challengeWordsFor = (saved, date) =>
  saved && saved.date === date && Array.isArray(saved.words) && saved.words.length ? saved.words : null;
