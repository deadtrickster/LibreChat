import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import copy from 'copy-to-clipboard';
import { Check, ChevronDown, Copy, TriangleAlert } from 'lucide-react';
import { Button, IconButton, disclosureChevronVariants } from '@librechat/client';
import type {
  LetibotDiffOp,
  LetibotFileDiffContract,
  LetibotHunkContract,
} from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/** Diff lines a card shows before the rest waits behind its control. */
export const COLLAPSED_LINES = 12;

/** What a diff card hands the summary that jumps to it: open it, and focus its header. */
type DiffEntry = { element: HTMLElement | null; open: () => void; focus: () => void };

type DiffReveal = {
  register: (path: string, entry: DiffEntry) => () => void;
  /** Whether this message holds a diff card of the file. */
  has: (path: string) => boolean;
  /** Open every card of one file, all of it, and bring the last of them into view. */
  reveal: (path: string) => void;
};

const NoReveal: DiffReveal = {
  register: () => () => {},
  has: () => false,
  reveal: () => {},
};
const DiffRevealContext = React.createContext<DiffReveal>(NoReveal);

/** One message's diff cards, by path, so its "Files changed" rows can jump to them. */
export function LetibotDiffRevealProvider({ children }: { children: React.ReactNode }) {
  const entries = useRef(new Map<string, DiffEntry[]>());
  const [paths, setPaths] = useState<ReadonlySet<string>>(() => new Set());
  const sync = useCallback(() => setPaths(new Set(entries.current.keys())), []);
  const register = useCallback(
    (path: string, entry: DiffEntry) => {
      entries.current.set(path, [...(entries.current.get(path) ?? []), entry]);
      sync();
      return () => {
        const rest = (entries.current.get(path) ?? []).filter((other) => other !== entry);
        if (rest.length === 0) {
          entries.current.delete(path);
        } else {
          entries.current.set(path, rest);
        }
        sync();
      };
    },
    [sync],
  );
  const has = useCallback((path: string) => paths.has(path), [paths]);
  const reveal = useCallback((path: string) => {
    const list = entries.current.get(path) ?? [];
    for (const entry of list) {
      entry.open();
    }
    // The latest change to a file is the one a reader wants.
    const last = list[list.length - 1];
    last?.element?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    last?.focus();
  }, []);
  const value = useMemo(() => ({ register, has, reveal }), [register, has, reveal]);
  return <DiffRevealContext.Provider value={value}>{children}</DiffRevealContext.Provider>;
}

const useDiffReveal = () => useContext(DiffRevealContext);

export { useDiffReveal };

export function hunkHeader(hunk: LetibotHunkContract): string {
  return `@@ -${hunk.old_start},${hunk.old_lines} +${hunk.new_start},${hunk.new_lines} @@`;
}

/** What a line's marker column shows; a context line keeps the space `git diff` prints. */
const MARKER: Record<LetibotDiffOp, string> = { add: '+', del: '-', context: ' ' };
const MARKER_COLOUR: Record<LetibotDiffOp, string> = {
  add: 'text-status-success',
  del: 'text-status-error',
  context: '',
};

/** The diff as `git diff` prints it: what the copy button puts on the clipboard. */
export function unifiedDiffText(edit: LetibotFileDiffContract): string {
  const lines = [`--- ${edit.created ? '/dev/null' : `a/${edit.path}`}`, `+++ b/${edit.path}`];
  for (const hunk of edit.hunks) {
    lines.push(hunkHeader(hunk));
    for (const line of hunk.lines) {
      lines.push(MARKER[line.op] + line.text);
    }
  }
  return lines.join('\n');
}

/** The file name is kept whole; the folders before it are what a narrow row gives up. */
export function splitPath(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf('/');
  return cut >= 0
    ? { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) }
    : { dir: '', name: path };
}

function FilePath({ path }: { path: string }) {
  const { dir, name } = splitPath(path);
  return (
    <span className="flex min-w-0 flex-1 items-center font-mono text-xs" dir="auto">
      <span data-testid="letibot-diff-dir" className="min-w-0 truncate">
        {dir}
      </span>
      <span data-testid="letibot-diff-name" className="shrink-0">
        {name}
      </span>
    </span>
  );
}

