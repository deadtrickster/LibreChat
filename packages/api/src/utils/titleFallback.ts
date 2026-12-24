/**
 * Guards an automatic chat title. A message with too little to name makes a titler echo its own
 * instructions ("Title Conversation"), so such a chat is named by its own first words instead.
 */

/** Words of a titler's instructions that a title only carries when the message used them too. */
const INSTRUCTION_WORDS =
  /\b(?:titles?|conversations?|concise|summary|summari[sz]e|untitled|words?|punctuation)\b|заголов\p{L}*|назван\p{L}*|разговор\p{L}*|бесед\p{L}*/giu;

/** The message's words, without code fences and addresses. */
export function messageWords(text: string): string[] {
  const plain = (text ?? '').replace(/```[\s\S]*?```/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  return plain.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
}

/** Too little for a model to name: fewer than three different words, or fewer than eight letters. */
export function isLowContentMessage(text: string): boolean {
  const words = messageWords(text);
  const distinct = new Set(words.map((word) => word.toLowerCase()));
  return distinct.size < 3 || words.join('').length < 8;
}

/** The message's first words as a title: at most six words and forty characters. */
export function firstWordsTitle(text: string, maxWords = 6, maxChars = 40): string {
  const words = messageWords(text).slice(0, maxWords);
  let title = '';
  for (const word of words) {
    const next = title === '' ? word : `${title} ${word}`;
    if ([...next].length > maxChars) {
      break;
    }
    title = next;
  }
  if (title === '' && words.length > 0) {
    title = [...words[0]].slice(0, maxChars).join('');
  }
  return title === '' ? '' : title.charAt(0).toUpperCase() + title.slice(1);
}

/**
 * Whether the title is the instructions talking: two of their words the message never used, or
 * nothing but their words. One such word in an ordinary title ("Book Title Ideas") is kept.
 */
export function echoesTitleInstructions(title: string, text: string): boolean {
  const message = (text ?? '').toLowerCase();
  const echoed = [...(title ?? '').matchAll(INSTRUCTION_WORDS)].filter(
    (match) => !message.includes(match[0].toLowerCase()),
  );
  if (echoed.length >= 2) {
    return true;
  }
  /* Hyphens split here: `BLOCKED-TITLE` is two words, one of them the instructions'. */
  const words = (title ?? '').match(/[\p{L}\p{N}]+/gu) ?? [];
  return echoed.length > 0 && echoed.length === words.length;
}

/**
 * The title to keep for a model's answer: the answer itself, or the message's first words when
 * the answer echoes the instructions. Empty when neither gives a usable title.
 */
export function guardGeneratedTitle(text: string, title: string | null | undefined): string {
  const candidate = (title ?? '').trim();
  if (candidate !== '' && !echoesTitleInstructions(candidate, text)) {
    return candidate;
  }
  return firstWordsTitle(text);
}
