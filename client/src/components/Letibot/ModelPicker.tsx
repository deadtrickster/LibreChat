import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Search } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  Popover,
  PopoverContent,
  PopoverPortal,
  PopoverTrigger,
  cn,
  disabledInkClasses,
} from '@librechat/client';
import { formatLetibotTokens } from 'librechat-data-provider';
import type { LetibotModelOption, LetibotModelWhen } from 'librechat-data-provider';
import type { ReactElement } from 'react';
import type { PickerRow, PickerSection } from './modelPicker';
import { isAvailable, pickerRows, readRecentModels } from './modelPicker';
import { useLocalize } from '~/hooks';

type Localize = ReturnType<typeof useLocalize>;

export type ModelPickerProps = {
  models: LetibotModelOption[];
  current: string;
  state: 'loading' | 'error' | 'ready';
  busy: boolean;
  when: LetibotModelWhen;
  onPick: (id: string) => void;
  onWhen: (when: LetibotModelWhen) => void;
  onRetry: () => void;
  /** A phone does not raise its keyboard over the list the moment the picker opens. */
  autoFocusSearch: boolean;
};

const SECTION_LABEL: Record<PickerSection, Parameters<Localize>[0]> = {
  recent: 'com_ui_letibot_models_recent',
  self: 'com_ui_letibot_self_hosted',
  cloud: 'com_ui_letibot_cloud',
};

/** A row's box: a phone's 40px tap target, a desktop's tighter line. */
const ROW = cn(
  'flex h-10 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-start text-sm outline-none md:h-8 hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring-primary disabled:cursor-not-allowed disabled:opacity-60',
  disabledInkClasses,
);

function ModelRow({
  row,
  busy,
  localize,
  onPick,
}: {
  row: Extract<PickerRow, { kind: 'model' }>;
  busy: boolean;
  localize: Localize;
  onPick: (id: string) => void;
}) {
  const { model, current, nested } = row;
  const window = formatLetibotTokens(model.window);
  const down = !isAvailable(model);
  const name = [
    model.label,
    window !== '' ? `${window} context` : '',
    down ? localize('com_ui_letibot_model_down') : '',
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <button
      type="button"
      role="radio"
      aria-checked={current}
      aria-label={name}
      data-testid={`letibot-llm-${model.id}`}
      data-picker-row=""
      data-available={down ? 'false' : undefined}
      disabled={busy || down}
      onClick={() => onPick(model.id)}
      className={cn(ROW, nested && 'ps-6')}
    >
      <span className={cn('min-w-0 flex-1 truncate', down && 'text-text-tertiary')}>
        {model.label}
      </span>
      {down && (
        <span className="text-text-tertiary shrink-0 text-xs">
          {localize('com_ui_letibot_model_down')}
        </span>
      )}
      {window !== '' && (
        <span className="text-text-tertiary shrink-0 text-xs tabular-nums">{window}</span>
      )}
      <Check
        aria-hidden="true"
        className={cn('size-4 shrink-0', current ? 'text-text-primary' : 'opacity-0')}
      />
    </button>
  );
}

function GroupRow({
  row,
  onToggle,
}: {
  row: Extract<PickerRow, { kind: 'group' }>;
  onToggle: (key: string) => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={row.expanded}
      data-testid={`letibot-llm-group-${row.key}`}
      data-picker-row=""
      onClick={() => onToggle(row.key)}
      className={ROW}
    >
      <ChevronRight
        aria-hidden="true"
        className={cn('size-4 shrink-0 transition-transform', row.expanded && 'rotate-90')}
      />
      <span className={cn('min-w-0 flex-1 truncate', row.down && 'text-text-tertiary')}>
        {row.name}
      </span>
      <span className="text-text-tertiary shrink-0 text-xs tabular-nums">{row.count}</span>
    </button>
  );
}

/**
 * The session's model picker: a search over every door, then a short default list - the current
 * model and the few picked lately, the self-hosted doors that answer, and one row per cloud
 * provider that opens to its models. The pair beside the search says when a pick takes over.
 */