export function NewFileBadge() {
  const localize = useLocalize();
  return (
    <span className="bg-surface-tertiary text-text-secondary text-3xs shrink-0 rounded-full px-1.5 py-0.5 font-sans font-medium">
      {localize('com_ui_letibot_new_file')}
    </span>
  );
}

export function Counts({
  added,
  removed,
  testId,
  proposed = false,
}: {
  added: number;
  removed: number;
  testId: string;
  /** The change was not applied, so the counts are what the call proposed. */
  proposed?: boolean;
}) {
  const localize = useLocalize();
  return (
    <span
      data-testid={testId}
      className="flex shrink-0 items-center gap-1.5 font-sans text-xs"
      aria-label={
        proposed
          ? localize('com_ui_letibot_diff_proposed_summary', { 0: added, 1: removed })
          : localize('com_ui_letibot_diff_summary', { 0: added, 1: removed })
      }
    >
      <span data-testid={`${testId}-added`} className="text-status-success" aria-hidden="true">
        +{added}
      </span>
      <span data-testid={`${testId}-removed`} className="text-status-error" aria-hidden="true">
        -{removed}
      </span>
    </span>
  );
}

// On a phone the gutters and the marker take less room, so more of a line shows before it scrolls.
const GUTTER =
  'text-text-tertiary w-10 px-2 text-right select-none tabular-nums max-md:w-8 max-md:px-1.5';

function Hunk({ hunk, lines }: { hunk: LetibotHunkContract; lines: LetibotHunkContract['lines'] }) {
  return (
    <tbody>
      <tr data-testid="letibot-diff-hunk" className="text-text-tertiary h-5">
        <td colSpan={4} className="px-2 whitespace-pre">
          {hunkHeader(hunk)}
        </td>
      </tr>
      {lines.map((line, index) => (
        <tr
          key={index}
          data-testid="letibot-diff-line"
          data-op={line.op}
          className={cn(
            'h-5',
            line.op === 'add' && 'bg-status-success-subtle',
            line.op === 'del' && 'bg-status-error-subtle',
          )}
        >
          <td
            data-testid="letibot-diff-gutter"
            data-side="old"
            className={GUTTER}
            aria-hidden="true"
          >
            {line.old ?? ''}
          </td>
          <td
            data-testid="letibot-diff-gutter"
            data-side="new"
            className={GUTTER}
            aria-hidden="true"
          >
            {line.new ?? ''}
          </td>
          <td
            data-testid="letibot-diff-marker"
            className={cn('w-5 px-2 text-center select-none max-md:px-1', MARKER_COLOUR[line.op])}
            aria-hidden="true"
          >
            {line.op === 'context' ? '' : MARKER[line.op]}
          </td>
          <td data-testid="letibot-diff-text" className="pr-4 pl-0 whitespace-pre">
            {line.text}
          </td>
        </tr>
      ))}
    </tbody>
  );
}

/**
 * One file's change as a unified diff under a folding header, with what the head said of the
 * change above the lines. The first lines show at once, the rest waits behind "Show all", and the
 * code scrolls in its own box so the page never does; on a phone every control is a 40px target.
 */
