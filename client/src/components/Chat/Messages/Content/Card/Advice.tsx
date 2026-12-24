/**
 * The guard's verdict on a permission card: one collapsed line (who, what it would do, the first
 * sentence of why) that opens to the rest - who answered, how long it took, the operator's words
 * it cited and the non-answer it gave. A verdict that cites nothing says so.
 */
import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '@librechat/client';
import type { CardAdvice } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

const WOULD_KEY: Record<string, TranslationKeys> = {
  admit: 'com_ui_card_advice_would_admit',
  refuse: 'com_ui_card_advice_would_refuse',
  ask: 'com_ui_card_advice_would_ask',
  unavailable: 'com_ui_card_advice_would_unavailable',
};

/** The first sentence of the basis: the collapsed line is one line. */
export function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const end = flat.search(/[.!?](\s|$)/);
  return end === -1 ? flat : flat.slice(0, end + 1);
}

/** `Oracle would allow` or `Rule would refuse`: who spoke, and what it would do. */
export function adviceVerdict(
  advice: CardAdvice,
  localize: ReturnType<typeof useLocalize>,
): string {
  const who = localize(advice.consulted ? 'com_ui_card_advice_oracle' : 'com_ui_card_advice_rule');
  const key = WOULD_KEY[advice.would];
  const would = key != null ? localize(key) : advice.would;
  return `${who} ${would}`;
}

/** Refuse and unavailable read as a warning; an allow reads quiet. */
const VERDICT_INK: Record<string, string> = {
  admit: 'text-text-secondary',
  refuse: 'text-status-error',
};

const verdictInk = (would: string): string => VERDICT_INK[would] ?? 'text-status-warning';

export function AdviceChip({ advice }: { advice: CardAdvice }) {
  const localize = useLocalize();
  const verdict = adviceVerdict(advice, localize);
  return (
    <span
      data-testid="card-advice-chip"
      data-would={advice.would}
      title={[verdict, advice.basis].filter(Boolean).join(' - ')}
      className={cn(
        'hidden shrink-0 rounded-full px-2 py-0.5 text-xs whitespace-nowrap sm:inline',
        'bg-surface-tertiary',
        verdictInk(advice.would),
      )}
    >
      {verdict}
    </span>
  );
}

export function AdviceBlock({ advice }: { advice: CardAdvice }) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const verdict = adviceVerdict(advice, localize);
  const basis = firstSentence(advice.basis);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div data-testid="card-advice" data-would={advice.would} data-open={open ? 'true' : 'false'}>
      <button
        type="button"
        data-testid="card-advice-toggle"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className="hover:bg-surface-tertiary mt-1.5 flex min-h-10 w-full min-w-0 items-center gap-1.5 rounded-md text-left text-xs md:min-h-0"
      >
        <Chevron className="text-text-secondary h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className={cn('shrink-0 font-medium', verdictInk(advice.would))}>{verdict}</span>
        {!open && basis !== '' && (
          <span data-testid="card-advice-basis" className="text-text-secondary min-w-0 truncate">
            {`- ${basis}`}
          </span>
        )}
      </button>
      {open && (
        <div
          data-testid="card-advice-detail"
          className="border-border-light text-text-secondary mt-1 ml-5 flex flex-col gap-1 border-l pl-2 text-xs"
        >
          {advice.basis.trim() !== '' && (
            <p
              data-testid="card-advice-basis-whole"
              className="text-text-primary whitespace-pre-wrap"
            >
              {advice.basis.trim()}
            </p>
          )}
          <p data-testid="card-advice-by">
            {localize('com_ui_card_advice_by', {
              by: advice.by || '-',
              ms: String(advice.latencyMs),
            })}
          </p>
          {advice.unsure != null && (
            <p data-testid="card-advice-unsure" className="text-status-warning">
              {localize('com_ui_card_advice_unsure', { why: advice.unsure })}
            </p>
          )}
          {advice.cites.length === 0 ? (
            <p data-testid="card-advice-cites-none" className="text-status-warning font-medium">
              {localize('com_ui_card_advice_cites_none')}
            </p>
          ) : (
            <ul data-testid="card-advice-cites" className="flex flex-col gap-0.5">
              {advice.cites.map((cite, index) => (
                <li key={`${index}:${cite}`} className="break-words italic">
                  {`"${cite}"`}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
