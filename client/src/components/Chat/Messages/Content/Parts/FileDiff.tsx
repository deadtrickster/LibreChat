import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import copy from 'copy-to-clipboard';
import { Check, ChevronDown, Copy, TriangleAlert } from 'lucide-react';
import { Button, IconButton, disclosureChevronVariants } from '@librechat/client';
import type { LetibotFileDiffContract } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/**
 * The one file-diff card. A native `edit_file` call and a remote session's edit draw here from the
 * same part data, so neither chat has a diff of its own. Nothing in this file knows which it is in.
 */

/** Diff lines a card shows before the rest waits behind its control. */
export const COLLAPSED_LINES = 40;

/** One line of a hunk. `old`/`new` are the file positions; null on the side the line is absent from. */
export type FileDiffLine = {
  op: 'context' | 'add' | 'del';
  old?: number | null;
  new?: number | null;
  text: string;
};

export type FileDiffHunk = {
  oldStart?: number | null;
  oldLines?: number;
  newStart?: number | null;
  newLines?: number;
  lines: FileDiffLine[];
};

/** What one call did to one file: the part metadata, and the fence's wire shape after the bridge. */
export type FileDiffEdit = {
  path: string;
  created?: boolean;
  added?: number;
  removed?: number;
  truncated?: boolean;
  note?: string;
  hunks: FileDiffHunk[];
};

/** The fence contract is snake_case and the part metadata is camelCase; this bridges wire to card. */
export function fileDiffFromContract(edit: LetibotFileDiffContract): FileDiffEdit {
  return {
    path: edit.path,
    created: edit.created,
    added: edit.added,
    removed: edit.removed,
    truncated: edit.truncated,
    note: edit.note,
    hunks: (edit.hunks ?? []).map((hunk) => ({
      oldStart: hunk.old_start,
      oldLines: hunk.old_lines,
      newStart: hunk.new_start,
      newLines: hunk.new_lines,
      lines: (hunk.lines ?? []).map((line) => ({
        op: line.op,
        old: line.old,
        new: line.new,
        text: line.text,
      })),
    })),
  };
}

export function hunkHeader(hunk: FileDiffHunk): string {
  return `@@ -${hunk.oldStart ?? 0},${hunk.oldLines ?? 0} +${hunk.newStart ?? 0},${hunk.newLines ?? 0} @@`;
}

/** What a line's marker column shows; a context line keeps the space `git diff` prints. */
const MARKER: Record<FileDiffLine['op'], string> = { add: '+', del: '-', context: ' ' };

/** The diff as `git diff` prints it: what the copy button puts on the clipboard. */
export function gitDiffText(edit: FileDiffEdit): string {
  const lines = [`--- ${edit.created ? '/dev/null' : `a/${edit.path}`}`, `+++ b/${edit.path}`];
  for (const hunk of edit.hunks) {
    lines.push(hunkHeader(hunk));
    for (const line of hunk.lines) {
      lines.push(MARKER[line.op] + line.text);
    }
  }
  return lines.join('\n');
}

/** Counts a caller left out come from the lines themselves. */
export function editCounts(edit: FileDiffEdit): { added: number; removed: number } {
  const { added, removed } = edit;
  if (added != null && removed != null) {
    return { added, removed };
  }
  let plus = 0;
  let minus = 0;
  for (const hunk of edit.hunks) {
    for (const line of hunk.lines) {
      if (line.op === 'add') {
        plus += 1;
      } else if (line.op === 'del') {
        minus += 1;
      }
    }
  }
  return { added: added ?? plus, removed: removed ?? minus };
}

/** The file name is kept whole; the folders before it are what a narrow row gives up. */
export function splitPath(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf('/');
  return cut >= 0
    ? { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) }
    : { dir: '', name: path };
}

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

