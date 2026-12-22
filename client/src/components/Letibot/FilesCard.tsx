import React from 'react';
import { Files } from 'lucide-react';
import type { LetibotFilesContract } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { Counts, NewFileBadge, splitPath, useDiffReveal } from './DiffCard';

/**
 * The `letibot-files` fence of a turn: one row per file with its counts. Where the message holds
 * the file's diff card, the row is a button that jumps to it, opening all of it; a file whose
 * diff the head did not send is a plain row.
 */
export default function FilesCard({ files }: { files: LetibotFilesContract }) {
  const localize = useLocalize();
  const { has, reveal } = useDiffReveal();
  const rows = files.files;
  if (rows.length === 0) {
    return null;
  }
  return (
    <div
      data-testid="letibot-files"
      className="not-prose border-border-medium bg-surface-secondary my-1 w-full min-w-0 overflow-hidden rounded-xl border text-xs"
    >
      <div className="text-text-secondary text-3xs flex items-center gap-1.5 px-3 py-2 font-medium tracking-wide uppercase">
        <Files className="size-3.5" aria-hidden="true" />
        {localize('com_ui_letibot_files_changed')}
      </div>
      <ul className="border-border-light border-t">
        {rows.map((file, index) => {
          const { dir, name } = splitPath(file.path);
          const row = (
            <>
              <span className="flex min-w-0 flex-1 items-center font-mono" dir="auto">
                <span className="min-w-0 truncate">{dir}</span>
                <span className="shrink-0">{name}</span>
              </span>
              {file.created && <NewFileBadge />}
              <Counts added={file.added} removed={file.removed} testId="letibot-file-counts" />
            </>
          );
          return (
            <li
              key={`${file.path}-${index}`}
              className="border-border-light border-b last:border-b-0"
            >
              {has(file.path) ? (
                <button
                  type="button"
                  data-testid="letibot-file-row"
                  data-file-path={file.path}
                  title={file.path}
                  onClick={() => reveal(file.path)}
                  className="hover:bg-surface-hover focus-visible:ring-focus-subtle flex w-full items-center gap-2 px-3 py-1.5 text-left focus-visible:ring-2 focus-visible:outline-hidden focus-visible:ring-inset max-md:min-h-10"
                >
                  {row}
                </button>
              ) : (
                <div
                  data-testid="letibot-file-row"
                  data-file-path={file.path}
                  title={file.path}
                  className="flex items-center gap-2 px-3 py-1.5"
                >
                  {row}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
