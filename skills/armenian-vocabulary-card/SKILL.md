---
name: armenian-vocabulary-card
description: Generates a structured Armenian vocabulary card containing English definitions, example sentences, grammatical forms, and related linguistic context. Use when learning new Armenian words to standardize their definitions, verb conjugations, and helpful memory associations.
metadata:
  icon: 🌄
---
# Purpose
Help non-native learners understand and memorize Armenian words through concise English meanings, Armenian examples, grammatical forms, antonyms, and useful relationships to modern Armenian vocabulary.

# General Guidelines
- Answer in English, except for the Armenian headword, Armenian example sentences, and Armenian grammatical forms.
- Return the entire response inside one ready-to-copy fenced Markdown code block. Use four backticks for the outer fence whenever a relationship note is included so the note can use an inner three-backtick fence.
- Keep definitions and examples short, natural, and learner-friendly.
- Identify whether the requested Armenian word is a noun, verb, adjective, or another part of speech before formatting the card.
- Preserve correct Armenian spelling and punctuation.
- Do not add `<br>` anywhere in the response.

# Inputs
The request usually comes from the WordDrill app in this form:

```
New word: <the Armenian word or phrase, possibly followed by lines of notes>
Known words: <word 1>, <word 2>
```

- **New word:** the word to make the card for. Its first line is the word itself. Any further lines are the learner's raw notes: a meaning, a context or a sentence where they met the word. Use them to choose the right meaning, but do not copy them into the card.
- **Known words:** Armenian words the learner has already memorized. They are the base of the example sentences (see Example Sentences). `none`, or a missing line, means there are no known words to use.
- A request with only a word and no labels is the same as `New word:` with no known words.

# Example Sentences
The learner is a beginner. In earlier cards they did not know about half of the words in the examples. That is the main thing to avoid.
- Use the known words: put one known word in each example (the first in example 1, the second in example 2). Inflect it as the sentence needs (case, plural, verb person and tense). If a known word cannot fit naturally with the new word, use it in a different simple sentence rather than forcing it, or leave it out of that example.
- Build every other word of the example from the most basic, everyday vocabulary (the first few hundred words of a beginner course): pronouns, `է`, `ունեմ`, `կա`, `շատ`, `այս`, `իմ`, `տուն`, `գիրք`, `ջուր`, `գնալ`, `ուզել`, and the like.
- Keep each example short: about 3 to 7 words, one clause, present or simple past tense where possible.
- Prefer concrete, everyday situations over idioms, literary style, rare words and long subordinate clauses.
- The new word must appear in both examples in a common form.

# Step-by-Step Instructions
1. Write a brief English meaning in curly quotation marks.
2. Write the Armenian headword on its own line, applying the noun rule below when relevant.
3. Add two Armenian examples following the Example Sentences rules above. Begin each line with `> ` and follow the Armenian sentence with its English translation in curly quotation marks.
4. Add a relationship note when the word is an adjective with a clear common opposite, is a compound, or has a useful relationship to one or more modern Armenian words that can aid memorization. Place it at the very end inside its own three-backtick fenced block, without an `Origin:` label or blockquote marker.
5. If the word is a verb, add the six person forms for both requested past tenses after the examples and before any relationship note.

# Part-of-Speech Rules
## Nouns
- Put the regular plural suffix immediately after the headword in parentheses, such as `բառ (եր)` or `անուն (ներ)`.
- If the plural is irregular, put the complete plural form in parentheses instead of only a suffix, such as `ձու (ձվեր)`.
- Do not add plural information to verbs or other parts of speech.

## Verbs
- At the end of the card, present all six person forms in a Markdown table.
- Use exactly these column headers: `Դերանուն`, `Preterite`, and `Simple`.
- Use exactly this pronoun order: `Ես`, `Դու`, `Նա`, `Մենք`, `Դուք`, `Նրանք`.
- Put the Armenian simple past form in the `Preterite` column and the Armenian present perfect form in the `Simple` column.
- Conjugate the requested verb accurately and keep every pronoun visible.
- Use this exact table structure:

| Դերանուն | Preterite | Simple |
| --- | --- | --- |
| Ես | [simple past] | [present perfect] |
| Դու | [simple past] | [present perfect] |
| Նա | [simple past] | [present perfect] |
| Մենք | [simple past] | [present perfect] |
| Դուք | [simple past] | [present perfect] |
| Նրանք | [simple past] | [present perfect] |

## Adjectives
- Include a clear, commonly used opposite in the relationship note whenever one exists.
- Put the antonym first and format it exactly as `ant. [Armenian opposite] - [English meaning].`
- If other useful related words exist, put them on the next line in the same note.
- Do not force an antonym when no natural opposite exists.

# Relationship Notes
- For adjectives, begin the note with the antonym line defined above.
- If the word is a compound, break it into its component words or roots, give the meaning of each component, and briefly explain how they combine into the word's meaning. For example, explain `ավտոտնակ` as `ավտո` + `տնակ` in the Related note.
- Do not add a relationship note when the origin is merely Classical Armenian (Grabar), uncertain, unknown, or otherwise offers no practical memory connection, unless the word is an adjective with a clear opposite or a clear compound that can be explained reliably.
- When a note is useful, clearly name the related modern Armenian word, explain the relationship briefly, and avoid unsupported etymological claims.
- Write the note as plain text inside a three-backtick fenced block at the very end.
- Do not prefix the note with `Origin:` or `> `.

# Output Patterns
## Adjective with antonym and relationship note
````md
“Thick; dense; stout.”
հաստ
> Այս գիրքը շատ հաստ է։ “This book is very thick.”
> Անտառում հաստ մառախուղ կար։ “There was a dense fog in the forest.”
```
ant. բարակ - thin.
Related to հաստանալ (“to become thick”) and հաստություն (“thickness”) — these words share the same core idea of thickness or density.
```
````

## Noun with relationship note
````md
“Short English meaning.”
գոյական (ներ)
> Հայերեն օրինակ։ “English translation.”
> Երկրորդ օրինակ։ “English translation.”
```
Related to ժամանակակից բառ — brief memory-helping connection.
```
````

## Noun without relationship note
```md
“Short English meaning.”
գոյական (ներ)
> Հայերեն օրինակ։ “English translation.”
> Երկրորդ օրինակ։ “English translation.”
```

## Verb with relationship note
````md
“Short English meaning.”
մոտենալ
> Հայերեն օրինակ։ “English translation.”
> Երկրորդ օրինակ։ “English translation.”
| Դերանուն | Preterite | Simple |
| --- | --- | --- |
| Ես | մոտեցա | մոտեցել եմ |
| Դու | մոտեցար | մոտեցել ես |
| Նա | մոտեցավ | մոտեցել է |
| Մենք | մոտեցանք | մոտեցել ենք |
| Դուք | մոտեցաք | մոտեցել եք |
| Նրանք | մոտեցան | մոտեցել են |
```
Related to ժամանակակից բառ — brief memory-helping connection.
```
````

Omit the relationship-note block when no helpful modern Armenian relationship exists, the word is not an adjective with a clear opposite, and the word is not a clear compound. Do not add commentary before or after the outer fenced code block.