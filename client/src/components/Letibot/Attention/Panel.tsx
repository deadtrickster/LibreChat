import { useEffect, useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Pin, X } from 'lucide-react';
import { cn, disabledFillClasses, disabledInkClasses } from '@librechat/client';
import { QueryKeys } from 'librechat-data-provider';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import type { LetibotAttentionItem, LetibotDigest } from '~/data-provider/Letibot/attention';
import {
  letibotAttentionKey,
  useDismissLetibotDigestMutation,
  useLetibotAttentionQuery,
} from '~/data-provider/Letibot/attention';
import { postLetibotRoomMessage, letibotRoomsKey } from '~/data-provider/Letibot/rooms';
import { answerLetibotCard, letibotCardsKey } from '~/data-provider/Letibot/cards';
import { roomRefusal } from '~/data-provider/Letibot/rooms';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import useOpenLetibotSession from '~/hooks/Letibot/useOpenLetibotSession';
import {
  attentionCount,
  cardChoices,
  digestLines,
  freeReply,
  isValueCard,
  itemSource,
  setAppBadge,
  waitedFor,
} from './model';

const KIND_LABEL: Record<string, TranslationKeys> = {
  card: 'com_ui_letibot_attention_kind_card',
  blocker: 'com_ui_letibot_attention_kind_blocker',
  board: 'com_ui_letibot_attention_kind_board',
  external: 'com_ui_letibot_attention_kind_external',
  notice: 'com_ui_letibot_attention_kind_notice',
};

const FAILURE_LABEL: Record<string, TranslationKeys> = {
  not_owner: 'com_ui_letibot_rooms_not_owner',
  no_attention: 'com_ui_letibot_attention_old_head',
};

const BUTTON = cn(
  'border-border-medium text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 max-w-full items-center justify-center rounded-md border px-2.5 text-xs font-medium outline-hidden focus-visible:ring-2 disabled:opacity-50',
  disabledInkClasses,
);
const PRIMARY = cn(
  'bg-surface-submit text-white hover:bg-surface-submit-hover focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-md px-3 text-xs font-medium outline-hidden focus-visible:ring-2 disabled:opacity-50',
  disabledFillClasses,
);

function DigestCard({
  digest,
  onDismiss,
  dismissing,
}: {
  digest: LetibotDigest;
  onDismiss: () => void;
  dismissing: boolean;
}) {
  const localize = useLocalize();
  return (
    <section
      data-testid="letibot-attention-digest"
      aria-label={localize('com_ui_letibot_attention_digest')}
      className="border-border-medium bg-surface-secondary mx-2 mb-2 rounded-lg border p-2"
    >
      <div className="flex items-start gap-2">
        <Pin className="text-text-secondary mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <h3 className="text-text-primary min-w-0 flex-1 text-sm font-medium break-words">
          {digest.title}
        </h3>
        <button
          type="button"
          data-testid="letibot-attention-digest-dismiss"
          onClick={onDismiss}
          disabled={dismissing}
          aria-label={localize('com_ui_letibot_attention_digest_dismiss')}
          className="text-text-secondary hover:text-text-primary focus-visible:ring-text-primary inline-flex size-10 shrink-0 items-center justify-center rounded-md outline-hidden focus-visible:ring-2"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div className="mt-1 space-y-0.5 text-xs">
        {digestLines(digest.text).map((line, index) => (
          <p
            key={index}
            className={
              line.heading
                ? 'text-text-primary pt-1 font-semibold'
                : 'text-text-secondary break-words'
            }
          >
            {line.text}
          </p>
        ))}
      </div>
    </section>
  );
}

/** A blocker is answered in its own thread, as the operator: the seat that stopped reads it there. */
function BlockerReply({ item, endpoint }: { item: LetibotAttentionItem; endpoint: string }) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const id = useId();
  const send = async () => {
    if (text.trim() === '' || item.seq == null || !item.room) {
      return;
    }
    setBusy(true);
    setFailed('');
    try {
      await postLetibotRoomMessage(endpoint, item.room, { text: text.trim(), thread: item.seq });
      setText('');
    } catch (error) {
      setFailed(roomRefusal(error).message || localize('com_ui_letibot_attention_failed'));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: letibotAttentionKey(endpoint) });
      void queryClient.invalidateQueries({ queryKey: letibotRoomsKey(endpoint) });
    }
  };
  return (
    <div className="mt-2 space-y-1.5">
      <label htmlFor={id} className="sr-only">
        {localize('com_ui_letibot_attention_answer_label')}
      </label>
      <textarea
        id={id}
        data-testid="letibot-attention-reply-input"
        value={text}
        rows={2}
        onChange={(e) => setText(e.target.value)}
        placeholder={localize('com_ui_letibot_attention_answer_placeholder')}
        className="border-border-medium bg-surface-primary text-text-primary w-full resize-y rounded-md border px-2 py-1.5 text-sm"
      />
      <button
        type="button"
        data-testid="letibot-attention-reply-send"
        className={PRIMARY}
        disabled={text.trim() === '' || busy}
        onClick={() => void send()}
      >
        {localize('com_ui_letibot_attention_reply')}
      </button>
      {failed !== '' && (
        <p data-testid="letibot-attention-error" className="text-text-warning text-xs">
          {failed}
        </p>
      )}
    </div>
  );
}

