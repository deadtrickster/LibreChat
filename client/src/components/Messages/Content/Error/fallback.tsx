import { useContext, useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useToastContext } from '@librechat/client';
import { QueryKeys } from 'librechat-data-provider';
import type { TConversation, TMessage } from 'librechat-data-provider';
import {
  useMessagesIsSubmitting,
  useIsMessagesViewReadOnly,
  useOptionalMessagesConversation,
} from '~/Providers/MessagesViewContext';
import { useSwitchToFallbackMutation } from '~/data-provider/Social';
import { readObject, readNumber, readString } from '@librechat/chat';
import type { ErrorPayload } from '@librechat/chat';
import { useGetStartupConfig } from '~/data-provider';
import { ChatContext } from '~/Providers/ChatContext';
import { useLocalize } from '~/hooks';
import { extractJson, isJson } from '~/utils/json';
import { ErrorAction, ErrorActions } from '@librechat/chat/components';

/** The two failures that mean the provider itself is out, rather than this request being wrong. */
export type DeadReason = 'out_of_balance' | 'invalid_key';

const DEAD_BY_STATUS: Record<number, DeadReason> = {
  401: 'invalid_key',
  402: 'out_of_balance',
  403: 'invalid_key',
};

/**
 * Whether a persisted failure says the provider is out, read the same way the copy above it is:
 * the server's own `reason`, else what the status says. A payload nested under `error` — the shape
 * a provider's own body arrives in — is read there as well.
 */
export function deadReasonOf(payload: ErrorPayload | undefined): DeadReason | undefined {
  if (payload == null) {
    return undefined;
  }
  const declared =
    readString(payload, 'reason') ?? readString(readObject(payload, 'error'), 'reason');
  if (declared === 'out_of_balance' || declared === 'invalid_key') {
    return declared;
  }
  const status =
    readNumber(payload, 'status') ?? readNumber(readObject(payload, 'error'), 'status');
  return status != null ? DEAD_BY_STATUS[status] : undefined;
}

function parsePayload(text: string): ErrorPayload | undefined {
  const jsonString = extractJson(text);
  if (!isJson(jsonString)) {
    return undefined;
  }
  try {
    return JSON.parse(jsonString) as ErrorPayload;
  } catch {
    return undefined;
  }
}

/**
 * Whether a chat already runs the fallback. The card under an old failure is then spent: the
 * move was made, and clicking again would only say so.
 */
export function isOnFallback(
  conversation:
    | { endpoint?: string | null; model?: string | null; spec?: string | null }
    | null
    | undefined,
  fallback: { endpoint: string; model: string; spec?: string } | undefined,
): boolean {
  if (conversation == null || fallback == null) {
    return false;
  }
  if (fallback.spec != null) {
    return conversation.spec === fallback.spec;
  }
  return conversation.endpoint === fallback.endpoint && conversation.model === fallback.model;
}

/**
 * The way out of a turn whose provider refused its own API: the chat moves onto the model the
 * deployment named as its fallback. It changes the selection and records the switch, and resends
 * nothing — the next message typed is what the fallback answers. Nothing is offered when the
 * deployment names no fallback, which is the same silence as any other unset setting.
 */
export default function FallbackSwitchActions({ text }: { text: string }) {
  const localize = useLocalize();
  const chat = useContext(ChatContext);
  const readOnly = useIsMessagesViewReadOnly();
  const isSubmitting = useMessagesIsSubmitting();
  const { conversation } = useOptionalMessagesConversation();
  const { data: startupConfig } = useGetStartupConfig();
  const queryClient = useQueryClient();

  const deadReason = useMemo(() => deadReasonOf(parsePayload(text)), [text]);
  const fallback = startupConfig?.fallbackModel;
  const conversationId = conversation?.conversationId;
  const { showToast } = useToastContext();

  /**
   * The picker caches the endpoint config for the whole session, so the grey it gains from this
   * failure would only appear on the next reload. Asking once, here, is what makes the provider
   * disappear from the list while the reader is still looking at its failure.
   */
  useEffect(() => {
    if (deadReason == null) {
      return;
    }
    void queryClient.invalidateQueries([QueryKeys.endpoints]);
  }, [deadReason, queryClient]);

  const switchConvo = useSwitchToFallbackMutation({
    onSuccess: (data) => {
      /* The server's selection is the conversation's own shape; its endpoint is a string where the
       * state wants an EModelEndpoint, as it is everywhere a custom endpoint is selected. */
      const fields = data.selection as unknown as Pick<
        TConversation,
        'endpoint' | 'endpointType' | 'model'
      >;
      chat?.setConversation((prev) => {
        if (!prev) {
          return prev;
        }
        const next: TConversation = { ...prev, ...fields };
        /* The fallback's own spec replaces the chat's: a plain model has none. */
        if (data.selection.spec) {
          next.spec = data.selection.spec;
        } else {
          delete next.spec;
        }
        /* A chat that ran an agent leaves it: the fallback is a plain model. */
        if (prev.agent_id != null) {
          delete next.agent_id;
        }
        return next;
      });
      if (data.message != null && conversationId != null) {
        const message = data.message as TMessage;
        const add = (messages: TMessage[]) => [
          ...messages.filter((row) => row.messageId !== message.messageId),
          message,
        ];
        /* A chat begun on /c/new is still read under that key: the pane writes every key it reads. */
        const shown = chat?.getMessages();
        if (chat != null && shown != null) {
          chat.setMessages(add(shown));
        } else {
          queryClient.setQueryData<TMessage[]>([QueryKeys.messages, conversationId], (messages) =>
            messages == null ? messages : add(messages),
          );
        }
      }
    },
    onError: () => {
      /** The chat stayed where it was; saying so is the whole of what the reader can act on. */
      showToast({ message: localize('com_ui_switch_to_model_failed'), status: 'error' });
    },
  });

  if (deadReason == null || fallback == null || chat == null || readOnly) {
    return null;
  }
  if (conversationId == null || conversationId === 'new') {
    return null;
  }
  if (isOnFallback(chat.conversation, fallback)) {
    return null;
  }

  return (
    <ErrorActions>
      <ErrorAction
        onClick={() => switchConvo.mutate({ conversationId })}
        disabled={isSubmitting || switchConvo.isLoading}
      >
        {localize('com_ui_switch_to_model', { 0: fallback.label })}
      </ErrorAction>
    </ErrorActions>
  );
}
