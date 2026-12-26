import { useRef, useState } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, CircleHelp, CornerDownRight, Pin, Reply } from 'lucide-react';
import { cn } from '@librechat/client';
import { useLocalize } from '~/hooks';
import type { LetibotRoomMessage, LetibotRoomRef } from '~/data-provider/Letibot/rooms';
import RoomMarkdown from './Markdown';
import RoomPictures from './Pictures';
import RoomFiles from './Files';
import { LineMenuButton, LineMenuPanel, Reactions, RefChips, filedRows } from './Marks';
import type { LineMenuState } from './Marks';
import { AgentBadge, RoomAvatar } from './Avatar';
import { wordsWithoutPictures } from './pictureModel';
import { isOwnLine, KIND_LABEL, lineNeed } from './model';
import { dayDate, dayWord, exactTime, isPerson, shortName, snippet, timeLabel } from './timeline';
import type { TimelineDay, TimelineGroup } from './timeline';

/** How long a touch rests on a line before its details open. */
const LONG_PRESS_MS = 500;

export function DaySeparator({ item }: { item: TimelineDay }) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const now = new Date();
  const word = dayWord(item.day, now);
  let label = dayDate(item.ts, now, i18n.language);
  if (word === 'today') {
    label = localize('com_ui_letibot_rooms_today');
  } else if (word === 'yesterday') {
    label = localize('com_ui_letibot_rooms_yesterday');
  }
  return (
    <li
      role="separator"
      data-testid="letibot-room-day"
      data-day={item.day}
      className="flex items-center gap-2 py-2"
    >
      <span aria-hidden="true" className="bg-border-light h-px flex-1" />
      <span className="text-text-secondary text-xs font-medium">{label}</span>
      <span aria-hidden="true" className="bg-border-light h-px flex-1" />
    </li>
  );
}

type LineProps = {
  endpoint: string;
  message: LetibotRoomMessage;
  own: boolean;
  you: string;
  dm: boolean;
  inThread: boolean;
  root: LetibotRoomMessage | null;
  replies: number;
  onOpenThread: (seq: number) => void;
  /** The hover time in the avatar gutter, on every line of someone else's group but the first. */
  gutterTime: boolean;
  room: string;
  /** Pins, reactions and filing: a room's lines have them, a dm conversation's do not. */
  marks: boolean;
  /** The board rows filed from this line, read off its replies. */
  filed: LetibotRoomRef[];
};

/** Clicks on these act on their own, never on the line's details. */
const INTERACTIVE =
  'a, button, input, textarea, select, label, form, img, pre, code, [role="button"]';

