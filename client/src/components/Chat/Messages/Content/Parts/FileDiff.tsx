import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import copy from 'copy-to-clipboard';
import { Check, ChevronDown, Copy, TriangleAlert } from 'lucide-react';
import { Button, IconButton, disclosureChevronVariants } from '@librechat/client';
import type { LetibotFileDiffContract } from 'librechat-data-provider';
import { displayPath, useDiffHighlight } from './diffHighlight';
import { useDiffWorkspace } from './DiffWorkspace';
import { langFromPath } from './ReadFileCall';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/**
 * The one file-diff card. A native `edit_file` call and a remote session's edit draw here from the
 * same part data, so neither chat has a diff of its own. Nothing in this file knows which it is in.
 */

/**
 * Diff lines a card shows before the rest waits behind its control. Twelve is what the fork's diff
 * card folded at before this file existed, so the staging goldens and the reflow baseline read the
 * same fold in both chats.
 */
export const COLLAPSED_LINES = 12;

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

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const OPS: FileDiffLine['op'][] = ['context', 'add', 'del'];
const opOf = (value: unknown): FileDiffLine['op'] | null => OPS.find((op) => op === value) ?? null;
const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** One hunk, whichever spelling it arrived in: part metadata is camelCase, the fence wire snake_case. */
export function fileDiffHunkFrom(value: unknown): FileDiffHunk | null {
  const hunk = asRecord(value);
  if (!hunk) {
    return null;
  }
  const lines = Array.isArray(hunk.lines)
    ? hunk.lines
        .map((raw): FileDiffLine | null => {
          const line = asRecord(raw);
          const op = line ? opOf(line.op) : null;
          if (!line || op == null) {
            return null;
          }
          return { op, old: num(line.old), new: num(line.new), text: str(line.text) };
        })
        .filter((line): line is FileDiffLine => line != null)
    : [];
  return {
    oldStart: num(hunk.oldStart ?? hunk.old_start),
    oldLines: num(hunk.oldLines ?? hunk.old_lines) ?? 0,
    newStart: num(hunk.newStart ?? hunk.new_start),
    newLines: num(hunk.newLines ?? hunk.new_lines) ?? lines.length,
    lines,
  };
}

/** What one call did to one file, from part metadata or from the fence, in either spelling. */
export function fileEditFrom(value: unknown): FileDiffEdit | null {
  const edit = asRecord(value);
  if (!edit || typeof edit.path !== 'string' || !edit.path) {
    return null;
  }
  const hunks = Array.isArray(edit.hunks)
    ? edit.hunks.map(fileDiffHunkFrom).filter((hunk): hunk is FileDiffHunk => hunk != null)
    : [];
  return {
    path: edit.path,
    created: edit.created === true,
    added: num(edit.added) ?? undefined,
    removed: num(edit.removed) ?? undefined,
    truncated: edit.truncated === true,
    note: str(edit.note) || undefined,
    hunks,
  };
}

/** The structured edits a `tool_call` part carries. A part without them is the ordinary case. */
export function fileEditsFromPart(part: unknown): FileDiffEdit[] {
  const source = asRecord(part);
  const edits = source ? coerceEdits(source.edits) : [];
  return edits;
}

/** The edits may arrive as a JSON string while the call is still streaming its arguments. */
function coerceEdits(value: unknown): FileDiffEdit[] {
  const list =
    typeof value === 'string'
      ? (() => {
          try {
            return JSON.parse(value) as unknown;
          } catch {
            return null;
          }
        })()
      : value;
  if (!Array.isArray(list)) {
    return [];
  }
  return list.map(fileEditFrom).filter((edit): edit is FileDiffEdit => edit != null);
}

const HUNK_OFFSETS = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** A parsed native diff becomes this shape too, so the one card draws a preview and a fence. */
export function fileEditsFromParsed(
  path: string,
  parsed: { lines: { type: string; text: string; oldLine?: number; newLine?: number }[] },
): FileDiffEdit {
  const hunks: FileDiffHunk[] = [];
  let current: FileDiffHunk = {
    oldStart: null,
    oldLines: 0,
    newStart: null,
    newLines: 0,
    lines: [],
  };
  const push = () => {
    if (current.lines.length > 0 || hunks.length === 0) {
      hunks.push(current);
    }
    current = { oldStart: null, oldLines: 0, newStart: null, newLines: 0, lines: [] };
  };
  for (const line of parsed.lines) {
    if (line.type === 'hunk') {
      push();
      const offsets = HUNK_OFFSETS.exec(line.text);
      if (offsets) {
        current.oldStart = Number(offsets[1]);
        current.oldLines = Number(offsets[2] ?? 1);
        current.newStart = Number(offsets[3]);
        current.newLines = Number(offsets[4] ?? 1);
      }
      continue;
    }
    let op: 'add' | 'del' | 'context' = 'context';
    if (line.type === 'add' || line.type === 'del') {
      op = line.type;
    }
    current.lines.push({
      op,
      old: op === 'add' ? null : (line.oldLine ?? null),
      new: op === 'del' ? null : (line.newLine ?? null),
      text: line.text,
    });
  }
  push();
  const kept = hunks.filter((hunk) => hunk.lines.length > 0);
  return {
    path,
    created: false,
    added: undefined,
    removed: undefined,
    truncated: false,
    hunks: kept.length > 0 ? kept : hunks.slice(0, 1),
  };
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

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node != null; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return null;
}

