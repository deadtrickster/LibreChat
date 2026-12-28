import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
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
 * A run of background turns as one block: folded, one line with the kinds it holds and how many,
 * the model's replies counted too; open, its rows, identical notes once with a count.
 */
export type { Note as BackgroundNoteProps };

export default function BackgroundGroup({
  items,
  after,
  defaultOpen = false,
}: {
  items: Item[];
  /** `loud` draws every note as it is, so the run starts open. */
  defaultOpen?: boolean;
  /** What the run follows. The parts sit in a flex column, where margins do not collapse: the
   *  gap is kept to what one block of text would show. */
  after?: 'prose' | 'note';
}) {
  const localize = useLocalize();
  const [open, setOpen] = useState(defaultOpen);
  const rows: BackgroundRow<Note>[] = backgroundRows(items);
  const notes = rows.flatMap((row) => (row.type === 'note' ? [row.note] : []));
  const counts = noteCounts(notes);
  const icons = [...new Map(notes.map((n) => [noteIcon(n.kind ?? '', n.label), n])).keys()];
  const word = (w: string) => (KIND_WORD[w] ? localize(KIND_WORD[w] as never) : w);
  const replies = rows.filter((row) => row.type === 'reply').length;
  const summary = [
    ...counts.map(([w, n]) => `${n} ${word(w)}`),
    ...(replies > 0 ? [localize('com_ui_background_replies' as never, { count: replies })] : []),
  ].join(' · ');
  const total = localize('com_ui_background_updates' as never, { count: notes.length });

  return (
    <div
      className={cn(
        'not-prose text-text-secondary my-1.5 w-full min-w-0 text-xs last:mb-0',
        after === 'prose' && 'mt-0',
        after === 'note' && 'mt-1',
      )}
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
        <span className="min-w-0 flex-1 truncate leading-5">
          {/* The total where the row has room; a phone reads the counts alone. */}
          <span className="max-sm:hidden" data-testid="background-total">
            {total} ·{' '}
          </span>
          {summary}
        </span>
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
        />
      </button>
      {open && (
        /* On a phone the rows end short of the scroll-to-bottom button's column, so it never
           covers a row's end. */
        <div className="mt-0.5 flex flex-col ps-5 max-sm:pe-12" data-testid="background-rows">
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
              /* The model's own words: plain and brighter than the notes, as the TUI draws them. */
              <div
                key={i}
                className="text-text-primary min-w-0 text-sm leading-6 break-words whitespace-pre-wrap"
                data-testid="background-reply"
              >
                {row.text}
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}
