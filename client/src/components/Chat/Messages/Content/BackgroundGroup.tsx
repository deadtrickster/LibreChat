import { useState } from 'react';
import { ChevronRight, CornerDownRight } from 'lucide-react';
import { cn } from '@librechat/client';
import { noteIcon } from '@librechat/chat/components';
import type { NoticeProps } from '@librechat/chat/components';
import { useLocalize } from '~/hooks';
import { backgroundRows, noteCounts } from './background';
import type { BackgroundItem, BackgroundRow } from './background';
import LetibotNotice from './Parts/LetibotNotice';

type Note = Omit<NoticeProps, 'placement'>;
type Item = BackgroundItem<Note>;

const KIND_WORD: Readonly<Record<string, string>> = {
  room: 'com_ui_note_room',
  monitor: 'com_ui_note_monitor',
  meanwhile: 'com_ui_note_meanwhile',
  transcript_note: 'com_ui_note',
};

/**
 * A run of background turns as one block: folded, one line with the kinds it holds and how many;
 * open, the notes and the model's no-op answers as tight rows, identical notes once with a count.
 */
export type { Note as BackgroundNoteProps };

export default function BackgroundGroup({ items }: { items: Item[] }) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const rows: BackgroundRow<Note>[] = backgroundRows(items);
  const notes = rows.flatMap((row) => (row.type === 'note' ? [row.note] : []));
  const counts = noteCounts(notes);
  const icons = [...new Map(notes.map((n) => [noteIcon(n.kind ?? '', n.label), n])).keys()];
  const word = (w: string) => (KIND_WORD[w] ? localize(KIND_WORD[w] as never) : w);
  const summary = counts.map(([w, n]) => `${n} ${word(w)}`).join(' · ');
  const total = localize('com_ui_background_updates', { 0: String(rows.length) });

  return (
    <div
      className="not-prose text-text-secondary my-1.5 w-full min-w-0 text-xs"
      data-testid="background-group"
      data-open={open ? 'true' : 'false'}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${total}: ${summary}`}
        onClick={() => setOpen((v) => !v)}
        className="hover:text-text-primary focus-visible:ring-text-primary touch:min-h-10 flex w-full min-w-0 items-center gap-1.5 rounded-sm text-start focus-visible:ring-2 focus-visible:outline-hidden"
        data-testid="background-summary"
      >
        <span className="flex shrink-0 items-center gap-0.5" aria-hidden="true">
          {icons.slice(0, 3).map((Icon, i) => (
            <Icon key={i} className="size-3.5" />
          ))}
        </span>
        <span className="min-w-0 flex-1 truncate leading-5">{summary}</span>
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
        />
      </button>
      {open && (
        <div
          className="border-border-light ms-1.5 mt-0.5 flex flex-col border-s ps-2"
          data-testid="background-rows"
        >
          {rows.map((row, i) =>
            row.type === 'note' ? (
              <div key={i} className="flex min-w-0 items-start gap-1" data-testid="background-note">
                <div className="min-w-0 flex-1">
                  <LetibotNotice {...row.note} placement="inline" className="my-0" />
                </div>
                {row.times > 1 && (
                  <span className="text-text-tertiary shrink-0 leading-5" data-testid="note-times">
                    ×{row.times}
                  </span>
                )}
              </div>
            ) : (
              <div
                key={i}
                className="flex min-w-0 items-start gap-1.5 leading-5"
                data-testid="background-reply"
              >
                <CornerDownRight aria-hidden="true" className="mt-[3px] size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate" title={row.text}>
                  {row.text}
                </span>
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}