/** Puts a diff card's own header just under the chat header, which floats over the scroll area. */
export function scrollUnderHeader(element: HTMLElement, gap = 8): void {
  const header = document.querySelector('[data-testid="chat-header"]');
  const scroller = scrollParent(element);
  const top = scroller?.getBoundingClientRect().top ?? 0;
  const covered = header != null ? Math.max(0, header.getBoundingClientRect().bottom - top) : 0;
  element.style.scrollMarginTop = `${covered + gap}px`;
  element.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
}

/** One message's diff cards, by path, so its files-changed rows can jump to them. */
export function FileDiffRevealProvider({ children }: { children: React.ReactNode }) {
  const entries = useRef(new Map<string, DiffEntry[]>());
  const [paths, setPaths] = useState<ReadonlySet<string>>(() => new Set());
  // A new Set for the same keys re-renders every card, and a re-rendered card registers again,
  // which syncs again: when the keys have not changed the same object goes back so React stops.
  const sync = useCallback(() => {
    setPaths((previous) => {
      const current = entries.current;
      if (
        previous.size === current.size &&
        Array.from(previous).every((path) => current.has(path))
      ) {
        return previous;
      }
      return new Set(current.keys());
    });
  }, []);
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
    if (last == null) {
      return;
    }
    last.focus();
    // Scroll once the opened cards have their height, or the target moves under the reader.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (last.element != null) {
          scrollUnderHeader(last.element);
        }
      }),
    );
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
  const localize = useLocalize();
  const shown = displayPath(path, useDiffWorkspace());
  const { dir, name } = splitPath(shown.text);
  return (
    <span
      data-testid="file-diff-path"
      className="text-text-secondary flex min-w-0 flex-1 items-center font-mono text-xs"
      dir="auto"
    >
      {/* The folder gives way first, then the name ellipsizes: neither runs under the counts. */}
      <span data-testid="file-diff-dir" className="min-w-0 shrink-[1000] truncate">
        {dir}
      </span>
      <span data-testid="file-diff-name" className="text-text-primary min-w-0 truncate">
        {name}
      </span>
      {shown.outside && (
        <span
          data-testid="file-diff-outside"
          className="bg-surface-tertiary text-text-secondary text-3xs ms-1.5 shrink-0 rounded-full px-1.5 py-0.5 font-sans font-medium"
        >
          {localize('com_ui_diff_outside_worktree')}
        </span>
      )}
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
  defaultOpen = true,
}: {
  edit: FileDiffEdit;
  /** A call that only proposed the change passes false; a `note` on the edit says so by itself. */
  applied?: boolean;
  /** Copy target: the reconstructed `git diff` when the caller has no text of its own. */
  copyText?: string;
  /** Whether the lines start drawn: open, as the fork's diff card was, since the fold — not the
   *  card — is what hides a long diff. A host that folds the card inside its own disclosure passes
   *  `false` so one click does two jobs.
   */
  defaultOpen?: boolean;
}) {
  const localize = useLocalize();
  // Only `register`, which never changes identity: the context value does, and an effect that
  // depended on it would register, re-render and register again.
  const { register } = useFileDiffReveal();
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
  const lang = useMemo(() => langFromPath(path), [path]);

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
  const tokens = useDiffHighlight(shown, lang, open);

  useEffect(() => {
    if (lineCount === 0) {
      return;
    }
    return register(path, {
      element: rootRef.current,
      open: () => {
        setOpen(true);
        setAllLines(true);
      },
      focus: () => headerRef.current?.focus({ preventScroll: true }),
    });
  }, [path, lineCount, register]);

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
      {open && (
        <div
          id={bodyId}
          data-testid="file-diff-body"
          dir="ltr"
          className="border-border-inset bg-surface-code-body border-t"
        >
          {!isApplied && (
            <p
              role="note"
              data-testid="file-diff-note"
              className="text-status-warning border-border-inset flex gap-1.5 border-b px-2 py-1.5 font-sans"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>
                <span className="font-medium">{localize('com_ui_diff_not_applied')}</span> {note}
              </span>
            </p>
          )}
          {truncated === true && (
            <p
              role="note"
              data-testid="file-diff-truncated"
              className="text-text-secondary border-border-inset flex gap-1.5 border-b px-2 py-1.5 font-sans"
            >
              {localize('com_ui_diff_truncated')}
            </p>
          )}
          {lineCount > 0 ? (
            <div
              role="region"
              aria-label={localize('com_ui_diff_of', { 0: path })}
              tabIndex={0}
              data-testid="file-diff-scroll"
              className="focus-visible:ring-focus-subtle overflow-x-auto focus-visible:ring-2 focus-visible:outline-hidden focus-visible:ring-inset"
            >
              <table
                data-lang={lang}
                className="file-diff-code w-max min-w-full border-collapse font-mono leading-5"
              >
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
                          <td
                            data-testid="file-diff-text"
                            className="text-text-primary px-2 break-words whitespace-pre-wrap"
                          >
                            {(line.text && tokens?.[hunkIndex]?.[index]) || line.text || ' '}
                          </td>
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p data-testid="file-diff-empty" className="text-text-tertiary px-2 py-1.5">
              {localize('com_ui_diff_no_changes')}
            </p>
          )}
          {open && !allLines && lineCount > COLLAPSED_LINES && (
            <div className="border-border-inset border-t">
              <Button
                type="button"
                variant="disclosure"
                data-testid="file-diff-show-all"
                onClick={() => setAllLines(true)}
                className="max-md:min-h-10"
              >
                <span className="text-text-secondary py-1 pr-2 pl-6 font-sans text-xs font-normal">
                  {localize('com_ui_show_all_lines', { 0: lineCount })}
                </span>
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
