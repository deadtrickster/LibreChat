/**
 * Old card messages: a fence-less card that carries only the markdown fallback head-api wrote for
 * plain OpenAI clients. Its options are read back from the numbered lines, and the read path
 * hands the browser the shared card part instead of the markdown.
 */
import { ContentTypes, cardFromLetibotContract } from 'librechat-data-provider';
import type { CardContentPart, LetibotCardContract } from 'librechat-data-provider';

export const LETIBOT_LEGACY_QUESTION = '**The session asks a question**';
export const LETIBOT_LEGACY_PERMISSION = '**The session needs permission**';
const ALWAYS_NOTE = '_(shown; only answerable from a TUI head)_';
/** A settled card carries one of these lines: it is history now. */
const SETTLED_NOTES = [
  '_(answered in a terminal head)_',
  '_(this card is no longer open)_',
  '_(answered in this chat)_',
];

/** Whether a text may hold a fence-less card: the cheap test before the parse. */
export function hasLegacyCardHead(text: string): boolean {
  return text.includes(LETIBOT_LEGACY_QUESTION) || text.includes(LETIBOT_LEGACY_PERMISSION);
}

function settledNote(text: string): string {
  for (const note of SETTLED_NOTES) {
    if (text.includes(note)) {
      return note.replace(/^_\(/, '').replace(/\)_$/, '');
    }
  }
  return '';
}

/** The card a fence-less message holds, and the line it starts on; null when there is none. */
export function legacyCardContract(
  text: string,
): { contract: LetibotCardContract; start: number } | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex(
    (l) => l.trim() === LETIBOT_LEGACY_QUESTION || l.trim() === LETIBOT_LEGACY_PERMISSION,
  );
  if (start < 0) {
    return null;
  }
  const kind = lines[start].trim() === LETIBOT_LEGACY_QUESTION ? 'question' : 'permission';
  const settled = SETTLED_NOTES.some((note) => text.includes(note));
  const body: string[] = [];
  const options: LetibotCardContract['options'] = [];
  let because = '';
  let target = '';
  let optionsNote = '';
  let inOptions = false;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('Reply with')) {
      break;
    }
    const m = /^(\d+)\.\s+(.+)$/.exec(line);
    if (m) {
      inOptions = true;
      const always = m[2].includes(ALWAYS_NOTE);
      options.push({
        number: Number(m[1]),
        label: m[2].replace(ALWAYS_NOTE, '').trim(),
        option_id: null,
        kind: kind === 'question' ? 'choice' : 'legacy',
        disabled: settled || (kind === 'permission' && always),
      });
      continue;
    }
    if (line.length === 0 || SETTLED_NOTES.includes(line)) {
      continue;
    }
    if (line.startsWith('_') && line.endsWith('_')) {
      const inner = line.slice(1, -1).trim();
      if (inOptions) {
        optionsNote = inner;
      } else if (!because) {
        because = inner;
      }
      continue;
    }
    if (kind === 'permission' && line.startsWith('`') && line.endsWith('`')) {
      target = line.slice(1, -1).trim();
      continue;
    }
    if (!inOptions) {
      body.push(line);
    }
  }
  if (options.length === 0 && body.length === 0 && !target) {
    return null;
  }
  return {
    start,
    contract: {
      version: 1,
      kind,
      title: kind === 'question' ? 'The session asks a question' : 'The session needs permission',
      body: body.join('\n').trim(),
      because,
      target,
      options,
      options_note: optionsNote,
      reply: kind === 'question',
      free_text: kind === 'question',
      settled,
      note: settledNote(text),
      answer: '',
    },
  };
}

/**
 * A fence-less card message as parts: the prose before the card's head, then the card. Whatever
 * follows the card is its own fallback and is dropped. Null when the text holds no card.
 */
export function legacyCardParts(
  text: string,
  reqId = '',
): Array<{ type: ContentTypes.TEXT; text: string } | CardContentPart> | null {
  const found = legacyCardContract(text);
  if (!found) {
    return null;
  }
  const before = text.replace(/\r\n/g, '\n').split('\n').slice(0, found.start).join('\n').trim();
  const card: CardContentPart = {
    type: ContentTypes.CARD,
    card: cardFromLetibotContract(found.contract, { reqId }),
  };
  return before.length > 0 ? [{ type: ContentTypes.TEXT, text: before }, card] : [card];
}
