/**
 * The one answer function: whatever raised the card, its answer goes through `answerDecision`.
 *
 * A remote card posts to the letibot card routes (a value to the secret route, kept nowhere); a
 * native ask submits through the resumable transport and patches the timeline's ask part; a native
 * approval records one decision per paused tool call and submits the batch. A failure comes back as
 * `{ ok: false, error }` so the card can show it; nothing here throws at the caller.
 */
import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type { LetibotCardsResponse } from 'librechat-data-provider';
import {
  letibotCardsKey,
  submitLetibotCardSecret,
  useAnswerLetibotCardMutation,
} from '~/data-provider/Letibot/cards';
import { useApprovalContext, useResumeSubmit } from '../ApprovalContext';
import { useLocalize } from '~/hooks';
import type { CardAnswerResult, CardResolution, DockCard } from './model';

function remoteError(error: unknown): string {
  const message = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
  return typeof message === 'string' && message.trim()
    ? message.trim()
    : 'The card could not be answered';
}

function isExpired(error: unknown): boolean {
  return (error as { response?: { status?: number } })?.response?.status === 409;
}

/** The answer string a choice or reply names for a question card. */
function answerOf(card: DockCard['card'], resolution: CardResolution): string | null {
  if (resolution.kind === 'reply') {
    return resolution.text.trim();
  }
  if (resolution.kind === 'choice') {
    const option = card.options.find((entry) => entry.number === resolution.number);
    return option != null ? (option.optionId ?? option.label) : null;
  }
  return null;
}

export type AnswerDecisionOptions = {
  endpoint?: string | null;
  model?: string | null;
  conversationId?: string | null;
  /** The conversation's turn is in flight: an answer must not disturb its streaming messages. */
  generationActive?: boolean;
};

export function useAnswerDecision({
  endpoint,
  model,
  conversationId,
  generationActive = false,
}: AnswerDecisionOptions): (
  entry: DockCard,
  resolution: CardResolution,
) => Promise<CardAnswerResult> {
  const queryClient = useQueryClient();
  const localize = useLocalize();
  const answerMutation = useAnswerLetibotCardMutation(endpoint ?? '', model ?? '');
  const { submitAskAnswer, submitToolApproval } = useResumeSubmit();
  const { setDecision } = useApprovalContext();

  return useCallback(
    async (entry: DockCard, resolution: CardResolution): Promise<CardAnswerResult> => {
      const { card, ref } = entry;
      if (ref.source === 'letibot') {
        const reqId = ref.reqId.trim();
        if (reqId === '') {
          return { ok: false, error: localize('com_ui_card_failed') };
        }
        if (resolution.kind === 'value' || resolution.kind === 'refuse') {
          const outcome = await submitLetibotCardSecret({
            endpoint: ref.endpoint,
            model: ref.model,
            req_id: reqId,
            ...(resolution.kind === 'value' ? { value: resolution.value } : { refuse: true }),
          });
          if (!outcome.ok) {
            return {
              ok: false,
              error: outcome.status === 404 ? 'This request is no longer waiting' : outcome.error,
            };
          }
          /* The value left once and the card is gone: drop it from the dock list and let the
           * presence summary re-read; nothing else on this path ever held it. */
          queryClient.setQueryData<LetibotCardsResponse>(
            letibotCardsKey(ref.endpoint, ref.model),
            (previous: LetibotCardsResponse | undefined) =>
              previous == null
                ? previous
                : { cards: previous.cards.filter((item) => item.req_id !== reqId) },
          );
          void queryClient.invalidateQueries([QueryKeys.letibotOpenCards]);
          return { ok: true };
        }
        if (resolution.kind !== 'choice' && resolution.kind !== 'reply') {
          return { ok: false, error: localize('com_ui_card_failed') };
        }
        try {
          const result = await answerMutation.mutateAsync({
            endpoint: ref.endpoint,
            model: ref.model,
            req_id: reqId,
            ...(conversationId ? { conversation_id: conversationId } : {}),
            ...(resolution.kind === 'choice'
              ? { choice: resolution.number }
              : { text: resolution.text }),
          });
          /* The server settled the message that held this card, so its line reads answered once
           * re-read. A turn in flight keeps its streaming messages as they are. */
          if (!generationActive && conversationId) {
            void queryClient.invalidateQueries([QueryKeys.messages, conversationId]);
          }
          return { ok: true, ...(result.answered && result.follow ? { follow: true } : {}) };
        } catch (error) {
          return { ok: false, error: remoteError(error) };
        }
      }

      if (ref.source === 'native-ask') {
        let submission: string | Record<string, string> | null = null;
        if (resolution.kind === 'answers') {
          submission = resolution.answers;
        } else {
          const value = answerOf(card, resolution);
          if (value == null) {
            return { ok: false, error: localize('com_ui_ask_answer_error') };
          }
          if (ref.batched) {
            const questionId = ref.questionIds[0];
            if (questionId == null) {
              return { ok: false, error: localize('com_ui_ask_answer_error') };
            }
            submission = { [questionId]: value };
          } else {
            submission = value;
          }
        }
        const started = await new Promise<boolean>((settle) => {
          const accepted = submitAskAnswer(
            ref.actionId,
            submission as string | Record<string, string>,
            {
              onSuccess: () => settle(true),
              onError: () => settle(false),
            },
          );
          if (!accepted) {
            settle(false);
          }
        });
        return started ? { ok: true } : { ok: false, error: localize('com_ui_ask_answer_error') };
      }

      // A native tool approval: one decision, applied to every paused call of the batch.
      if (resolution.kind !== 'choice') {
        return { ok: false, error: localize('com_ui_approval_error') };
      }
      const option = card.options.find((entryOption) => entryOption.number === resolution.number);
      const decision = option?.optionId;
      if (decision !== 'approve' && decision !== 'reject') {
        return { ok: false, error: localize('com_ui_approval_error') };
      }
      for (const toolCallId of ref.toolCallIds) {
        setDecision(ref.actionId, toolCallId, { tool_call_id: toolCallId, decision });
      }
      const outcome = await new Promise<true | { expired: boolean }>((settle) => {
        const accepted = submitToolApproval(ref.actionId, {
          onSuccess: () => settle(true),
          onError: (error) => settle({ expired: isExpired(error) }),
        });
        if (!accepted) {
          settle({ expired: false });
        }
      });
      if (outcome === true) {
        return { ok: true };
      }
      return {
        ok: false,
        error: localize(outcome.expired ? 'com_ui_approval_expired' : 'com_ui_approval_error'),
      };
    },
    [
      answerMutation,
      conversationId,
      generationActive,
      localize,
      queryClient,
      setDecision,
      submitAskAnswer,
      submitToolApproval,
    ],
  );
}
