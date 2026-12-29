import { Fragment, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Info,
  MessagesSquare,
  RotateCcw,
  StickyNote,
  UserRound,
  X,
  XCircle,
} from 'lucide-react';
import { Alert, Button, cn, useLocalize } from '@librechat/client';
import type { NoticeLevel, NoticePayload } from 'librechat-data-provider';
import type { ReactElement, ReactNode } from 'react';
import { knownSince, noticeLevel, noticeTitle, sinceLabel } from './notice';

/**
 * One notice, drawn once. A notice is what a run says about itself instead of replying: a session
 * parked on a provider limit, a turn that failed, a native run that warns without failing. It has
 * two placements and nothing else differs between them — the same icon set, the same ink, the same
 * sentence, the same controls — so a failure in either kind of chat reads the same way.
 *
 * - `inline` is where it arrived, in the turn. `error` is its top level, so an inline error wears
 *   the same box a native failed turn wears; info and warn stay one line, because neither is a
 *   failure.
 * - `pinned` is above the composer, for the notice that still stands: the one line says how long
 *   it has been standing and offers what can be done about it now.
 */

/** Where the notice stands. */
export type NoticePlacement = 'inline' | 'pinned';

/** A control a notice offers: Retry for a failure, Dismiss for a notice that keeps standing. */
export type NoticeAction = {
  id: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
};

export type NoticeProps = {
  level: NoticeLevel;
  /** The sentence the writer chose. */
  text: string;
  /** What it is about: `stall`, `turn_failed`, `stopped`, ... */
  kind?: string;
  /** When it first stood, epoch ms. */
  sinceMs?: number;
  /** The model or session it is about, when it names one. */
  model?: string;
  /** Where a harness note came from (`#host · alex@box`), drawn after its chip. */
  label?: string;
  /** The note's text as written, for its tooltip, when `text` is a shortened copy of it. */
  fullText?: string;
  /** A harness note's folded one-line preview, when the host shortens it (long paths). */
  shortText?: string;
  /** How a harness note's open text is drawn, when the host has richer pieces (tappable paths). */
  renderText?: (text: string) => ReactNode;
  /** What "now" is, so a host with a clock can keep a relative time true without remounting. */
  now?: number;
  placement: NoticePlacement;
  /** Controls the host offers. The inline placement usually has none: it is history. */
  actions?: NoticeAction[];
  /**
   * A notice that can be put away. The pinned one takes it: Escape closes it, and the host moves
   * focus wherever it wants it — the key only reaches here from inside the notice.
   */
  onDismiss?: () => void;
  /** The notice's own body, when the host has one: a classified provider failure, not its prose. */
  children?: ReactNode;
  className?: string;
};

/* A pinned info notice is good news, so it wears the neutral box: the info fill was the loudest
   block on the screen. */
const LEVEL = {
  info: { icon: Info, ink: 'text-status-info', alert: 'neutral' },
  warn: { icon: AlertTriangle, ink: 'text-status-warning', alert: 'warning' },
  error: { icon: XCircle, ink: 'text-status-error', alert: 'error' },
} as const;

/** The box a failed turn is drawn in — the same one every other failure in the transcript uses. */
const ERROR_BOX =
  'border-status-error-border bg-status-error-subtle text-text-secondary rounded-xl border px-4 py-3 text-sm';

/**
 * Lines the harness put in the session (a monitor finding, a relayed room message) and their chip.
 * They are not the model's answer and not trouble, so they read as a quiet system line.
 */
const NOTE_CHIP: Readonly<Record<string, string>> = {
  monitor: 'com_ui_note_monitor',
  room: 'com_ui_note_room',
  meanwhile: 'com_ui_note_meanwhile',
  daemon: 'com_ui_note_daemon',
  prompt: 'com_ui_note_prompt',
  transcript_note: 'com_ui_note',
};

/** The tag a harness line opens with, which its chip already says. */
const OWN_TAG = /^\[(?:monitor|meanwhile)\]\s*/;

export function isTranscriptNote(kind?: string): boolean {
  return kind != null && Object.prototype.hasOwnProperty.call(NOTE_CHIP, kind);
}

const NOTE_ICON: Readonly<Record<string, typeof Info>> = {
  monitor: Activity,
  room: MessagesSquare,
  meanwhile: MessagesSquare,
  daemon: Info,
  prompt: UserRound,
  transcript_note: StickyNote,
};

/** A daemon line's icon by its tag; the tag itself is not drawn, the icon says it. */
const DAEMON_ICON: Readonly<Record<string, typeof Info>> = {
  restart: RotateCcw,
};

export function noteIcon(kind: string, label?: string): typeof Info {
  if (kind === 'daemon') {
    return (label && DAEMON_ICON[label]) || Info;
  }
  return NOTE_ICON[kind] ?? StickyNote;
}

/** `alex@box1` as `alex`: the box is in the tooltip, the row has no room for it. */
export function shortHandle(from: string): string {
  const at = from.indexOf('@');
  return at > 0 ? from.slice(0, at) : from;
}

