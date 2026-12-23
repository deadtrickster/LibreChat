import { Suspense, useMemo } from 'react';
import { ChevronLeft, Loader2 } from 'lucide-react';
import { Skeleton, disabledInkClasses } from '@librechat/client';
import type { LetibotChild, LetibotChildRow, LetibotChildState } from 'librechat-data-provider';
import {
  CHILD_TRANSCRIPT_PAGE,
  childRefusal,
  transcriptRows,
  useLetibotChildTranscriptQuery,
  useLetibotChildrenQuery,
} from '~/data-provider/Letibot/children';
import { lazyWithRecovery } from '~/lib/assets/lazy';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { cn } from '~/utils';
import { relativeActivity } from './activity';

/** The state dot and word of a child, in head-api's own five states. */
export const CHILD_DOT: Record<LetibotChildState, string> = {
  running: 'bg-status-info animate-pulse',
  done: 'bg-status-success',
  'stopped mid-turn': 'bg-status-warning',
  idle: 'bg-status-success',
  stopped: 'bg-border-light',
};

const CHILD_LABEL: Record<LetibotChildState, TranslationKeys> = {
  running: 'com_ui_letibot_child_running',
  done: 'com_ui_letibot_child_done',
  'stopped mid-turn': 'com_ui_letibot_child_stopped_mid_turn',
  idle: 'com_ui_letibot_child_idle',
  stopped: 'com_ui_letibot_child_stopped',
};

/** The word a state chip shows; a state this reader does not know reads as itself. */
export function childStateLabel(
  localize: (key: TranslationKeys) => string,
  state: LetibotChildState,
) {
  return CHILD_LABEL[state] ? localize(CHILD_LABEL[state]) : state;
}

export function ChildStateDot({ state }: { state: LetibotChildState }) {
  return (
    <span
      aria-hidden="true"
      data-testid="letibot-child-dot"
      data-state={state}
      className={cn('size-2 shrink-0 rounded-full', CHILD_DOT[state])}
    />
  );
}

/** A child's row: its title (or its short id), its state, its model and when it last ran. */
export function ChildRow({
  child,
  locale,
  onOpen,
}: {
  child: LetibotChild;
  locale: string;
  onOpen: (child: LetibotChild) => void;
}) {
  const title = child.title !== '' ? child.title : child.id;
  const preview = child.last_message_preview !== '' ? child.last_message_preview : child.model;
  const localize = useLocalize();
  return (
    <li>
      <button
        type="button"
        data-testid="letibot-child-row"
        data-child-id={child.id}
        data-state={child.state}
        onClick={() => onOpen(child)}
        className="hover:bg-surface-hover focus-visible:ring-text-primary flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left outline-hidden focus-visible:ring-2"
      >
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <ChildStateDot state={child.state} />
            <span className="text-text-primary min-w-0 flex-1 truncate text-sm font-medium">
              {title}
            </span>
          </span>
          <span className="text-text-secondary block truncate text-xs" dir="auto">
            {preview}
          </span>
        </span>
        {/* The dot alone is a colour, and a colour is not a word: the state is read as text too. */}
        <span className="text-text-secondary flex shrink-0 flex-col items-end gap-0.5 text-xs">
          <span>{childStateLabel(localize, child.state)}</span>
          <span>{relativeActivity(child.started_ms, locale)}</span>
        </span>
      </button>
    </li>
  );
}

export function ChildListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <ul aria-hidden="true" className="px-2">
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className="flex items-center gap-2 px-2 py-2">
          <Skeleton className="size-2 rounded-full" />
          <div className="flex-1">
            <Skeleton className="h-3.5 w-2/3 rounded" />
            <Skeleton className="mt-1 h-3 w-1/3 rounded" />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The chat's markdown renderer, lazy as every message surface loads it: it carries the maths and
 *  highlighting libraries, which the boot path must not import. */
const Markdown = lazyWithRecovery(() => import('~/components/Chat/Messages/Content/Markdown'));