function RoomLine({
  endpoint,
  message,
  own,
  you,
  dm,
  inThread,
  root,
  replies,
  onOpenThread,
  gutterTime,
  room,
  marks,
  filed,
}: LineProps) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const [details, setDetails] = useState(false);
  const [menu, setMenu] = useState<LineMenuState>('none');
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressed = useRef(false);
  const attachments = message.attachments ?? [];
  // A picture is drawn; any other file (a text page, a log) is a chip with its name and size.
  const pictures = attachments.filter((a) => a.mime == null || a.mime.startsWith('image/'));
  const files = attachments.filter((a) => a.mime != null && !a.mime.startsWith('image/'));
  const words = wordsWithoutPictures(message.text, attachments);
  const exact = exactTime(message.ts, i18n.language);
  const kindKey = KIND_LABEL[message.kind] ?? 'com_ui_letibot_rooms_kind_external';
  const evidence = (message.refs ?? []).filter((ref) => ref.kind === 'evidence');
  const otherRefs = (message.refs ?? []).filter((ref) => ref.kind !== 'evidence');
  const toOther =
    !dm && message.to != null && message.to !== '' && !isOwnLine(message.to, you) && !own;
  const reply = message.thread != null && !inThread;
  /* An ask or a blocker is marked as one; one the reader is to answer says so and offers Answer. */
  const need = lineNeed(message, you, own);

  const toggle = (event: MouseEvent<HTMLDivElement>) => {
    if (pressed.current) {
      pressed.current = false;
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest(INTERACTIVE) != null) {
      return;
    }
    if ((window.getSelection?.()?.toString() ?? '') !== '') {
      return;
    }
    setDetails((open) => !open);
  };
  const cancelPress = () => {
    if (press.current != null) {
      clearTimeout(press.current);
      press.current = null;
    }
  };
  const startPress = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') {
      return;
    }
    cancelPress();
    press.current = setTimeout(() => {
      pressed.current = true;
      setDetails((open) => !open);
    }, LONG_PRESS_MS);
  };

  const badge = need != null && (
    <span
      data-testid="letibot-room-need"
      data-need={need.kind}
      data-you={need.you || undefined}
      className="mb-0.5 flex flex-wrap items-center gap-1.5 text-xs"
    >
      <span
        className={cn(
          'inline-flex items-center gap-1 rounded-full border px-1.5 py-px font-medium',
          need.kind === 'blocker'
            ? 'border-border-destructive text-text-destructive'
            : 'border-border-medium text-text-primary',
        )}
      >
        {need.kind === 'blocker' ? (
          <CircleAlert className="size-3" aria-hidden="true" />
        ) : (
          <CircleHelp className="size-3" aria-hidden="true" />
        )}
        {localize(
          need.kind === 'blocker'
            ? 'com_ui_letibot_rooms_need_blocker'
            : 'com_ui_letibot_rooms_need_question',
        )}
      </span>
      {need.you && (
        <span className="bg-surface-submit rounded-full px-1.5 py-px font-medium text-white">
          {localize('com_ui_letibot_rooms_need_you')}
        </span>
      )}
    </span>
  );

  const body = (
    <>
      {badge}
      {reply && (
        <button
          type="button"
          data-testid="letibot-room-reply-to"
          onClick={() => onOpenThread(message.thread as number)}
          className="text-text-secondary hover:text-text-primary -my-3 flex min-h-10 max-w-full min-w-0 items-center gap-1 text-start text-xs"
        >
          <CornerDownRight className="size-3 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {root != null
              ? `${isOwnLine(root.author, you) ? localize('com_ui_letibot_rooms_you') : shortName(root.author)}: ${snippet(root.text) || '…'}`
              : localize('com_ui_letibot_rooms_reply_to', { seq: message.thread })}
          </span>
        </button>
      )}
      {toOther && (
        <span
          data-testid="letibot-room-to"
          title={message.to ?? ''}
          className="text-text-secondary block truncate text-xs"
        >
          {localize('com_ui_letibot_rooms_addressed_to', { seat: shortName(message.to ?? '') })}
        </span>
      )}
      {words.trim() !== '' && (
        <div
          data-testid="letibot-room-text"
          className={cn(
            'markdown prose message-content light text-text-primary max-w-none text-sm break-words',
            own ? 'w-fit' : 'w-full',
            '[&_li]:my-0.5 [&_li]:ps-0.5 [&_li>p]:my-0 [&_ol]:my-1.5 [&_ol]:ps-5 [&_p]:my-1.5 [&_ul]:my-1.5 [&_ul]:ps-5 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
          )}
        >
          <RoomMarkdown text={words} you={[you, 'operator']} />
        </div>
      )}
    </>
  );

  return (
    <div
      data-testid="letibot-room-message"
      data-seq={message.seq}
      data-kind={message.kind}
      data-say={message.say || undefined}
      data-thread={message.thread ?? ''}
      data-own={own || undefined}
      data-pinned={message.pinned != null ? 'true' : undefined}
      title={exact}
      onClick={toggle}
      onPointerDown={startPress}
      onPointerUp={cancelPress}
      onPointerLeave={cancelPress}
      onPointerCancel={cancelPress}
      className={cn(
        'group/line data-[flash=true]:bg-surface-tertiary relative min-w-0 rounded-md transition-colors',
        own && 'flex w-full flex-col items-end',
        marks && !own && 'pe-10 md:pe-8',
      )}
    >
      {(marks || message.pinned != null) && (
        <span className={cn('absolute top-0 flex items-center', own ? 'start-0' : 'end-0')}>
          {message.pinned != null && (
            <span
              data-testid="letibot-room-pinned-mark"
              title={localize('com_ui_letibot_rooms_pinned_by', { by: message.pinned.by })}
              className="text-text-secondary shrink-0 px-1 text-xs"
            >
              <Pin className="inline size-3" aria-hidden="true" />
              <span className="sr-only">
                {localize('com_ui_letibot_rooms_pinned_by', { by: message.pinned.by })}
              </span>
            </span>
          )}
          {marks && (
            <span className="opacity-100 transition-opacity md:opacity-0 md:group-focus-within/line:opacity-100 md:group-hover/line:opacity-100">
              <LineMenuButton
                state={menu}
                onToggle={() => setMenu((was) => (was === 'none' ? 'menu' : 'none'))}
              />
            </span>
          )}
        </span>
      )}
      {gutterTime && (
        <time
          aria-hidden="true"
          className="text-text-secondary text-3xs absolute -start-10 top-0.5 hidden w-8 text-end tabular-nums group-hover/line:block"
        >
          {timeLabel(message.ts, i18n.language)}
        </time>
      )}
      {own ? (
        (words.trim() !== '' || reply) && (
          <div className="rounded-theme-surface rounded-ee-theme-control bg-surface-user-message max-w-[85%] min-w-0 px-3 py-2">
            {body}
          </div>
        )
      ) : (
        <div className="min-w-0">{body}</div>
      )}
      {pictures.length > 0 && (
        <div className={cn('min-w-0', own ? 'flex max-w-[85%] justify-end' : 'max-w-full')}>
          <RoomPictures endpoint={endpoint} pictures={pictures} />
        </div>
      )}
      {files.length > 0 && (
        <div className={cn('min-w-0', own ? 'flex max-w-[85%] justify-end' : 'max-w-full')}>
          <RoomFiles endpoint={endpoint} files={files} />
        </div>
      )}
      <RefChips refs={message.refs ?? []} />
      <RefChips
        refs={filed}
        lead={localize('com_ui_letibot_rooms_filed')}
        testId="letibot-room-filed"
      />
      <Reactions message={message} endpoint={endpoint} room={room} />
      {marks && (
        <LineMenuPanel
          message={message}
          endpoint={endpoint}
          room={room}
          state={menu}
          setState={setMenu}
        />
      )}
      {need?.you && !inThread && !dm && replies === 0 && (
        <button
          type="button"
          data-testid="letibot-room-answer"
          onClick={() => onOpenThread(message.seq)}
          className="border-border-medium text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary mt-1 inline-flex min-h-10 items-center gap-1.5 self-start rounded-lg border px-3 text-xs font-medium outline-hidden focus-visible:ring-2"
        >
          <Reply className="size-3.5" aria-hidden="true" />
          {localize('com_ui_letibot_rooms_answer')}
        </button>
      )}
      {replies > 0 && (
        <button
          type="button"
          data-testid="letibot-room-thread"
          onClick={() => onOpenThread(message.seq)}
          className="text-text-secondary hover:text-text-primary focus-visible:ring-text-primary -ms-2 inline-flex min-h-10 min-w-10 items-center justify-center self-start rounded-md px-2 text-xs font-medium underline outline-hidden focus-visible:ring-2"
        >
          {localize('com_ui_letibot_rooms_replies', { count: replies })}
        </button>
      )}
      {details && (
        <p
          data-testid="letibot-room-details"
          className="text-text-secondary mt-0.5 text-xs break-words tabular-nums"
        >
          {[
            `#${message.seq}`,
            message.say != null && message.say !== '' && message.say !== 'post' ? message.say : '',
            localize(kindKey),
            exact,
            evidence.length > 0
              ? localize('com_ui_letibot_rooms_evidence', {
                  ids: evidence.map((ref) => ref.id).join(', '),
                })
              : '',
            ...otherRefs.map((ref) => `${ref.kind} ${ref.id}`),
          ]
            .filter((part) => part !== '')
            .join(' · ')}
        </p>
      )}
    </div>
  );
}

