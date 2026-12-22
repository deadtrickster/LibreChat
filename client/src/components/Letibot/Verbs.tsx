import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  Popover,
  PopoverContent,
  PopoverPortal,
  PopoverTrigger,
  disabledInkClasses,
  useMediaQuery,
} from '@librechat/client';
import { Slash } from 'lucide-react';
import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import type { LetibotVerb, LetibotVerbRunResponse } from 'librechat-data-provider';
import type * as t from '~/common';
import {
  refusalMessage,
  useLetibotVerbsQuery,
  useRunLetibotVerbMutation,
  verbCommandLine,
  verbRefusal,
} from '~/data-provider/Letibot/verbs';
import type { LetibotVerbRefusal } from '~/data-provider/Letibot/verbs';
import { cn } from '~/utils';

/** The composer's breakpoint: under it the verb surface is a bottom sheet, not a popover. */
const NARROW_QUERY = '(max-width: 767.98px)';

/** Whether a chat is on a letibot session: the only chats with session commands. */
export const isLetibotChat = (endpoint?: string | null): boolean => endpoint === LETIBOT_ENDPOINT;

/** The verb as a command line, with the arguments it takes. */
export const verbLabel = (verb: LetibotVerb): string =>
  `/${verb.verb}${verb.args ? ` ${verb.args}` : ''}`;

type VerbCommands = {
  show: boolean;
  open: boolean;
  verbs: LetibotVerb[];
  loading: boolean;
  listRefusal: LetibotVerbRefusal | null;
  picked: LetibotVerb | null;
  args: string;
  running: boolean;
  result: LetibotVerbRunResponse | null;
  refusal: LetibotVerbRefusal | null;
  openList: () => void;
  close: () => void;
  pick: (verb: LetibotVerb) => void;
  back: () => void;
  setArgs: (value: string) => void;
  run: () => void;
};

/**
 * The state of one session's verbs: the list, the verb picked, its arguments and what running it
 * answered. Nothing here touches the conversation — a verb is a command, never a message.
 */
