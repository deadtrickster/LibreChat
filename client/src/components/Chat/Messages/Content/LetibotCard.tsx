import { useContext, useMemo, useState } from 'react';
import { Button } from '@librechat/client';
import { ChatContext } from '@librechat/chat/react';
import type { TAskFunction } from '@librechat/chat/react';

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
const SETTLED_NOTES = ['_(answered in a terminal head)_', '_(this card is no longer open)_'];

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
