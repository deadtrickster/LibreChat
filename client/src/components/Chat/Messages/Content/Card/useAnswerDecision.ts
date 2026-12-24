/**
 * The one answer function: whatever raised the card, its answer goes through `answerDecision`.
 *
 * A remote card posts to the letibot card routes (a value to the secret route, kept nowhere); a
 * native ask submits through the resumable transport and patches the timeline's ask part; a native
 * approval sends one decision per paused call straight in the resume request, so a value typed for
 * a call sits in no state on the way. A failure comes back as `{ ok: false, error }` so the card can
 * show it; nothing here throws at the caller.
 */
import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type { Agents, LetibotCardsResponse } from 'librechat-data-provider';
import {
  letibotCardsKey,
  submitLetibotCardSecret,
  useAnswerLetibotCardMutation,
} from '~/data-provider/Letibot/cards';
import { useResumeSubmit } from '../ApprovalContext';
import { useLocalize } from '~/hooks';
import type {
  CardAnswerResult,
  CardCallDecision,
  CardResolution,
  DockCard,
  RememberedNotice,
} from './model';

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

/** One call's decision as the resume route takes it. */
function wireDecision(
  toolCallId: string,
  decision: CardCallDecision,
): Agents.ToolApprovalWireResolution {
  switch (decision.decision) {
    case 'approve_always':
      return { tool_call_id: toolCallId, decision: 'approve', scope: 'session' };
    case 'edit':
      return { tool_call_id: toolCallId, decision: 'edit', editedArguments: decision.args };
    case 'respond':
      return { tool_call_id: toolCallId, decision: 'respond', responseText: decision.text };
    case 'value':
      return { tool_call_id: toolCallId, decision: 'value', value: decision.value };
    default:
      return { tool_call_id: toolCallId, decision: decision.decision };
  }
}

/** What a native approval card's answer decides for each paused call; null when it decides
 *  nothing the calls allow. One answer on a one-decision card applies to every call. */
export function approvalDecisions(
  card: DockCard['card'],
  toolCallIds: string[],
  resolution: CardResolution,
): Agents.ToolApprovalWireResolution[] | null {
  if (toolCallIds.length === 0) {
    return null;
  }
  if (resolution.kind === 'decisions') {
    const out: Agents.ToolApprovalWireResolution[] = [];
    for (const id of toolCallIds) {
      const decision = resolution.decisions[id];
      if (decision == null) {
        return null;
      }
      out.push(wireDecision(id, decision));
    }
    return out;
  }
  let decision: CardCallDecision | null = null;
  if (resolution.kind === 'choice') {
    const id = card.options.find((option) => option.number === resolution.number)?.optionId;
    if (id === 'approve' || id === 'approve_always' || id === 'reject') {
      decision = { decision: id };
    }
  } else if (resolution.kind === 'reply' && resolution.text.trim() !== '') {
    decision = { decision: 'respond', text: resolution.text.trim() };
  } else if (resolution.kind === 'refuse') {
    decision = { decision: 'reject' };
  } else if (resolution.kind === 'edit' && toolCallIds.length === 1) {
    decision = { decision: 'edit', args: resolution.args };
  } else if (resolution.kind === 'value' && toolCallIds.length === 1 && resolution.value !== '') {
    decision = { decision: 'value', value: resolution.value };
  }
  if (decision == null) {
    return null;
  }
  const chosen = decision;
  return toolCallIds.map((id) => wireDecision(id, chosen));
}

/** What an accepted approval remembers: an approve on a call the server marked remembered, or
 *  an approve for the session. Null when nothing was remembered. */
export function rememberedNoticeOf(
  card: DockCard['card'],
  remember: Record<string, 'chat' | 'always'> | undefined,
  decisions: Agents.ToolApprovalWireResolution[],
): RememberedNotice | null {
  const toolOf = new Map((card.calls ?? []).map((call) => [call.id, call.target]));
  let scope: RememberedNotice['scope'] | null = null;
  const tools: string[] = [];
  const undoTools: string[] = [];
  for (const decision of decisions) {
    if (decision.decision !== 'approve') {
      continue;
    }
    const tool = toolOf.get(decision.tool_call_id) ?? '';
    const remembered = remember?.[decision.tool_call_id];
    const session = 'scope' in decision && decision.scope === 'session';
    if (tool === '' || (remembered == null && !session)) {
      continue;
    }
    scope = remembered === 'always' || scope === 'always' ? 'always' : 'chat';
    if (!tools.includes(tool)) {
      tools.push(tool);
    }
    if (remembered != null && !undoTools.includes(tool)) {
      undoTools.push(tool);
    }
  }
  return scope == null ? null : { scope, tools, undoTools };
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
              ? {
                  choice: resolution.number,
                  ...(resolution.pattern ? { pattern: resolution.pattern } : {}),
                }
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

      // A native tool approval: the card's decisions, one for each paused call, sent as they are.
      const decisions = approvalDecisions(card, ref.toolCallIds, resolution);
      if (decisions == null) {
        return { ok: false, error: localize('com_ui_approval_error') };
      }
      const outcome = await new Promise<true | { expired: boolean }>((settle) => {
        const accepted = submitToolApproval(ref.actionId, {
          decisions,
          onSuccess: () => settle(true),
          onError: (error) => settle({ expired: isExpired(error) }),
        });
        if (!accepted) {
          settle({ expired: false });
        }
      });
      if (outcome === true) {
        const remembered = rememberedNoticeOf(card, ref.remember, decisions);
        return remembered != null ? { ok: true, remembered } : { ok: true };
      }
      if (outcome.expired) {
        return { ok: false, error: localize('com_ui_approval_expired'), expired: true };
      }
      return { ok: false, error: localize('com_ui_approval_error') };
    },
    [
      answerMutation,
      conversationId,
      generationActive,
      localize,
      queryClient,
      submitAskAnswer,
      submitToolApproval,
    ],
  );
}