function useVerbCommands(
  endpoint?: string | null,
  model?: string | null,
  /** Whether the list is read on its own (the header menu) or only when opened (the popover). */
  autoload = false,
): VerbCommands {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<LetibotVerb | null>(null);
  const [args, setArgs] = useState('');
  const [result, setResult] = useState<LetibotVerbRunResponse | null>(null);
  const [refusal, setRefusal] = useState<LetibotVerbRefusal | null>(null);
  const runVerb = useRunLetibotVerbMutation();
  const show = isLetibotChat(endpoint) && !!model;
  const query = useLetibotVerbsQuery(endpoint ?? '', model ?? '', show && (autoload || open));

  const verbs = useMemo(() => query.data?.verbs ?? [], [query.data]);
  const listRefusal = useMemo(() => (query.error ? verbRefusal(query.error) : null), [query.error]);

  const openList = useCallback(() => {
    setPicked(null);
    setResult(null);
    setRefusal(null);
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  const pick = useCallback((verb: LetibotVerb) => {
    setPicked(verb);
    setArgs('');
    setResult(null);
    setRefusal(null);
    setOpen(true);
  }, []);
  const back = useCallback(() => {
    setPicked(null);
    setResult(null);
    setRefusal(null);
  }, []);

  const run = useCallback(() => {
    if (picked == null || !endpoint || !model) {
      return;
    }
    setResult(null);
    setRefusal(null);
    runVerb.mutate(
      { endpoint, model, line: verbCommandLine(picked.verb, args) },
      {
        onSuccess: (answer) => setResult(answer),
        onError: (error) => setRefusal(verbRefusal(error)),
      },
    );
  }, [picked, args, endpoint, model, runVerb]);

  return {
    show,
    open,
    verbs,
    loading: query.isLoading,
    listRefusal,
    picked,
    args,
    running: runVerb.isLoading,
    result,
    refusal,
    openList,
    close,
    pick,
    back,
    setArgs,
    run,
  };
}

/** The verbs, the arguments of the one picked, and what running it answered. */
function VerbPanel({ commands }: { commands: VerbCommands }) {
  const { verbs, loading, listRefusal, picked, args, running, result, refusal } = commands;
  const listRef = useRef<HTMLUListElement>(null);

  /* A list of commands is a menu to a keyboard: arrows walk it, Home and End jump its ends. */
  const onListKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      return;
    }
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[data-verb]') ?? [],
    );
    if (items.length === 0) {
      return;
    }
    event.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const last = items.length - 1;
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? last
          : event.key === 'ArrowDown'
            ? (at + 1) % items.length
            : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  if (listRefusal != null) {
    return (
      <div data-testid="letibot-verbs-error" role="alert" className="text-text-primary text-sm">
        {refusalMessage(listRefusal)}
      </div>
    );
  }

  if (picked == null) {
    return (
      <div data-testid="letibot-verbs-popover" className="min-w-0">
        <p className="text-text-secondary px-1 pb-1 text-xs font-semibold uppercase">
          Session commands
        </p>
        {loading === true && verbs.length === 0 ? (
          <p className="text-text-secondary px-1 py-2 text-sm">Loading…</p>
        ) : null}
        {loading === false && verbs.length === 0 ? (
          <p className="text-text-secondary px-1 py-2 text-sm">This session offers no commands.</p>
        ) : null}
        <ul ref={listRef} onKeyDown={onListKeyDown} className="max-h-[24rem] overflow-y-auto">
          {verbs.map((verb) => (
            <li key={verb.verb}>
              <button
                type="button"
                data-testid="letibot-verb-item"
                data-verb={verb.verb}
                onClick={() => commands.pick(verb)}
                className="hover:bg-surface-hover focus-visible:ring-border-xheavy w-full rounded-lg px-2 py-1.5 text-start focus-visible:ring-2 focus-visible:outline-hidden"
              >
                <span className="text-text-primary block font-mono text-sm">
                  {`/${verb.verb}`}
                  {verb.args ? <span className="text-text-secondary"> {verb.args}</span> : null}
                </span>
                {verb.about ? (
                  <span className="text-text-secondary block text-xs">{verb.about}</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div data-testid="letibot-verb-run" className="min-w-0">
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="letibot-verb-back"
          aria-label="Back to the commands"
          onClick={commands.back}
          className="text-text-secondary hover:text-text-primary text-lg leading-none"
        >
          ‹
        </button>
        <span className="text-text-primary font-mono text-sm">{verbLabel(picked)}</span>
      </div>
      {picked.about ? <p className="text-text-secondary mt-1 text-xs">{picked.about}</p> : null}
      <div className="mt-2 flex items-center gap-2">
        {picked.args ? (
          <input
            type="text"
            data-testid="letibot-verb-args"
            aria-label={`Arguments for /${picked.verb}`}
            placeholder={picked.args}
            value={args}
            disabled={running}
            onChange={(event) => commands.setArgs(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                commands.run();
              }
            }}
            className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-sm"
          />
        ) : null}
        <button
          type="button"
          data-testid="letibot-verb-run-button"
          disabled={running}
          onClick={commands.run}
          className={cn(
            'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary rounded-lg border px-2.5 py-1 text-sm',
            disabledInkClasses,
          )}
        >
          {running ? 'Running…' : 'Run'}
        </button>
      </div>
      {result != null && (
        <p
          data-testid="letibot-verb-result"
          data-ok={result.ok ? 'true' : 'false'}
          className={cn(
            'mt-2 text-sm whitespace-pre-wrap',
            result.ok ? 'text-text-primary' : 'text-text-destructive',
          )}
        >
          {result.text}
        </p>
      )}
      {refusal != null && (
        <p
          data-testid="letibot-verb-refusal"
          role="alert"
          data-code={refusal.code}
          className="text-text-destructive mt-2 text-sm"
        >
          {refusalMessage(refusal)}
        </p>
      )}
    </div>
  );
}

/** The composer's `/` control: session commands, run only from here or the header's menu. */
export default function LetibotVerbMenu({
  endpoint,
  model,
  anchorRef,
}: {
  endpoint?: string | null;
  model?: string | null;
  /** The composer box: the shortcut belongs to it, not to any input on the page. */
  anchorRef?: React.RefObject<HTMLElement>;
}) {
  const commands = useVerbCommands(endpoint, model);
  const narrow = useMediaQuery(NARROW_QUERY);
  const { openList } = commands;

  /* Ctrl+/ when the composer holds the caret. Typing `/` is a prompt: only this chord opens. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || !event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const box = anchorRef?.current;
      if (box != null && !box.contains(event.target as Node)) {
        return;
      }
      event.preventDefault();
      openList();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [anchorRef, openList]);

  if (!commands.show) {
    return null;
  }

  const trigger = (
    <button
      type="button"
      data-testid="letibot-verbs-trigger"
      aria-label="Session commands"
      title="Session commands (Ctrl+/)"
      aria-expanded={commands.open}
      onClick={narrow ? commands.openList : undefined}
      className={cn(
        'text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-border-xheavy inline-flex size-10 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:outline-hidden md:size-8',
      )}
    >
      <Slash className="size-4" aria-hidden="true" />
    </button>
  );

  return (
    <>
      {/* One control, two surfaces: Radix anchors the popover, a phone gets the sheet. */}
      {narrow ? (
        trigger
      ) : (
        <Popover
          open={commands.open}
          onOpenChange={(next) => (next ? openList() : commands.close())}
        >
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverPortal>
            <PopoverContent side="top" align="start" sideOffset={8} className="w-[22rem] p-3">
              <VerbPanel commands={commands} />
            </PopoverContent>
          </PopoverPortal>
        </Popover>
      )}
      <Dialog
        open={narrow && commands.open}
        onOpenChange={(next) => (next ? openList() : commands.close())}
      >
        <DialogContent
          bare
          overlayClassName="max-md:bg-scrim max-md:bg-opacity-40"
          className={cn(
            'bg-surface-dialog border-border-light fixed inset-x-0 top-auto bottom-0 max-h-[80vh] translate-x-0 translate-y-0 overflow-y-auto rounded-t-2xl border-t p-4 shadow-lg',
          )}
        >
          <DialogTitle className="sr-only">Session commands</DialogTitle>
          <VerbPanel commands={commands} />
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The same verbs in the chat header's overflow menu: each one opens the command's own panel, so
 * the two surfaces run the same thing and show the same answer.
 */
export function useLetibotVerbOverflow({
  endpoint,
  model,
}: {
  endpoint?: string | null;
  model?: string | null;
}): { show: boolean; items: t.MenuItemProps[]; surface: React.ReactNode } {
  const commands = useVerbCommands(endpoint, model, true);

  const items = useMemo<t.MenuItemProps[]>(
    () =>
      commands.verbs.map((verb) => ({
        id: `header-verb-${verb.verb}`,
        label: verbLabel(verb),
        icon: <Slash className="text-text-secondary size-4" aria-hidden="true" />,
        onClick: () => commands.pick(verb),
      })),
    [commands],
  );

  if (!commands.show) {
    return { show: false, items: [], surface: null };
  }

  return {
    show: true,
    items,
    surface: (
      <Dialog
        open={commands.open}
        onOpenChange={(next) => (next ? commands.openList() : commands.close())}
      >
        <DialogContent
          bare
          className="bg-surface-dialog border-border-light fixed inset-x-0 top-auto bottom-0 max-h-[80vh] translate-x-0 translate-y-0 overflow-y-auto rounded-t-2xl border-t p-4 shadow-lg md:top-[50%] md:bottom-auto md:left-[50%] md:w-[22rem] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl md:border"
        >
          <DialogTitle className="sr-only">Session commands</DialogTitle>
          <VerbPanel commands={commands} />
        </DialogContent>
      </Dialog>
    ),
  };
}
