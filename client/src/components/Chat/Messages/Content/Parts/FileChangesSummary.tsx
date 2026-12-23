import React from 'react';
import { Files } from 'lucide-react';
import { useLocalize } from '~/hooks';
import { splitPath, useFileDiffReveal } from './FileDiff';

/**
 * The one files-changed summary of a turn: one row per file, with its counts, its new-file mark and
 * a jump to that file's diff card when the message holds one. A native turn's workspace changes and
 * a remote session's `letibot-files` fence both draw here.
 */

export type FileChangeRow = {
  path: string;
  /** Line counts, when the turn says them. A workspace file the run only names has none. */
  added?: number;
  removed?: number;
  created?: boolean;
  /** Whatever the host adds to the row: a download for a workspace file, nothing for a fence row. */
  trailing?: React.ReactNode;
};

function RowCounts({ added, removed }: { added: number; removed: number }) {
  const localize = useLocalize();
  return (
    <span
      data-testid="file-change-counts"
      className="flex shrink-0 items-center gap-1.5 font-sans text-xs"
      aria-label={localize('com_ui_diff_summary', { 0: added, 1: removed })}
    >
      <span
        data-testid="file-change-counts-added"
        className="text-status-success"
        aria-hidden="true"
      >
        +{added}
      </span>
      <span
        data-testid="file-change-counts-removed"
        className="text-status-error"
        aria-hidden="true"
      >
        -{removed}
      </span>
    </span>
  );
}

export function FileChangesRows({ rows }: { rows: FileChangeRow[] }) {
  const localize = useLocalize();
  const { has, reveal } = useFileDiffReveal();
  return (
    <ul data-testid="file-change-rows" className="border-border-light border-t">
      {rows.map((row, index) => {
        const { dir, name } = splitPath(row.path);
        const body = (
          <>
            <span
              data-testid="file-change-path"
              className="text-text-primary flex min-w-0 flex-1 items-center font-mono"
              dir="auto"
            >
              <span data-testid="file-change-dir" className="min-w-0 truncate">
                {dir}
              </span>
              <span data-testid="file-change-name" className="shrink-0">
                {name}
              </span>
            </span>
            {row.created === true && (
              <span
                data-testid="file-change-new"
                className="bg-surface-tertiary text-text-secondary text-3xs shrink-0 rounded-full px-1.5 py-0.5 font-sans font-medium"
              >
                {localize('com_ui_new_file')}
              </span>
            )}
            {row.added != null && row.removed != null && (
              <RowCounts added={row.added} removed={row.removed} />
            )}
            {row.trailing}
          </>
        );
        return (
          <li key={`${row.path}-${index}`} className="border-border-light border-b last:border-b-0">
            {has(row.path) ? (
              <button
                type="button"
                data-testid="file-change-row"
                data-file-path={row.path}
                title={row.path}
                onClick={() => reveal(row.path)}
                className="hover:bg-surface-hover focus-visible:ring-focus-subtle flex w-full items-center gap-2 px-3 py-1.5 text-left focus-visible:ring-2 focus-visible:outline-hidden focus-visible:ring-inset max-md:min-h-10"
              >
                {body}
              </button>
            ) : (
              <div
                data-testid="file-change-row"
                data-file-path={row.path}
                title={row.path}
                className="flex items-center gap-2 px-3 py-1.5"
              >
                {body}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default function FileChangesSummary({
  rows,
  title,
}: {
  rows: FileChangeRow[];
  /** The heading the host wants: a native turn names its panel, a remote turn names its fence. */
  title?: string;
}) {
  const localize = useLocalize();
  if (rows.length === 0) {
    return null;
  }
  return (
    <div
      data-testid="file-changes"
      className="not-prose border-border-medium bg-surface-secondary my-1 w-full min-w-0 overflow-hidden rounded-xl border text-xs"
    >
      <div className="text-text-secondary text-3xs flex items-center gap-1.5 px-3 py-2 font-medium tracking-wide uppercase">
        <Files className="size-3.5" aria-hidden="true" />
        {title ?? localize('com_ui_files_changed')}
      </div>
      <FileChangesRows rows={rows} />
    </div>
  );
}