export function ModelPickerPanel({
  models,
  current,
  state,
  busy,
  when,
  onPick,
  onWhen,
  onRetry,
  autoFocusSearch,
}: ModelPickerProps): ReactElement {
  const localize = useLocalize();
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [recent] = useState(readRecentModels);
  const searchRef = useRef<HTMLInputElement>(null);
  /* Desktop only: a phone would raise its keyboard over the list on every open. */
  useEffect(() => {
    if (autoFocusSearch) {
      searchRef.current?.focus();
    }
  }, [autoFocusSearch]);
  const rows = useMemo(
    () => pickerRows({ models, current, recent, query, expanded }),
    [models, current, recent, query, expanded],
  );

  const toggle = (key: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });

  /** Up and down walk the search and the rows; the rows are buttons, so Tab still works too. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    const root = event.currentTarget;
    const stops = Array.from(
      root.querySelectorAll<HTMLElement>('input[type="search"], [data-picker-row]:not(:disabled)'),
    );
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'ArrowDown' ? at + 1 : at - 1;
    if (next >= 0 && next < stops.length) {
      event.preventDefault();
      stops[next].focus();
    }
  };

  const whenButton = (value: LetibotModelWhen, label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={when === value}
      data-testid={`letibot-when-${value}`}
      disabled={busy}
      onClick={() => onWhen(value)}
      className={cn(
        'h-10 shrink-0 rounded-md px-2 text-xs whitespace-nowrap md:h-8',
        when === value
          ? 'bg-surface-active text-text-primary font-medium'
          : 'text-text-secondary hover:bg-surface-hover',
      )}
    >
      {label}
    </button>
  );

  let body: ReactElement;
  if (state === 'loading') {
    body = <p className="text-text-secondary px-2 py-2 text-sm">{localize('com_ui_loading')}</p>;
  } else if (state === 'error') {
    body = (
      <div className="flex flex-col gap-1 px-1 py-1">
        <p className="text-text-secondary px-1 text-sm" role="alert">
          {localize('com_ui_letibot_models_failed')}
        </p>
        <button type="button" data-picker-row="" className={ROW} onClick={onRetry}>
          {localize('com_ui_retry')}
        </button>
      </div>
    );
  } else if (rows.length === 0) {
    body = (
      <p className="text-text-secondary px-2 py-2 text-sm" data-testid="letibot-llm-none">
        {localize(query.trim() ? 'com_ui_letibot_models_no_match' : 'com_ui_letibot_models_empty')}
      </p>
    );
  } else {
    body = (
      <div role="radiogroup" aria-label={localize('com_ui_model')} className="flex flex-col">
        {rows.map((row) => {
          if (row.kind === 'heading') {
            return (
              <p
                key={row.key}
                role="presentation"
                data-testid="letibot-menu-heading"
                className="text-text-tertiary px-2 pt-1 pb-0.5 text-xs font-medium"
              >
                {localize(SECTION_LABEL[row.section])}
              </p>
            );
          }
          if (row.kind === 'group') {
            return <GroupRow key={row.key} row={row} onToggle={toggle} />;
          }
          return (
            <ModelRow key={row.key} row={row} busy={busy} localize={localize} onPick={onPick} />
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-col" onKeyDown={onKeyDown} data-testid="letibot-model-picker">
      <div className="border-border-light flex items-center gap-1 border-b p-1">
        <label htmlFor={searchId} className="sr-only">
          {localize('com_ui_letibot_models_search')}
        </label>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5">
          <Search aria-hidden="true" className="text-text-tertiary size-4 shrink-0" />
          <input
            id={searchId}
            type="search"
            ref={searchRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                const first = rows.find(
                  (row): row is Extract<PickerRow, { kind: 'model' }> =>
                    row.kind === 'model' && isAvailable(row.model),
                );
                if (first && query.trim() !== '') {
                  event.preventDefault();
                  onPick(first.model.id);
                }
              }
            }}
            placeholder={localize('com_ui_letibot_models_search')}
            data-testid="letibot-model-search"
            autoComplete="off"
            spellCheck={false}
            className="text-text-primary placeholder:text-text-tertiary focus:ring-ring-primary h-10 min-w-0 flex-1 rounded-md bg-transparent px-1 text-sm outline-none focus:ring-2 md:h-8"
          />
        </div>
        <div
          role="radiogroup"
          aria-label={localize('com_ui_letibot_apply')}
          className="bg-surface-secondary flex shrink-0 items-center rounded-lg p-0.5"
        >
          {whenButton('now', localize('com_ui_letibot_apply_now_short'))}
          {whenButton('turn_end', localize('com_ui_letibot_apply_turn_end_short'))}
        </div>
      </div>
      <div className="min-h-0 overflow-y-auto p-1">{body}</div>
    </div>
  );
}

/** Whether the pointer is a mouse: the search takes the focus only there. */
export function useFinePointer(): boolean {
  const [fine, setFine] = useState(
    () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches === true,
  );
  useEffect(() => {
    const query = window.matchMedia?.('(pointer: fine)');
    if (!query) {
      return;
    }
    const update = () => setFine(query.matches);
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return fine;
}

/** The picker as a popover under the header's model chip. */
export function ModelPickerPopover({
  open,
  onOpenChange,
  trigger,
  label,
  ...props
}: ModelPickerProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactElement;
  label: string;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverPortal>
        <PopoverContent
          align="start"
          sideOffset={6}
          aria-label={label}
          data-testid="letibot-model-menu"
          /* A touch tablet keeps the focus on the chip: the search would raise its keyboard. */
          onOpenAutoFocus={(event) => {
            if (!props.autoFocusSearch) {
              event.preventDefault();
            }
          }}
          /* Focus leaving it does not close it; a click outside or Escape does. */
          onFocusOutside={(event) => event.preventDefault()}
          className="flex max-h-[min(44rem,calc(100dvh-5rem))] w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden"
        >
          <ModelPickerPanel {...props} />
        </PopoverContent>
      </PopoverPortal>
    </Popover>
  );
}

/** The picker as a sheet over a phone's chat, opened from the header's overflow. It takes the
 *  screen's height so the default list needs no scroll. */
export function ModelPickerSheet({
  open,
  onClose,
  label,
  ...props
}: ModelPickerProps & { open: boolean; onClose: () => void; label: string }) {
  const body = useRef<HTMLDivElement>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        bare
        showCloseButton={false}
        data-testid="letibot-model-sheet"
        /* Without a mouse the sheet itself takes the focus, so no keyboard rises over the list. */
        onOpenAutoFocus={(event) => {
          if (!props.autoFocusSearch) {
            event.preventDefault();
            body.current?.focus();
          }
        }}
        className="fixed inset-x-2 top-2 mx-auto flex max-h-[calc(100dvh-1rem)] max-w-md flex-col"
      >
        <DialogTitle className="sr-only">{label}</DialogTitle>
        <div
          ref={body}
          tabIndex={-1}
          className="border-border-medium bg-surface-menu text-text-primary flex min-h-0 flex-col overflow-hidden rounded-2xl border shadow-lg outline-none"
        >
          <ModelPickerPanel {...props} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
