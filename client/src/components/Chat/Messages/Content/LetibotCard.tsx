import { useEffect, useState } from 'react';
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
  };
}

function statusClass(kind: LetibotCardContract['kind']): string {
  return kind === 'permission' ? 'text-status-warning' : 'text-status-info';
}

/**
 * One card drawn from the JSON contract as read-only history: a title, the session's reason,
 * its numbered options and whether it is still open or was settled. Answering happens in the
 * dock above the composer, which names the card by `req_id`; a message never answers a card.
 */
export function LetibotCardView({ card }: { card: LetibotCardContract }) {
  const [settled, setSettled] = useState(card.settled);
  const [note, setNote] = useState(card.note);

  useEffect(() => {
    setSettled(card.settled);
    setNote(card.note);
  }, [card.settled, card.note]);

  const isQuestion = card.kind === 'question';
  return (
    <div
      className="not-prose border-border-medium bg-surface-secondary my-2 w-full max-w-xl rounded-2xl border p-3 shadow-sm"
      data-letibot-card={card.kind}
      data-testid="letibot-card"
      data-settled={settled ? 'true' : 'false'}
    >
      <div className="flex items-center gap-2">
        <span className={`text-sm ${statusClass(card.kind)}`} aria-hidden="true">
          {isQuestion ? '?' : '!'}
        </span>
        <h3 className="text-text-primary text-sm font-semibold">{card.title}</h3>
      </div>
      {card.body.length > 0 && (
        <p className="text-text-primary mt-1.5 text-sm whitespace-pre-wrap">{card.body}</p>
      )}
      {card.because.length > 0 && (
        <p className="text-text-secondary mt-1 text-xs italic">{card.because}</p>
      )}
      {card.target.length > 0 && (
        <p className="mt-1.5 text-xs">
          <code className="bg-surface-tertiary text-text-primary rounded px-1.5 py-0.5 font-mono">
            {card.target}
          </code>
        </p>
      )}
      {card.options.length > 0 && (
        <ol
          className="text-text-secondary mt-2 list-none space-y-0.5 text-sm"
          data-testid="letibot-card-options"
        >
          {card.options.map((option, position) => (
            <li key={option.number} data-testid={`letibot-card-option-${option.number}`}>
              {`${position + 1}. ${option.label}`}
            </li>
          ))}
        </ol>
      )}
      {card.options_note.length > 0 && (
        <p className="text-text-secondary mt-2 text-xs italic">{card.options_note}</p>
      )}
      <p
        className="text-text-secondary mt-2 text-xs italic"
        data-testid="letibot-card-state"
        data-state={settled ? 'answered' : 'open'}
      >
        {settled ? note || 'This card is no longer open' : 'Open — answer it above the prompt'}
      </p>
    </div>
  );
}
