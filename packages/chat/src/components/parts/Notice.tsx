import { AlertTriangle, Info, X, XCircle } from 'lucide-react';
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
  transcript_note: 'com_ui_note',
};

/** The tag a harness line opens with, which its chip already says. */
const OWN_TAG = /^\[(?:monitor|meanwhile)\]\s*/;

/** Past this many characters a one-line note folds to two lines. */
const LONG_NOTE_CHARS = 160;

export function isTranscriptNote(kind?: string): boolean {
  return kind != null && Object.prototype.hasOwnProperty.call(NOTE_CHIP, kind);
}

function TranscriptNote({
  kind,
  text,
  className,
}: {
  kind: string;
  text: string;
  className: string;
}) {
  const localize = useLocalize();
  const cut = text.indexOf('\n');
  /* The chip names the kind, so the `[monitor]` tag the line opened with is not said twice. */
  const head = (cut < 0 ? text : text.slice(0, cut)).replace(OWN_TAG, '');
  const rest = cut < 0 ? '' : text.slice(cut + 1).trim();
  const chip = (
    <span
      className="border-border-medium text-text-secondary text-2xs shrink-0 rounded-full border px-1.5 py-px leading-4"
      data-testid="notice-chip"
    >
      {localize(NOTE_CHIP[kind])}
    </span>
  );
  const attrs = {
    role: 'note',
    'data-testid': 'notice',
    'data-level': 'info',
    'data-placement': 'inline',
    'data-kind': kind,
    'data-note': 'true',
  };
  const line = 'not-prose text-text-secondary my-1 w-full min-w-0 text-xs';
  /* A path has no spaces to wrap at: it breaks anywhere rather than running past the column. */
  const words = 'min-w-0 [overflow-wrap:anywhere]';
  /* A long one-line note (a monitor finding full of paths) keeps two lines until it is opened. */
  const long = rest === '' && head.length > LONG_NOTE_CHARS;
  // A delivered message keeps one line; its body opens on demand, so a digest stays compact.
  if (rest === '' && !long) {
    return (
      <div {...attrs} className={cn(line, 'flex items-baseline gap-2', className)}>
        {chip}
        <span className={words}>{head}</span>
      </div>
    );
  }
  return (
    <details {...attrs} className={cn(line, 'group/note', className)}>
      <summary className="touch:min-h-10 flex cursor-pointer list-none items-baseline gap-2 [&::-webkit-details-marker]:hidden">
        {chip}
        <span className={cn(words, long && 'line-clamp-2 group-open/note:line-clamp-none')}>
          {head}
        </span>
        <span aria-hidden="true" className="shrink-0 group-open/note:rotate-90">
          ›
        </span>
      </summary>
      {rest !== '' && (
        <div
          className="border-border-light ms-2 mt-1 border-s ps-2 [overflow-wrap:anywhere] whitespace-pre-wrap"
          data-testid="notice-body"
        >
          {rest}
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
            className={cn('text-text-primary block', pinned && 'line-clamp-2 break-words')}
            title={text}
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
        {...dataAttrs}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{content}</div>
      </Alert>
    );
  }

  if (!pinned && known === 'info' && isTranscriptNote(kind) && children == null) {
    return <TranscriptNote kind={kind as string} text={text} className={className} />;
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
