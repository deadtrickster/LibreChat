import { useContext, useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { ChatContext } from '~/Providers';
import type { TMessage } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

/** A send that has had this long to start is not still starting. */
export const UNANSWERED_GRACE_MS = 10_000;

export type UnansweredState = 'none' | 'human_only' | 'no_reply';

const isCollabSystem = (message?: TMessage | null): boolean =>
  (message?.metadata as { collabSystem?: unknown } | undefined)?.collabSystem != null;

const isHumanOnly = (message: TMessage): boolean =>
  (message.metadata as { humanOnly?: unknown } | undefined)?.humanOnly === true;

/**
 * Whether `message` is a prompt left without an answer: the newest real line of the branch, with at
 * most shared-chat event rows after it. A post a shared chat kept from the model is `human_only`,
 * anything else `no_reply` once the grace has passed.
 */
export function unansweredState(
  message: TMessage,
  messages: TMessage[] | undefined,
  latestMessageId: string | null | undefined,
  isSubmitting: boolean,
  nowMs: number,
): UnansweredState {
  if (isSubmitting || message.isCreatedByUser !== true || isCollabSystem(message)) {
    return 'none';
  }
  const list = messages ?? [];
  const byId = new Map(list.map((m) => [m.messageId, m]));
  let tail = latestMessageId != null ? byId.get(latestMessageId) : undefined;
  let hops = 0;
  while (tail != null && isCollabSystem(tail) && hops < list.length) {
    tail = tail.parentMessageId != null ? byId.get(tail.parentMessageId) : undefined;
    hops++;
  }
  if (tail?.messageId !== message.messageId) {
    return 'none';
  }
  if (list.some((m) => m.parentMessageId === message.messageId && m.isCreatedByUser !== true)) {
    return 'none';
  }
  if (isHumanOnly(message)) {
    return 'human_only';
  }
  const created = Date.parse(message.createdAt ?? message.clientTimestamp ?? '');
  if (Number.isFinite(created) && nowMs - created < UNANSWERED_GRACE_MS) {
    return 'none';
  }
  return 'no_reply';
}

/**
 * Under a prompt that got no answer: why, in place, and the one action that re-runs that same
 * message (a regenerate of the prompt, so no copy of it is saved). Outside a chat (a shared link,
 * search) there is nothing to re-run and nothing is drawn.
 */
export default function Unanswered({ message }: { message: TMessage }) {
  const localize = useLocalize();
  const chat = useContext(ChatContext);
  const [now, setNow] = useState(() => Date.now());
  const state =
    chat == null
      ? 'none'
      : unansweredState(message, chat.getMessages(), chat.latestMessageId, chat.isSubmitting, now);

  const created = Date.parse(message.createdAt ?? message.clientTimestamp ?? '');
  const waitMs = Number.isFinite(created) ? created + UNANSWERED_GRACE_MS - now : 0;
  useEffect(() => {
    if (state !== 'none' || waitMs <= 0 || chat?.isSubmitting) {
      return;
    }
    const timer = setTimeout(() => setNow(Date.now()), waitMs + 50);
    return () => clearTimeout(timer);
  }, [state, waitMs, chat?.isSubmitting]);

  if (chat == null || state === 'none') {
    return null;
  }
  const reason =
    state === 'human_only'
      ? localize('com_ui_unanswered_human_only')
      : localize('com_ui_unanswered_no_reply');
  const action =
    state === 'human_only'
      ? localize('com_ui_unanswered_ask_model')
      : localize('com_ui_unanswered_resend');
  return (
    <div
      data-testid="unanswered-prompt"
      data-state={state}
      role="status"
      className="text-text-secondary mt-1 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-xs"
    >
      <span data-testid="unanswered-reason" className="min-w-0 break-words">
        {reason}
      </span>
      <button
        type="button"
        data-testid="unanswered-resend"
        onClick={() => chat.regenerate(message)}
        className="border-border-medium text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg border px-3 text-xs font-medium outline-hidden focus-visible:ring-2 md:min-h-8"
      >
        <RotateCcw className="size-3.5" aria-hidden="true" />
        {action}
      </button>
    </div>
  );
}
