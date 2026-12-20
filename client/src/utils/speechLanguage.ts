/** Languages a persona speaks; each may have its own voice. */
export const SPEECH_LANGUAGES = ['ru', 'en', 'de'] as const;
export type SpeechLanguage = (typeof SPEECH_LANGUAGES)[number];

const DE_WORDS = new Set(
  (
    'der die das und ist nicht ich ein eine mit auf für sie wir es du dich dir mich ' +
    'mir ja nein was wie wo warum aber auch noch schon sehr gut hallo danke bitte ' +
    'heute morgen hier jetzt kann bin bist sind den dem des zu im von oder wenn ' +
    'dann mein dein heiße'
  ).split(' '),
);

const EN_WORDS = new Set(
  (
    'the and is of to a in for with you it on at this that are be or your my me i ' +
    'we what how where why yes no not but also very good hello hi thanks please ' +
    "today here now can am was have has do does from then if name let let's i'm " +
    "it's there"
  ).split(' '),
);

const CYRILLIC = /\p{Script=Cyrillic}/u;
const LATIN = /\p{Script=Latin}/u;

/**
 * The dominant language of a text: Cyrillic letters against Latin ones, then German against
 * English by common words and umlauts. Code, links and markup count for nothing.
 */
export function detectSpeechLanguage(
  text: string,
  fallback: SpeechLanguage = 'en',
): SpeechLanguage {
  const prose = text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ');
  let cyrillic = 0;
  let latin = 0;
  for (const ch of prose) {
    if (CYRILLIC.test(ch)) {
      cyrillic++;
    } else if (LATIN.test(ch)) {
      latin++;
    }
  }
  if (cyrillic === 0 && latin === 0) {
    return fallback;
  }
  if (cyrillic > latin) {
    return 'ru';
  }
  const words = prose.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  let de = (prose.match(/[äöüß]/gi) ?? []).length * 2;
  let en = 0;
  for (const word of words) {
    if (DE_WORDS.has(word)) {
      de++;
    }
    if (EN_WORDS.has(word)) {
      en++;
    }
  }
  if (de === en) {
    return fallback === 'ru' ? 'en' : fallback;
  }
  return de > en ? 'de' : 'en';
}