/** A child's text row, drawn through the chat's markdown renderer under its own Suspense. */
export function ChildMarkdown({ text }: { text: string }) {
  return (
    <div className="markdown prose message-content light w-full break-words">
      <Suspense fallback={<Skeleton className="block h-3 w-2/3 rounded" />}>
        <Markdown content={text} isLatestMessage={false} />
      </Suspense>
    </div>
  );
}

/** Who said a user row: the operator in words, a seat by its handle, nobody as a prompt. */
function speakerWords(
  localize: (key: TranslationKeys) => string,
  speaker: string | undefined,
): string {
  if (speaker === 'operator') {
    return localize('com_ui_letibot_child_operator');
  }
  if (speaker != null && speaker !== '') {
    return speaker;
  }
  return localize('com_ui_letibot_child_prompt');
}

/** A transcript row's speaker label: the operator, a seat, or the child itself. */
function Speaker({ row }: { row: LetibotChildRow }) {
  const localize = useLocalize();
  return (
    <span className="text-text-tertiary block text-xs font-medium" dir="auto">
      {speakerWords(localize, row.speaker)}
    </span>
  );
}

/** The chat's part renderer, lazy as the drawer's markdown is: the renderer registry pulls the
 *  markdown renderer in with it, which the boot path must not import. */
const ChildPart = lazyWithRecovery(() => import('~/components/Chat/Messages/Content/Part'));

/**
 * One row of a child's transcript, read-only. A tool row is the stream's own fence, drawn by the
 * chat's tool-row component, so a chat and the drawer break a call the same way; a text row is
 * markdown, as the chat renders it.
 */
export function ChildTranscriptRow({ row }: { row: LetibotChildRow }) {
  if (row.kind === 'tool') {
    if (row.part != null) {
      return (
        <div data-testid="letibot-child-tool" data-row={row.i} className="not-prose my-1">
          <Suspense fallback={<Skeleton className="block h-4 w-2/3 rounded" />}>
            <ChildPart
              part={row.part}
              isSubmitting={false}
              showCursor={false}
              isCreatedByUser={false}
            />
          </Suspense>
        </div>
      );
    }
    return (
      <div
        data-testid="letibot-child-tool-missing"
        data-row={row.i}
        className="text-text-secondary px-1 text-xs"
      >
        {row.call_id}
      </div>
    );
  }
  if (row.kind === 'assistant') {
    /* A row that carries only calls is their tool rows' preamble; the rows below it say it. */
    if (row.text.trim() === '') {
      return null;
    }
    return (
      <div data-testid="letibot-child-assistant" data-row={row.i} className="min-w-0 px-1">
        <ChildMarkdown text={row.text} />
      </div>
    );
  }
  return (
    <div
      data-testid="letibot-child-user"
      data-row={row.i}
      className="bg-surface-secondary rounded-lg px-3 py-2"
    >
      <Speaker row={row} />
      <div className="text-text-primary markdown prose message-content light w-full text-sm break-words">
        {row.text}
      </div>
    </div>
  );
}

/**
 * One child's transcript: the pages read so far in transcript order, "Load older" walking the
 * `before` cursor to the top. Read-only: a chat never prompts a subagent.
 */
