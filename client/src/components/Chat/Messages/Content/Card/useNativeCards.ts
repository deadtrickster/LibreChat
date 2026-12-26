/**
 * A native chat's waiting cards: the run's pending action while it is paused for a person — an
 * `ask_user_question` pause or a tool-approval pause — as the same dock cards a remote session's
 * cards are.
 */
import { useMemo } from 'react';
import { useAtomValue } from 'jotai';
import { pendingApprovalActionFamily } from '@librechat/chat/react';
import {
  Constants,
  approvalToolCallIds,
  askQuestionIds,
  cardFromPendingAction,
  isBatchedAsk,
} from 'librechat-data-provider';
import type { DockCard } from './model';

export function useNativeCards(
  conversationId: string | null | undefined,
  active: boolean,
): DockCard[] {
  const pending = useAtomValue(pendingApprovalActionFamily(conversationId ?? Constants.NEW_CONVO));
  return useMemo<DockCard[]>(() => {
    if (!active || !conversationId || pending == null) {
      return [];
    }
    const card = cardFromPendingAction(pending);
    if (card == null) {
      return [];
    }
    if (pending.payload.type === 'ask_user_question') {
      return [
        {
          card,
          ref: {
            source: 'native-ask',
            actionId: pending.actionId,
            conversationId,
            batched: isBatchedAsk(pending.payload),
            questionIds: askQuestionIds(pending.payload),
          },
        },
      ];
    }
    if (pending.payload.type === 'tool_approval') {
      const remember: Record<string, 'chat' | 'always'> = {};
      for (const config of pending.payload.review_configs ?? []) {
        if (config.remember_scope === 'chat' || config.remember_scope === 'always') {
          remember[config.tool_call_id] = config.remember_scope;
        }
      }
      return [
        {
          card,
          ref: {
            source: 'native-approval',
            actionId: pending.actionId,
            conversationId,
            toolCallIds: approvalToolCallIds(pending.payload),
            remember,
          },
        },
      ];
    }
    return [];
  }, [active, conversationId, pending]);
}
