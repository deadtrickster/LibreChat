import { useContext, useEffect, useMemo, useState } from 'react';
import { Button } from '@librechat/client';
import { ChatContext, useMessageContext } from '@librechat/chat/react';
import type { TAskFunction } from '@librechat/chat/react';
import { dataService, settleLetibotCardText } from 'librechat-data-provider';
import type { LetibotCardContract } from 'librechat-data-provider';

export type LetibotCardOption = {
  number: number;
  label: string;
  /** `allow_always` is shown but only answerable from a TUI head; this API refuses it. */
  disabled: boolean;
};

export type LetibotCard = {
  kind: 'question' | 'permission';
  options: LetibotCardOption[];
};

const QUESTION = '**The session asks a question**';
const PERMISSION = '**The session needs permission**';
const ALWAYS_NOTE = '_(shown; only answerable from a TUI head)_';
/** A settled card carries one of these lines: its options can no longer be answered here. */
const SETTLED_NOTES = [
  '_(answered in a terminal head)_',
  '_(this card is no longer open)_',
  '_(answered in this chat)_',
];
const CHAT_SETTLED_NOTE = 'answered in this chat';

export function isLetibotCardSettled(text: string): boolean {
  return SETTLED_NOTES.some((note) => text.includes(note));
}

/**
 * A letibot card is markdown in the assistant message: a heading, its prose, numbered options
 * and a closing `Reply with …` line. The numbers stay in the text so a plain OpenAI client can
 * answer by typing one; the buttons are this client's shortcut.
 */
export function parseLetibotCard(text: string): LetibotCard | null {
  if (!text.includes(QUESTION) && !text.includes(PERMISSION)) {
    return null;
  }
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === QUESTION || l.trim() === PERMISSION);
  if (start < 0) {
    return null;
  }
  const kind = lines[start].trim() === QUESTION ? 'question' : 'permission';
  const settled = isLetibotCardSettled(text);
  const options: LetibotCardOption[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('Reply with')) {
      break;
    }
    const m = /^(\d+)\.\s+(.+)$/.exec(line);
    if (!m) {
      continue;
    }
    const number = Number(m[1]);
    const disabled = settled || (kind === 'permission' && m[2].includes(ALWAYS_NOTE));
    const label = m[2].replace(ALWAYS_NOTE, '').trim();
    options.push({ number, label, disabled });
  }
  return options.length > 0 ? { kind, options } : null;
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
 * the buttons are rebuilt from the numbered lines and the prose is kept as the body.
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

function buttonTitle(disabled: boolean, settled: boolean): string | undefined {
  if (settled) {
    return 'This card is settled';
  }
  return disabled ? 'Answer this from a TUI head' : undefined;
}

function CardButtons({
  card,
  ask,
  settled,
}: {
  card: LetibotCard;
  ask: TAskFunction;
  settled: boolean;
}) {
  const [sent, setSent] = useState<number | null>(null);
  return (
    <div
      className="mt-2 flex flex-wrap gap-2"
      data-letibot-card={card.kind}
      data-testid="letibot-card"
    >
      {card.options.map((option) => (
        <Button
          key={option.number}
          size="sm"
          variant="outline"
          disabled={option.disabled || sent !== null}
          title={buttonTitle(option.disabled, settled)}
          onClick={() => {
            setSent(option.number);
            ask({ text: String(option.number) });
          }}
        >
          {option.disabled && !settled ? `${option.label} (TUI head only)` : option.label}
        </Button>
      ))}
    </div>
  );
}

/** The buttons under a letibot question or permission card; nothing outside such a message. */
export default function LetibotCard({ text }: { text: string }) {
  const card = useMemo(() => parseLetibotCard(text), [text]);
  const ctx = useContext(ChatContext);
  if (!card || !ctx) {
    return null;
  }
  return <CardButtons card={card} ask={ctx.ask} settled={isLetibotCardSettled(text)} />;
}

function focusComposer() {
  const el = document.getElementById('prompt-textarea');
  if (el instanceof HTMLElement) {
    el.focus();
  }
}

function statusClass(kind: LetibotCardContract['kind']): string {
  return kind === 'permission' ? 'text-status-warning' : 'text-status-info';
}

/**
 * One card drawn from the JSON contract: a title, the session's reason, the options as buttons
 * and the free-text reply path for a question. A settled card keeps its note and drops buttons.
 */
export function LetibotCardView({
  card,
  fullText,
  onSettled,
}: {
  card: LetibotCardContract;
  fullText?: string;
  onSettled?: (note: string) => void;
}) {
  const ctx = useContext(ChatContext);
  const message = useMessageContext();
  const [settled, setSettled] = useState(card.settled);
  const [note, setNote] = useState(card.note);
  const [sent, setSent] = useState<number | null>(null);

  useEffect(() => {
    setSettled(card.settled);
    setNote(card.note);
  }, [card.settled, card.note]);

  const persist = (next: string) => {
    const conversationId = message.conversationId;
    const messageId = message.messageId;
    if (!conversationId || !messageId || !fullText) {
      return;
    }
    const partIndex = message.partIndex;
    const save =
      partIndex != null
        ? dataService.updateMessageContent({
            conversationId,
            messageId,
            index: partIndex,
            text: next,
          })
        : dataService.updateMessage({
            conversationId,
            messageId,
            model: ctx?.conversation?.model ?? 'gpt-3.5-turbo',
            text: next,
          });
    Promise.resolve(save).catch(() => undefined);
  };

  const answer = (number: number) => {
    if (settled || sent !== null || !ctx) {
      return;
    }
    setSent(number);
    setSettled(true);
    setNote(CHAT_SETTLED_NOTE);
    onSettled?.(CHAT_SETTLED_NOTE);
    ctx.ask({ text: String(number) });
    if (fullText) {
      persist(settleLetibotCardText(fullText, CHAT_SETTLED_NOTE));
    }
  };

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
      {!settled && card.options.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {card.options.map((option) => (
            <Button
              key={option.number}
              size="sm"
              variant="outline"
              disabled={option.disabled || sent !== null}
              title={buttonTitle(option.disabled, settled)}
              data-testid={`letibot-option-${option.number}`}
              onClick={() => answer(option.number)}
            >
              {option.disabled ? `${option.label} (TUI head only)` : option.label}
            </Button>
          ))}
        </div>
      )}
      {!settled && card.options.length > 0 && card.options_note.length > 0 && (
        <p className="text-text-secondary mt-2 text-xs italic">{card.options_note}</p>
      )}
      {!settled && card.reply && (
        <div className="mt-3">
          <Button size="sm" variant="ghost" data-testid="letibot-reply" onClick={focusComposer}>
            {'Reply…'}
          </Button>
          {card.free_text && (
            <span className="text-text-secondary ml-2 text-xs">{'or type your answer below'}</span>
          )}
        </div>
      )}
      {settled && (
        <p className="text-text-secondary mt-2 text-xs italic" data-testid="letibot-card-note">
          {note.length > 0 ? note : 'This card is no longer open'}
        </p>
      )}
    </div>
  );
}