/** One message's diff cards, by path, so its files-changed rows can jump to them. */
export function FileDiffRevealProvider({ children }: { children: React.ReactNode }) {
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

export function useFileDiffReveal(): DiffReveal {
  return useContext(DiffRevealContext);
}

// On a phone the gutters and the marker take less room, so more of a line shows before it scrolls.
const GUTTER =
  'text-text-tertiary w-10 px-2 text-right select-none tabular-nums max-md:w-8 max-md:px-1.5';

function FilePath({ path }: { path: string }) {
  const { dir, name } = splitPath(path);
  return (
    <span
      data-testid="file-diff-path"
      className="text-text-secondary flex min-w-0 flex-1 items-center font-mono text-xs"
      dir="auto"
    >
      <span data-testid="file-diff-dir" className="min-w-0 truncate">
        {dir}
      </span>
      <span data-testid="file-diff-name" className="text-text-primary shrink-0">
        {name}
      </span>
    </span>
  );
}

function Counts({
  added,
  removed,
  proposed,
}: {
  added: number;
  removed: number;
  proposed: boolean;
}) {
  const localize = useLocalize();
  return (
    <span
      data-testid="file-diff-counts"
      className="flex shrink-0 items-center gap-1.5 font-sans text-xs"
      aria-label={localize(proposed ? 'com_ui_diff_proposed_summary' : 'com_ui_diff_summary', {
        0: added,
        1: removed,
      })}
    >
      <span data-testid="file-diff-added" className="text-status-success" aria-hidden="true">
        +{added}
      </span>
      <span data-testid="file-diff-removed" className="text-status-error" aria-hidden="true">
        -{removed}
      </span>
    </span>
  );
}

export default function FileDiff({
  edit,
  applied,
  copyText,
  defaultOpen = false,
}: {
  edit: FileDiffEdit;
  /** A call that only proposed the change passes false; a `note` on the edit says so by itself. */
  applied?: boolean;
  /** Copy target: the reconstructed `git diff` when the caller has no text of its own. */
  copyText?: string;
  /** Open while the call is still running, so the reader watches the diff grow. */
  defaultOpen?: boolean;
}) {
  const localize = useLocalize();
  const reveal = useFileDiffReveal();
  const bodyId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLButtonElement>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(defaultOpen);
  const [allLines, setAllLines] = useState(false);
  const [copied, setCopied] = useState(false);

  const { path, created, truncated, hunks, note } = edit;
  const isApplied = applied !== false && !note;
  const lineCount = useMemo(
    () => hunks.reduce((total, hunk) => total + hunk.lines.length, 0),
    [hunks],
  );
  const { added, removed } = editCounts(edit);

  /** A long diff is cut at the line, whole hunks' headers kept above what shows. */
  const shown = useMemo(() => {
    const left = allLines ? null : COLLAPSED_LINES;
    const kept: FileDiffHunk[] = [];
    let budget = left;
    for (const hunk of hunks) {
      if (budget === 0) {
        break;
      }
      const lines = budget === null ? hunk.lines : hunk.lines.slice(0, budget);
      kept.push({ ...hunk, lines });
      if (budget !== null) {
        budget -= lines.length;
      }
    }
    return kept;
  }, [hunks, allLines]);

  useEffect(() => {
    if (lineCount === 0) {
      return;
    }
    return reveal.register(path, {
      element: rootRef.current,
      open: () => {
        setOpen(true);
        setAllLines(true);
      },
      focus: () => headerRef.current?.focus(),
    });
  }, [path, lineCount, reveal]);

  useEffect(() => () => clearTimeout(copiedTimer.current ?? undefined), []);

  const handleCopy = useCallback(() => {
    if (!copy(copyText ?? gitDiffText(edit), { format: 'text/plain' })) {
      return;
    }
    setCopied(true);
    clearTimeout(copiedTimer.current ?? undefined);
    copiedTimer.current = setTimeout(() => setCopied(false), 2000);
  }, [copyText, edit]);

  const copyLabel = copied ? localize('com_ui_copied') : localize('com_ui_diff_copy');

  return (
    <div
      ref={rootRef}
      data-testid="file-diff"
      data-file-path={path}
      data-created={created ? 'true' : 'false'}
      data-applied={isApplied ? 'true' : 'false'}
      data-open={open ? 'true' : 'false'}
      className="border-border-inset bg-surface-code w-full max-w-full min-w-0 overflow-hidden rounded-xl border text-xs"
    >
      {/* Padding and type sit on the row: the kit's buttons keep to layout. */}
      <div className="flex items-center gap-1 py-1 pr-1 pl-1.5 max-md:py-0">
        <Button
          ref={headerRef}
          type="button"
          variant="disclosure"
          data-testid="file-diff-header"
          title={path}
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          aria-label={localize('com_ui_diff_of', { 0: path })}
          onClick={() => setOpen((previous) => !previous)}
          className="min-w-0 flex-1 max-md:min-h-10"
        >
          <ChevronDown
            className={cn(disclosureChevronVariants({ expanded: open }), 'size-3.5')}
            aria-hidden="true"
          />
          <FilePath path={path} />
          {created === true && (
            <span
              data-testid="file-diff-new"
              className="bg-surface-tertiary text-text-secondary text-3xs shrink-0 rounded-full px-1.5 py-0.5 font-sans font-medium"
            >
              {localize('com_ui_new_file')}
            </span>
          )}
          {lineCount > 0 && <Counts added={added} removed={removed} proposed={!isApplied} />}
        </Button>
        {lineCount > 0 && (
          <IconButton
            type="button"
            data-testid="file-diff-copy"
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
        )}
      </div>
      {!isApplied && (
        <div
          data-testid="file-diff-note"
          className="border-border-light flex items-start gap-1.5 border-t px-3 py-1.5"
        >
          <TriangleAlert
            className="text-status-warning mt-0.5 size-3.5 shrink-0"
            aria-hidden="true"
          />
          <span className="text-text-secondary">
            <span className="text-status-warning font-medium">
              {localize('com_ui_diff_not_applied')}
            </span>{' '}
            {note}
          </span>
        </div>
      )}
      {open && lineCount === 0 && (
        <div
          id={bodyId}
          data-testid="file-diff-empty"
          className="text-text-tertiary border-border-light border-t px-3 py-2"
        >
          {localize('com_ui_diff_no_changes')}
        </div>
      )}
      {open && lineCount > 0 && (
        <div
          id={bodyId}
          data-testid="file-diff-rows"
          dir="ltr"
          className="border-border-light bg-surface-code-body overflow-x-auto border-t font-mono leading-5"
        >
          <table className="w-full border-collapse">
            <tbody>
              {shown.map((hunk, hunkIndex) => (
                <React.Fragment key={hunkIndex}>
                  <tr data-testid="file-diff-hunk" className="text-text-tertiary h-5">
                    <td colSpan={4} className="px-2 whitespace-pre">
                      {hunkHeader(hunk)}
                    </td>
                  </tr>
                  {hunk.lines.map((line, index) => (
                    <tr
                      key={index}
                      data-testid="file-diff-line"
                      data-op={line.op}
                      className={cn(
                        'h-5',
                        line.op === 'add' && 'bg-status-success-subtle',
                        line.op === 'del' && 'bg-status-error-subtle',
                      )}
                    >
                      <td
                        data-testid="file-diff-gutter"
                        data-side="old"
                        className={GUTTER}
                        aria-hidden="true"
                      >
                        {line.old ?? ''}
                      </td>
                      <td
                        data-testid="file-diff-gutter"
                        data-side="new"
                        className={GUTTER}
                        aria-hidden="true"
                      >
                        {line.new ?? ''}
                      </td>
                      <td
                        className={cn(
                          'w-5 shrink-0 px-1 text-center font-semibold select-none',
                          line.op === 'add' && 'text-status-success',
                          line.op === 'del' && 'text-status-error',
                        )}
                        aria-hidden="true"
                      >
                        {MARKER[line.op]}
                      </td>
                      <td className="text-text-primary px-2 break-words whitespace-pre-wrap">
                        {line.text || ' '}
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
          {!allLines && lineCount > COLLAPSED_LINES && (
            <div className="border-border-light border-t px-2 py-1.5">
              <button
                type="button"
                data-testid="file-diff-show-all"
                onClick={() => setAllLines(true)}
                className="text-text-secondary hover:text-text-primary font-sans underline"
              >
                {localize('com_ui_show_all_lines', { 0: lineCount })}
              </button>
            </div>
          )}
          {truncated === true && (
            <div
              data-testid="file-diff-truncated"
              className="text-text-tertiary border-border-light border-t px-3 py-1.5 font-sans"
            >
              {localize('com_ui_diff_truncated')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
