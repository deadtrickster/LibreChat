import { useSetAtom } from 'jotai';
import type { LetibotCardContract } from 'librechat-data-provider';
import { cn } from '@librechat/client';
import { letibotCardRequestAtom } from '~/components/Letibot/state';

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

function statusClass(kind: LetibotCardContract['kind']): string {
  return kind === 'permission' ? 'text-status-warning' : 'text-status-info';
}

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, ' ').trim();

/** The line shows the card's question; a card with no question of its own shows its title. */
function lineText(card: LetibotCardContract): string {
  return oneLine(card.body) || card.title;
}

/** What the line leaves out, for the tooltip: title, reason, target, and where it was answered. */
function tooltip(card: LetibotCardContract): string {
  const text = lineText(card);
  return [
    card.title !== text ? card.title : '',
    oneLine(card.because),
    card.target,
    card.settled ? card.note : '',
  ]
    .filter(Boolean)
    .join(' — ');
}

/** The line's state chip: `open`, `answered`, or `answered: <choice>` where the chat knows it. */
function stateChip(card: LetibotCardContract): string {
  if (!card.settled) {
    return 'open';
  }
  return card.answer ? `answered: ${oneLine(card.answer)}` : 'answered';
}

export type LetibotCardViewProps = {
  card: LetibotCardContract;
  /** head-api's id for the card, when the message carries it (`metadata.letibotReqId`). */
  reqId?: string;
  /** The conversation the message is in: its composer's dock is the one to open the card in. */
  conversationId?: string | null;
  /** The fence is still streaming: the same line, not yet a card the dock holds. */
  streaming?: boolean;
};

/**
 * A card in a message is one compact line, as in a terminal head: an icon, the question cut to
 * one line, and its state. An open card is a button that shows it in the dock above the composer,
 * which answers it by `req_id`; a settled one is history and names what was answered. The options
 * and the reason stay in the dock and the tooltip.
 */
export function LetibotCardView({
  card,
  reqId = '',
  conversationId = null,
  streaming = false,
}: LetibotCardViewProps) {
  const requestCard = useSetAtom(letibotCardRequestAtom);
  const settled = card.settled;
  const text = lineText(card);
  const chip = stateChip(card);

  const content = (
    <>
      <span
        className={cn('shrink-0 text-sm font-semibold', statusClass(card.kind))}
        aria-hidden="true"
      >
        {card.kind === 'question' ? '?' : '!'}
      </span>
      <span data-testid="letibot-card-text" className="text-text-primary min-w-0 flex-1 truncate">
        {text}
      </span>
      <span
        data-testid="letibot-card-state"
        data-state={settled ? 'answered' : 'open'}
        title={settled ? card.note : undefined}
        className={cn(
          'shrink-0 rounded-full px-2 py-0.5 text-xs whitespace-nowrap',
          settled
            ? 'bg-surface-tertiary text-text-secondary'
            : 'bg-status-warning/15 text-status-warning',
        )}
      >
        {chip}
      </span>
    </>
  );

  const identity = {
    'data-testid': 'letibot-card',
    'data-letibot-card': card.kind,
    'data-settled': settled ? 'true' : 'false',
    'data-req-id': reqId || undefined,
    'data-streaming': streaming ? 'true' : undefined,
    title: tooltip(card),
    className: 'not-prose my-1 flex min-h-10 w-full items-center gap-2 text-sm md:min-h-0',
  };

  if (settled || streaming) {
    return <div {...identity}>{content}</div>;
  }
  return (
    <button
      type="button"
      {...identity}
      aria-label={`Show the card: ${text}`}
      onClick={() =>
        requestCard({
          conversationId: conversationId ?? '',
          at: Date.now(),
          reqId,
          kind: card.kind,
          title: card.title,
          body: card.body,
        })
      }
      className={cn(
        identity.className,
        'hover:bg-surface-tertiary -mx-2 rounded-lg px-2 py-0.5 text-left',
      )}
    >
      {content}
    </button>
  );
}