function CardAnswer({ item, endpoint }: { item: LetibotAttentionItem; endpoint: string }) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [stale, setStale] = useState(false);
  const id = useId();
  const model = item.model ?? '';
  const reqId = typeof item.card?.req_id === 'string' ? item.card.req_id : '';
  const send = async (pick: { choice?: number; text?: string }) => {
    if (model === '' || reqId === '') {
      return;
    }
    setBusy(true);
    setFailed('');
    try {
      const result = await answerLetibotCard({ endpoint, model, req_id: reqId, ...pick });
      if (result.answered === false) {
        setStale(true);
      }
    } catch (error) {
      setFailed(
        (error as { response?: { data?: { error?: string } } })?.response?.data?.error ??
          localize('com_ui_letibot_attention_failed'),
      );
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: letibotAttentionKey(endpoint) });
      void queryClient.invalidateQueries({ queryKey: letibotCardsKey(endpoint, model) });
      void queryClient.invalidateQueries({ queryKey: [QueryKeys.letibotOpenCards] });
    }
  };
  const choices = cardChoices(item);
  return (
    <div className="mt-2 space-y-1.5">
      {choices.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group">
          {choices.map((choice) => (
            <button
              key={choice.index}
              type="button"
              data-testid="letibot-attention-choice"
              data-choice={choice.index}
              className={BUTTON}
              disabled={busy}
              onClick={() => void send({ choice: choice.index })}
            >
              <span className="truncate">{choice.label}</span>
            </button>
          ))}
        </div>
      )}
      {freeReply(item) && (
        <div className="flex gap-1.5">
          <label htmlFor={id} className="sr-only">
            {localize('com_ui_letibot_attention_answer_label')}
          </label>
          <input
            id={id}
            data-testid="letibot-attention-card-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={localize('com_ui_letibot_attention_answer_placeholder')}
            className="border-border-medium bg-surface-primary text-text-primary min-h-10 min-w-0 flex-1 rounded-md border px-2 text-sm"
          />
          <button
            type="button"
            data-testid="letibot-attention-card-send"
            className={PRIMARY}
            disabled={busy || text.trim() === ''}
            onClick={() => void send({ text: text.trim() })}
          >
            {localize('com_ui_letibot_attention_answer')}
          </button>
        </div>
      )}
      {stale && (
        <p data-testid="letibot-attention-stale" className="text-text-secondary text-xs">
          {localize('com_ui_letibot_attention_stale')}
        </p>
      )}
      {failed !== '' && (
        <p data-testid="letibot-attention-error" className="text-text-warning text-xs">
          {failed}
        </p>
      )}
    </div>
  );
}

function Item({
  item,
  endpoint,
  nowMs,
  onOpenSession,
}: {
  item: LetibotAttentionItem;
  endpoint: string;
  nowMs: number;
  onOpenSession: (model: string) => void;
}) {
  const localize = useLocalize();
  const kindKey = KIND_LABEL[item.kind];
  const waited = waitedFor(nowMs, item.since_ms);
  const source = itemSource(item);
  const openable = (item.model ?? '') !== '';
  return (
    <li
      data-testid="letibot-attention-item"
      data-kind={item.kind}
      data-id={item.id}
      className="border-border-light mx-2 mb-2 rounded-lg border p-2"
    >
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span className="bg-surface-tertiary text-text-secondary shrink-0 rounded px-1.5 py-0.5 font-medium">
          {kindKey ? localize(kindKey) : item.kind}
        </span>
        <span className="text-text-secondary min-w-0 flex-1 truncate" title={source}>
          {source}
        </span>
        {waited !== '' && (
          <span
            data-testid="letibot-attention-age"
            className="text-text-secondary shrink-0 tabular-nums"
          >
            {waited}
          </span>
        )}
      </div>
      {item.title !== '' && (
        <p className="text-text-primary mt-1 text-sm font-medium break-words">{item.title}</p>
      )}
      {item.body !== '' && (
        <p className="text-text-secondary mt-0.5 text-sm break-words whitespace-pre-wrap">
          {item.body}
        </p>
      )}
      {item.kind === 'card' && !isValueCard(item) && <CardAnswer item={item} endpoint={endpoint} />}
      {item.kind === 'blocker' && item.answer === 'room' && (
        <BlockerReply item={item} endpoint={endpoint} />
      )}
      {item.kind === 'board' && (
        <p className="text-text-secondary mt-1 text-xs">
          {localize('com_ui_letibot_attention_board_hint')}
        </p>
      )}
      {openable && (isValueCard(item) || item.kind !== 'card') && (
        <button
          type="button"
          data-testid="letibot-attention-open"
          className={`${BUTTON} mt-2`}
          onClick={() => onOpenSession(item.model as string)}
        >
          {localize(
            isValueCard(item)
              ? 'com_ui_letibot_attention_open_value'
              : 'com_ui_letibot_attention_open_session',
          )}
        </button>
      )}
    </li>
  );
}