export default function DiffCard({ edit }: { edit: LetibotFileDiffContract }) {
  const localize = useLocalize();
  const { register } = useDiffReveal();
  const bodyId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(true);
  const [allLines, setAllLines] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { path, created, added, removed, truncated, hunks, note } = edit;
  const lineCount = hunks.reduce((total, hunk) => total + hunk.lines.length, 0);
  // A long diff is cut after its first lines, at the line, whole hunks' headers kept above them.
  const budget = allLines ? null : COLLAPSED_LINES;
  const shown = useMemo(() => {
    const kept: { hunk: LetibotHunkContract; lines: LetibotHunkContract['lines'] }[] = [];
    let left = budget;
    for (const hunk of hunks) {
      if (left === 0) {
        break;
      }
      const lines = left === null ? hunk.lines : hunk.lines.slice(0, left);
      kept.push({ hunk, lines });
      if (left !== null) {
        left -= lines.length;
      }
    }
    return kept;
  }, [hunks, budget]);
  const hiddenLines = allLines ? 0 : Math.max(0, lineCount - COLLAPSED_LINES);

  useEffect(
    () =>
      register(path, {
        element: rootRef.current,
        open: () => {
          setOpen(true);
          setAllLines(true);
        },
        focus: () => headerRef.current?.focus(),
      }),
    [path, register],
  );

  useEffect(() => () => clearTimeout(copiedTimer.current ?? undefined), []);

  const handleCopy = () => {
    if (!copy(unifiedDiffText(edit), { format: 'text/plain' })) {
      return;
    }
    setCopied(true);
    clearTimeout(copiedTimer.current ?? undefined);
    copiedTimer.current = setTimeout(() => setCopied(false), 2000);
  };

  const copyLabel = copied ? localize('com_ui_copied') : localize('com_ui_letibot_copy_diff');

  return (
    <div
      ref={rootRef}
      data-testid="letibot-diff"
      data-file-path={path}
      data-created={created ? 'true' : 'false'}
      data-applied={note ? 'false' : 'true'}
      data-open={open ? 'true' : 'false'}
      className="border-border-inset bg-surface-code w-full max-w-full min-w-0 overflow-hidden rounded-xl border text-xs"
    >
      {/* Padding and type sit on the row: the kit's buttons keep to layout. */}
      <div className="flex items-center gap-1 py-1 pr-1 pl-1.5 max-md:py-0">
        <Button
          ref={headerRef}
          type="button"
          variant="disclosure"
          data-testid="letibot-diff-header"
          title={path}
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={() => setOpen((previous) => !previous)}
          className="min-w-0 flex-1 max-md:min-h-10"
        >
          <ChevronDown
            className={cn(disclosureChevronVariants({ expanded: open }), 'size-3.5')}
            aria-hidden="true"
          />
          <FilePath path={path} />
          {created && <NewFileBadge />}
          <Counts added={added} removed={removed} testId="letibot-diff-counts" proposed={!!note} />
        </Button>
        <IconButton
          type="button"
          data-testid="letibot-diff-copy"
          variant="ghost"
          size="xs"
          shape="square"
          label={copyLabel}
          title={copyLabel}
          onClick={handleCopy}
          className="max-md:size-10"
        >
          {copied ? (
            <Check className="size-3.5" aria-hidden="true" />
          ) : (
            <Copy className="size-3.5" aria-hidden="true" />
          )}
        </IconButton>
      </div>
      {open && (
        <div
          id={bodyId}
          data-testid="letibot-diff-body"
          dir="ltr"
          className="border-border-inset bg-surface-code-body border-t"
        >
          {note && (
            <p
              role="note"
              data-testid="letibot-diff-note"
              className="text-status-warning border-border-inset flex gap-1.5 border-b px-2 py-1.5 font-sans"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>
                <span className="font-medium">{localize('com_ui_letibot_diff_not_applied')}</span>{' '}
                {note}
              </span>
            </p>
          )}
          {truncated && (
            <p
              role="note"
              data-testid="letibot-diff-truncated"
              className="text-text-secondary border-border-inset flex gap-1.5 border-b px-2 py-1.5 font-sans"
            >
              {localize('com_ui_letibot_diff_truncated')}
            </p>
          )}
          {hunks.length > 0 ? (
            <div
              role="region"
              aria-label={localize('com_ui_letibot_diff_of', { 0: path })}
              tabIndex={0}
              data-testid="letibot-diff-scroll"
              className="focus-visible:ring-focus-subtle overflow-x-auto focus-visible:ring-2 focus-visible:outline-hidden focus-visible:ring-inset"
            >
              <table className="w-max min-w-full border-collapse font-mono leading-5">
                {shown.map(({ hunk, lines }, index) => (
                  <Hunk key={index} hunk={hunk} lines={lines} />
                ))}
              </table>
            </div>
          ) : (
            <p data-testid="letibot-diff-empty" className="text-text-tertiary px-2 py-1.5">
              {localize('com_ui_letibot_no_changes')}
            </p>
          )}
          {hiddenLines > 0 && (
            <div className="border-border-inset border-t">
              <Button
                type="button"
                variant="disclosure"
                data-testid="letibot-diff-show-all"
                onClick={() => setAllLines(true)}
                className="max-md:min-h-10"
              >
                <span className="text-text-secondary py-1 pr-2 pl-6 font-sans text-xs font-normal">
                  {localize('com_ui_letibot_show_all_lines', { 0: lineCount })}
                </span>
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