/** A line longer than this may not fit one phone row, so it folds behind a disclosure. */
const NOTE_FOLD_CHARS = 40;

/* One line: icon, room and sender as plain short words, then the text cut at the edge. A note
   opens to read whole; folded it never takes a second line. */
const ROW = 'flex items-start gap-x-1.5';
const TEXT = 'min-w-0 flex-1 basis-0 leading-5';

const NOTE_CHIP_CLASS = 'text-text-tertiary shrink-0 leading-5';
/** The kind word and the sender: the TUI's light accent on the muted line. */
const NOTE_KIND_CLASS = 'text-note-kind leading-5';

/** `#host · alex@box1` as two words, a room and a sender; a daemon line's tag is not drawn. */
function labelChips(
  kind: string,
  label: string | undefined,
): { testId: string; text: string; title: string }[] {
  if (!label || kind === 'daemon') {
    return [];
  }
  const cut = label.indexOf(' · ');
  if (label.startsWith('#') && cut > 0) {
    const from = label.slice(cut + 3);
    return [
      { testId: 'notice-room', text: label.slice(0, cut), title: label.slice(0, cut) },
      { testId: 'notice-from', text: shortHandle(from), title: from },
    ];
  }
  return [{ testId: 'notice-tag', text: label, title: label }];
}

function TranscriptNote({
  kind,
  text,
  label,
  fullText,
  shortText,
  renderText,
  className,
}: {
  kind: string;
  text: string;
  label?: string;
  fullText?: string;
  shortText?: string;
  renderText?: (text: string) => ReactNode;
  className: string;
}) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const cut = text.indexOf('\n');
  /* The chip names the kind, so the `[monitor]` tag the line opened with is not said twice. */
  const head = (cut < 0 ? text : text.slice(0, cut)).replace(OWN_TAG, '');
  const rest = cut < 0 ? '' : text.slice(cut + 1).trim();
  const preview = (shortText ?? text).split('\n')[0].replace(OWN_TAG, '');
  const draw = (value: string): ReactNode => (renderText ? renderText(value) : value);
  /* A line that opens with its sender's name ("alex joined") says who already. */
  const chipsShown = labelChips(kind, label)
    .filter((chip) => !(chip.testId === 'notice-from' && head.startsWith(`${chip.text} `)))
    .sort((a, b) => Number(b.testId === 'notice-from') - Number(a.testId === 'notice-from'));
  /* The TUI's note line: plain muted words, the kind and the sender lightly coloured, ` · ` between,
     no pills and no icon. */
  const sep = (
    <span aria-hidden="true" className="text-text-tertiary shrink-0 leading-5">
      ·
    </span>
  );
  const chips = (
    <>
      <span className={cn(NOTE_KIND_CLASS, 'shrink-0')} data-testid="notice-chip">
        {kind === 'daemon' && label ? label : localize(NOTE_CHIP[kind])}
      </span>
      {chipsShown.map((chip) => (
        <Fragment key={chip.testId}>
          {sep}
          <span
            className={cn(
              chip.testId === 'notice-from' ? NOTE_KIND_CLASS : NOTE_CHIP_CLASS,
              'max-w-[30%] min-w-0 shrink-0 truncate',
            )}
            title={chip.title}
            data-testid={chip.testId}
          >
            {chip.text}
          </span>
        </Fragment>
      ))}
      {sep}
    </>
  );
  const attrs = {
    role: 'note',
    'data-testid': 'notice',
    'data-level': 'info',
    'data-placement': 'inline',
    'data-kind': kind,
    'data-note': 'true',
    ...(label ? { 'data-label': label } : {}),
    ...(kind === 'daemon' && label ? { 'data-tag': label } : {}),
    ...(fullText && fullText !== text ? { title: fullText } : {}),
  };
  /* A prompt another head sent is the person's words: primary ink, the size of the prose. */
  const line = cn(
    'not-prose my-0.5 w-full min-w-0',
    kind === 'prompt' ? 'text-text-primary text-sm' : 'text-text-secondary text-xs',
  );
  if (rest === '' && head.length <= NOTE_FOLD_CHARS && chipsShown.length === 0) {
    return (
      <div {...attrs} className={cn(line, ROW, className)}>
        {chips}
        {/* One line like the TUI's; the whole sentence is its title. */}
        <span className={cn(TEXT, 'truncate')} title={head} data-testid="notice-text">
          {draw(head)}
        </span>
      </div>
    );
  }
  // Folded, the note is one line; open, it reads whole, its paths shortened until tapped.
  return (
    <details
      {...attrs}
      open={open}
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
      className={cn(line, 'group/note', className)}
    >
      {/* On touch the tap area grows past the line, not the line: a 40px row left a wide gap
          under the note and none over it. It lies over the text after it, which paints later. */}
      <summary
        className={cn(
          ROW,
          "touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-2.5 touch:after:z-[1] touch:after:content-[''] relative cursor-pointer list-none [&::-webkit-details-marker]:hidden",
        )}
      >
        {chips}
        <span className={cn(TEXT, open ? 'break-words' : 'truncate')} data-testid="notice-text">
          {open ? draw(head) : preview}
        </span>
        <span aria-hidden="true" className="shrink-0 leading-5 group-open/note:rotate-90">
          ›
        </span>
      </summary>
      {rest !== '' && (
        <div
          className="border-border-light ms-2 mt-1 border-s ps-2 [overflow-wrap:anywhere] whitespace-pre-wrap"
          data-testid="notice-body"
        >
          {draw(rest)}
        </div>
      )}
    </details>
  );
}