/**
 * One author's run of lines. Someone else's: avatar and name on the first line, the agent badge
 * for an agent, the time beside the name. Mine: right-aligned bubbles and the time under them.
 */
export function RoomGroup({
  endpoint,
  group,
  you,
  dm,
  inThread,
  roots,
  rows,
  room,
  marks,
  repliesByRoot,
  onOpenThread,
}: {
  endpoint: string;
  group: TimelineGroup;
  you: string;
  dm: boolean;
  inThread: boolean;
  roots: Map<number, LetibotRoomMessage>;
  /** Every loaded line, for the rows filed from a line. */
  rows: LetibotRoomMessage[];
  room: string;
  marks: boolean;
  repliesByRoot: Map<number, number>;
  onOpenThread: (seq: number) => void;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const kindKey = KIND_LABEL[group.kind] ?? 'com_ui_letibot_rooms_kind_external';
  const first = group.lines[0];
  const last = group.lines[group.lines.length - 1];
  const lines = group.lines.map((message, index) => (
    <RoomLine
      key={message.seq}
      endpoint={endpoint}
      message={message}
      own={group.own}
      you={you}
      dm={dm}
      inThread={inThread}
      root={message.thread != null ? (roots.get(message.thread) ?? null) : null}
      replies={inThread ? 0 : (repliesByRoot.get(message.seq) ?? 0)}
      onOpenThread={onOpenThread}
      gutterTime={!group.own && index > 0}
      room={room}
      marks={marks}
      filed={marks ? filedRows(message.seq, rows) : []}
    />
  ));

  if (group.own) {
    return (
      <li
        data-testid="letibot-room-group"
        data-author={group.author}
        data-own="true"
        className="flex flex-col items-end gap-1 py-1"
      >
        <h3 data-testid="letibot-room-author" className="sr-only" title={group.author}>
          {localize('com_ui_letibot_rooms_you')}
        </h3>
        {lines}
        <time className="text-text-secondary text-2xs tabular-nums">
          {timeLabel(last.ts, i18n.language)}
        </time>
      </li>
    );
  }

  const person = isPerson(group.kind);
  return (
    <li
      data-testid="letibot-room-group"
      data-author={group.author}
      data-person={person || undefined}
      className="flex min-w-0 gap-2 py-1"
    >
      <RoomAvatar handle={group.author} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <h3
            data-testid="letibot-room-author"
            title={`${group.author} · ${localize(kindKey)}`}
            className="text-text-primary min-w-0 truncate text-sm font-semibold"
          >
            {shortName(group.author)}
          </h3>
          {!person && <AgentBadge />}
          <time className="text-text-secondary text-2xs shrink-0 tabular-nums">
            {timeLabel(first.ts, i18n.language)}
          </time>
        </div>
        {lines}
      </div>
    </li>
  );
}