export function ChildTranscript({
  endpoint,
  model,
  child,
  title,
  onBack,
}: {
  endpoint: string;
  model: string;
  child: LetibotChild;
  title: string;
  onBack: () => void;
}) {
  const localize = useLocalize();
  const query = useLetibotChildTranscriptQuery(endpoint, model, child.id, true);
  const rows = useMemo(() => transcriptRows(query.data?.pages), [query.data?.pages]);
  const refusal = query.isError ? childRefusal(query.error) : null;
  const total = query.data?.pages[0]?.total ?? 0;
  const dropped = query.data?.pages[0]?.dropped ?? 0;

  return (
    <div data-testid="letibot-child-transcript" className="flex min-h-0 flex-1 flex-col">
      <div className="border-border-light flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <button
          type="button"
          data-testid="letibot-child-back"
          onClick={onBack}
          aria-label={localize('com_ui_letibot_children')}
          className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-hidden focus-visible:ring-2 md:size-8"
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
        </button>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-text-primary truncate text-sm font-medium" dir="auto">
            {title}
          </span>
          <span className="text-text-secondary flex items-center gap-1.5 text-xs">
            <ChildStateDot state={child.state} />
            <span>{childStateLabel(localize, child.state)}</span>
            {total > 0 && <span>· {total}</span>}
          </span>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {refusal && (
          <p
            role="status"
            data-testid="letibot-child-transcript-error"
            className="text-status-error px-2 py-4 text-sm"
          >
            {refusal.code === 'no_child'
              ? localize('com_ui_letibot_child_not_this_session')
              : localize('com_ui_letibot_children_failed')}
          </p>
        )}
        {query.isLoading && <ChildListSkeleton rows={4} />}
        {rows.length === 0 && query.isSuccess && !refusal && (
          <p className="text-text-secondary px-2 py-4 text-sm">
            {localize('com_ui_letibot_child_transcript_empty')}
          </p>
        )}
        {rows.length > 0 && (
          <ol
            className="flex flex-col gap-2"
            aria-label={localize('com_ui_letibot_child_transcript')}
          >
            {rows.map((row) => (
              <li key={row.i} data-testid="letibot-child-row-item" className="min-w-0">
                <ChildTranscriptRow row={row} />
              </li>
            ))}
          </ol>
        )}
        {query.hasNextPage && (
          <button
            type="button"
            data-testid="letibot-child-load-older"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            className={cn(
              'text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary mx-auto mt-2 flex min-h-10 items-center gap-1.5 rounded-full px-3 text-xs outline-hidden focus-visible:ring-2 md:min-h-0 md:py-1',
              disabledInkClasses,
            )}
          >
            {query.isFetchingNextPage && (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            )}
            {localize('com_ui_letibot_child_load_older')}
          </button>
        )}
        {dropped > 0 && (
          <p className="text-text-tertiary px-2 pt-2 text-xs">
            {localize('com_ui_letibot_child_dropped', { count: dropped })}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * The subagents a session is running or has run, as the drawer's first tab: a list, and behind
 * a row its read-only transcript.
 */
export default function SubagentsTab({
  endpoint,
  model,
  locale,
  child,
  onOpenChild,
  onCloseChild,
}: {
  endpoint: string;
  model: string;
  locale: string;
  child: string | null;
  onOpenChild: (child: LetibotChild) => void;
  onCloseChild: () => void;
}) {
  const localize = useLocalize();
  const query = useLetibotChildrenQuery(endpoint, model, child == null);
  const children = useMemo(() => query.data?.children ?? [], [query.data?.children]);
  const opened = child == null ? null : (children.find((entry) => entry.id === child) ?? null);

  if (child != null) {
    const standIn: LetibotChild = opened ?? {
      id: child,
      title: child,
      state: 'idle',
      model: '',
      started_ms: 0,
      last_message_preview: '',
    };
    return (
      <ChildTranscript
        endpoint={endpoint}
        model={model}
        child={standIn}
        title={standIn.title}
        onBack={onCloseChild}
      />
    );
  }

  const refusal = query.isError ? childRefusal(query.error) : null;
  let emptyKey: TranslationKeys = 'com_ui_letibot_children_empty';
  if (refusal?.code === 'not_owner') {
    emptyKey = 'com_ui_letibot_children_not_owner';
  } else if (refusal?.code === 'no_daemon') {
    emptyKey = 'com_ui_letibot_children_no_daemon';
  } else if (refusal) {
    emptyKey = 'com_ui_letibot_children_failed';
  }

  return (
    <div data-testid="letibot-subagents-tab" className="flex min-h-0 flex-1 flex-col">
      {query.isLoading && <ChildListSkeleton />}
      {!query.isLoading && children.length === 0 && (
        <p
          role="status"
          data-testid="letibot-children-empty"
          className="text-text-secondary px-4 py-6 text-sm"
        >
          {localize(emptyKey)}
        </p>
      )}
      {children.length > 0 && (
        <ul className="px-1">
          {children.map((entry) => (
            <ChildRow key={entry.id} child={entry} locale={locale} onOpen={onOpenChild} />
          ))}
        </ul>
      )}
    </div>
  );
}

export { CHILD_TRANSCRIPT_PAGE };