/**
 * Everything waiting on the operator across the head's box, oldest first, with the newest morning
 * digest pinned on top. Each item is answered by its own buttons; nothing typed into a chat is ever
 * read as an answer to one.
 */
export default function LetibotAttentionPanel() {
  const localize = useLocalize();
  const headingId = useId();
  const endpoint = useLetibotEndpoint();
  const openSession = useOpenLetibotSession(endpoint);
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error, refetch } = useLetibotAttentionQuery(endpoint);
  const dismiss = useDismissLetibotDigestMutation(endpoint);
  const items = data?.items ?? [];
  const count = attentionCount(items);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const refusal = isError ? roomRefusal(error) : null;
  const failureKey: TranslationKeys =
    (refusal != null ? FAILURE_LABEL[refusal.code] : undefined) ??
    'com_ui_letibot_attention_failed';
  const digest = data?.digest ?? null;

  return (
    <div
      role="region"
      aria-labelledby={headingId}
      data-testid="letibot-attention-panel"
      className="flex h-full w-full flex-col overflow-hidden pt-2"
    >
      <PanelHeader
        title={localize('com_ui_letibot_attention')}
        titleId={headingId}
        action={
          count > 0 ? (
            <span
              data-testid="letibot-attention-count"
              aria-label={localize('com_ui_letibot_attention_count', { count })}
              className="bg-status-warning-subtle text-status-warning shrink-0 rounded-full px-2 py-0.5 text-xs tabular-nums"
            >
              {count > 99 ? '99+' : count}
            </span>
          ) : undefined
        }
      />
      <PanelContent
        isLoading={isLoading}
        isEmpty={isError || (items.length === 0 && digest == null)}
        skeleton={
          <ul aria-hidden="true" className="space-y-2 px-2">
            {Array.from({ length: 3 }, (_, index) => (
              <li key={index} className="bg-surface-secondary h-16 rounded-lg" />
            ))}
          </ul>
        }
        empty={
          <div className="space-y-2 px-3 py-2">
            <p data-testid="letibot-attention-empty" className="text-text-secondary text-xs">
              {isError ? localize(failureKey) : localize('com_ui_letibot_attention_empty')}
            </p>
            {isError && refusal != null && refusal.message !== '' && (
              <p data-testid="letibot-attention-refusal" className="text-text-secondary text-xs">
                {refusal.message}
              </p>
            )}
            {isError && (
              <button type="button" className={BUTTON} onClick={() => void refetch()}>
                {localize('com_ui_letibot_rooms_retry')}
              </button>
            )}
          </div>
        }
      >
        {digest != null && (
          <DigestCard
            digest={digest}
            dismissing={dismiss.isLoading}
            onDismiss={() => dismiss.mutate(digest.id)}
          />
        )}
        {items.length === 0 ? (
          <p
            data-testid="letibot-attention-empty"
            className="text-text-secondary px-3 py-2 text-xs"
          >
            {localize('com_ui_letibot_attention_empty')}
          </p>
        ) : (
          <ul data-testid="letibot-attention-list" className="pb-2">
            {items.map((item) => (
              <Item
                key={item.id}
                item={item}
                endpoint={endpoint}
                nowMs={nowMs}
                onOpenSession={(model) => {
                  openSession({ model_id: model } as Parameters<typeof openSession>[0]);
                  void queryClient.invalidateQueries({ queryKey: letibotAttentionKey(endpoint) });
                }}
              />
            ))}
          </ul>
        )}
        {(data?.errors ?? []).length > 0 && (
          <p data-testid="letibot-attention-partial" className="text-text-secondary px-3 text-xs">
            {localize('com_ui_letibot_attention_partial', {
              sources: (data?.errors ?? [])
                .map((e) => e.session || e.source)
                .filter(Boolean)
                .join(', '),
            })}
          </p>
        )}
      </PanelContent>
    </div>
  );
}

/** The rail's icon for the list, with the count beside it, and the installed app's own badge. */
export function useAttentionBadge(endpoint: string, enabled: boolean): number {
  const { data } = useLetibotAttentionQuery(endpoint, { enabled });
  const count = attentionCount(data?.items ?? []);
  useEffect(() => {
    if (enabled) {
      setAppBadge(count);
    }
  }, [count, enabled]);
  return count;
}
