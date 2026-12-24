/**
 * Old card messages: a fence-less card that only carries the markdown fallback head-api wrote for
 * plain OpenAI clients. The fence reader (until the parts mapper reads stored messages) cannot
 * rebuild its options, so they are read from the numbered lines; the shared card then draws it.
 */
import type { LetibotCardContract } from 'librechat-data-provider';

const QUESTION = '**The session asks a question**';
const PERMISSION = '**The session needs permission**';
const ALWAYS_NOTE = '_(shown; only answerable from a TUI head)_';
/** A settled card carries one of these lines: it is history now. */
const SETTLED_NOTES = [
  '_(answered in a terminal head)_',
  '_(this card is no longer open)_',
  '_(answered in this chat)_',
];

export function isLetibotCardSettled(text: string): boolean {
  return SETTLED_NOTES.some((note) => text.includes(note));
}

function settledNote(text: string): string {
  for (const note of SETTLED_NOTES) {
    if (text.includes(note)) {
      return note.replace(/^_\(/, '').replace(/\)_$/, '');
    }
  }
  return '';
}

/**
 * The same card from an older message that only has the markdown fallback: no JSON fence, so
 * the options are rebuilt from the numbered lines and the prose is kept as the body.
 */
export function legacyCardContract(text: string): LetibotCardContract | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => l.trim() === QUESTION || l.trim() === PERMISSION);
  if (start < 0) {
    return null;
  }
  const kind = lines[start].trim() === QUESTION ? 'question' : 'permission';
  const settled = isLetibotCardSettled(text);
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
  };
}

/** head-api's id for the card a message holds, when the notify route stamped it; else empty. */
export function letibotReqIdOf(
  message: { metadata?: Record<string, unknown> } | undefined,
): string {
  const reqId = message?.metadata?.letibotReqId;
  return typeof reqId === 'string' ? reqId.trim() : '';
}