export function Notice({
  level,
  text,
  kind,
  sinceMs,
  model,
  label,
  fullText,
  shortText,
  renderText,
  now = Date.now(),
  placement,
  actions = [],
  onDismiss,
  children,
  className = '',
}: NoticeProps): ReactElement {
  const localize = useLocalize();
  const known = noticeLevel(level);
  const { icon: Icon, ink } = LEVEL[known];
  const notice: NoticePayload = { level: known, text, kind, sinceMs, model };
  const pinned = placement === 'pinned';
  const dismissible = onDismiss != null;
  const [open, setOpen] = useState(false);

  const content = (
    <>
      <Icon className={cn('size-4 shrink-0', ink)} aria-hidden="true" data-testid="notice-icon" />
      {/* Pinned, the sentence keeps eight rem to itself: below that the 40px controls it shares
          the line with would leave nothing to read, so the row wraps and they take a line. */}
      <div className={cn('min-w-0', pinned ? 'grow basis-32' : 'flex-1')} data-testid="notice-body">
        {children ?? (
          /* Pinned, the sentence takes two lines before it is cut: one line cut a provider's name
             and its verb apart. `block` is what lets the clamp cut at all. */
          <span
            className={cn(
              'text-text-primary block',
              pinned && 'break-words',
              pinned && !open && 'line-clamp-2',
              pinned && 'cursor-pointer',
            )}
            title={text}
            data-open={pinned && open ? 'true' : undefined}
            /* A tap reads a cut sentence whole: a title is no help on a touch screen. */
            onClick={pinned ? () => setOpen((was) => !was) : undefined}
          >
            {text}
            {pinned && knownSince(sinceMs) && (
              <span
                className="text-text-secondary ms-2 text-xs whitespace-nowrap"
                data-testid="notice-since"
              >
                {localize('com_ui_notice_since', { since: sinceLabel(sinceMs, now) })}
              </span>
            )}
          </span>
        )}
      </div>
      {/* Pinned, the age rides at the end of the sentence, so the dismiss cross keeps its line. */}
      {(!pinned || children != null) && knownSince(sinceMs) && (
        <span
          className="text-text-secondary shrink-0 text-xs whitespace-nowrap"
          data-testid="notice-since"
        >
          {localize('com_ui_notice_since', { since: sinceLabel(sinceMs, now) })}
        </span>
      )}
      {(actions.length > 0 || dismissible) && (
        /* One group, so the controls move to the line below together instead of leaving a lone
           cross behind the sentence when only the cross no longer fits. */
        <div className="flex shrink-0 items-center gap-2">
          {actions.map((action) => (
            <Button
              key={action.id}
              type="button"
              variant="outline"
              /* A pinned action is tapped on a phone, and the theme's button height is the target
                 the reflow gate measures; a 28px chip is 12 short of it. */
              size={pinned ? 'default' : 'xs'}
              data-testid={`notice-action-${action.id}`}
              disabled={action.disabled}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
          {dismissible && (
            <Button
              type="button"
              variant="quiet"
              size={pinned ? 'icon' : 'icon-xs'}
              data-testid="notice-action-dismiss"
              aria-label={localize('com_ui_dismiss')}
              onClick={onDismiss}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
    </>
  );

  const dataAttrs = {
    'data-testid': 'notice',
    'data-level': known,
    'data-placement': placement,
    'data-kind': kind || undefined,
  };

  if (pinned) {
    return (
      <Alert
        variant={LEVEL[known].alert}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        icon={false}
        title={noticeTitle(notice, now)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && onDismiss) {
            event.preventDefault();
            onDismiss();
          }
        }}
        size="compact"
        className={cn('mb-2', className)}
        data-open={open ? 'true' : undefined}
        {...dataAttrs}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{content}</div>
      </Alert>
    );
  }

  if (!pinned && known === 'info' && isTranscriptNote(kind) && children == null) {
    return (
      <TranscriptNote
        kind={kind as string}
        text={text}
        label={label}
        fullText={fullText}
        shortText={shortText}
        renderText={renderText}
        className={className}
      />
    );
  }

  if (known === 'error') {
    return (
      <div
        role="alert"
        aria-live="assertive"
        title={noticeTitle(notice, now)}
        className={cn(ERROR_BOX, 'flex w-full items-start gap-2', className)}
        {...dataAttrs}
      >
        {content}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      title={noticeTitle(notice, now)}
      className={cn('not-prose my-1 flex w-full items-center gap-2 text-sm', className)}
      {...dataAttrs}
    >
      {content}
    </div>
  );
}

export default Notice;
