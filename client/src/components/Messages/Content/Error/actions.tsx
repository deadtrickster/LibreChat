import { useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import { ErrorTypes, ViolationTypes, findMessageById } from 'librechat-data-provider';
import { readNumber, readString } from '@librechat/chat';
import type { ErrorPayload } from '@librechat/chat';
import { ErrorAction, ErrorActions, upstreamReason } from '@librechat/chat/components';
import {
  useMessagesIsSubmitting,
  useIsMessagesViewReadOnly,
  useOptionalMessagesOperations,
  useOptionalMessagesConversation,
} from '~/Providers/MessagesViewContext';
import useGetAddedConvo from '~/hooks/Conversations/useGetAddedConvo';
import { useMessageContext } from '~/Providers/MessageContext';
import { useGetStartupConfig } from '~/data-provider';
import { ChatContext } from '~/Providers/ChatContext';
import { useLocalize, useNewConvo } from '~/hooks';
import { extractJson, isJson } from '~/utils/json';
import { deadReasonOf, isOnFallback } from './fallback';

/** What a failure's card offers as buttons. */
export type ErrorFixes = { retry: boolean; switchModel: boolean; newChat: boolean };

const CONTEXT_TYPES = new Set<string>([
  ErrorTypes.INPUT_LENGTH,
  ErrorTypes.EMPTY_MESSAGES,
  ErrorTypes.FINAL_CONTEXT_OVERFLOW,
]);

/** Model failures a retry or another model can fix. Anything else is not the model's. */
const MODEL_TYPES = new Set<string>([
  ErrorTypes.UPSTREAM_MODEL_ERROR,
  ErrorTypes.MODEL_STREAM_CLOSED,
  ErrorTypes.MODEL_STREAM_STALLED,
  ErrorTypes.MODEL_EMPTY_RESPONSE,
  ErrorTypes.MODEL_RATE_LIMIT,
  ErrorTypes.MODEL_NOT_FOUND,
  ErrorTypes.INVALID_REQUEST,
  ErrorTypes.GOOGLE_ERROR,
]);

function parse(text: string): ErrorPayload | undefined {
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
 * The fixes a failure has, read from what was persisted. A context overflow is fixed by a new
 * chat, an empty or dead provider by another model, and a passing failure also by a retry. A
 * typed failure that is not the model's (a limit, a ban, a moderation block) gets none.
 */
export function errorFixesFor(text: string): ErrorFixes | undefined {
  const json = parse(text);
  if (json == null) {
    return text.trim() === '' ? undefined : { retry: true, switchModel: true, newChat: false };
  }
  const type = readString(json, 'type') ?? readString(json, 'code');
  if (type != null && CONTEXT_TYPES.has(type)) {
    return { retry: false, switchModel: true, newChat: true };
  }
  if (type != null && (Object.values(ViolationTypes) as string[]).includes(type)) {
    return undefined;
  }
  if (
    type != null &&
    !MODEL_TYPES.has(type) &&
    (Object.values(ErrorTypes) as string[]).includes(type)
  ) {
    return undefined;
  }
  const reason = upstreamReason(json, readNumber(json, 'status'));
  if (reason === 'context_too_long') {
    return { retry: false, switchModel: true, newChat: true };
  }
  if (
    reason === 'out_of_balance' ||
    reason === 'invalid_key' ||
    type === ErrorTypes.MODEL_NOT_FOUND
  ) {
    return { retry: false, switchModel: true, newChat: false };
  }
  return { retry: true, switchModel: true, newChat: false };
}

/** Opens the chat's model picker, the same way its keyboard shortcut does. */
function openModelPicker() {
  document.querySelector<HTMLElement>('[data-testid="model-selector-button"]')?.click();
}

/**
 * The buttons under a failed reply: "Try again" makes a new version of the reply, "Pick another
 * model" opens the picker, "New chat" leaves a chat too long for the model. Only a live, writable
 * native chat offers them; a letibot session recovers its own way.
 */
export default function ErrorFixActions({ text, messageId }: { text: string; messageId?: string }) {
  const chat = useContext(ChatContext);
  const readOnly = useIsMessagesViewReadOnly();
  const { conversation } = useOptionalMessagesConversation();
  const fixes = errorFixesFor(text);
  if (chat == null || readOnly || fixes == null || conversation?.subagentThread != null) {
    return null;
  }
  if ((conversation?.endpoint as string | null | undefined) === 'letibot') {
    return null;
  }
  return <LiveErrorFixActions text={text} fixes={fixes} rowMessageId={messageId} />;
}

function LiveErrorFixActions({
  text,
  fixes,
  rowMessageId,
}: {
  text: string;
  fixes: ErrorFixes;
  rowMessageId?: string;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const chat = useContext(ChatContext);
  const isSubmitting = useMessagesIsSubmitting();
  const { getMessages, regenerate } = useOptionalMessagesOperations();
  const { messageId: contextMessageId } = useMessageContext();
  const getAddedConvo = useGetAddedConvo();
  const { newConversation } = useNewConvo();
  const { data: startupConfig } = useGetStartupConfig();

  const message = findMessageById(getMessages(), rowMessageId ?? contextMessageId);
  /** The fallback card already offers the one model that is known to work. */
  const fallback = startupConfig?.fallbackModel;
  const fallbackShown =
    fallback != null &&
    deadReasonOf(parse(text)) != null &&
    !isOnFallback(chat?.conversation, fallback);
  const retry = fixes.retry && message != null && message.isCreatedByUser !== true;
  const switchModel = fixes.switchModel && !fallbackShown;
  if (!retry && !switchModel && !fixes.newChat) {
    return null;
  }

  return (
    <ErrorActions>
      {retry && (
        <ErrorAction
          onClick={() => message != null && regenerate(message, { addedConvo: getAddedConvo() })}
          disabled={isSubmitting}
        >
          {localize('com_ui_try_again')}
        </ErrorAction>
      )}
      {fixes.newChat && (
        <ErrorAction
          onClick={() => {
            newConversation();
            navigate('/c/new');
          }}
          disabled={isSubmitting}
        >
          {localize('com_ui_new_chat')}
        </ErrorAction>
      )}
      {switchModel && (
        <ErrorAction
          variant={retry || fixes.newChat ? 'outline' : undefined}
          onClick={openModelPicker}
          disabled={isSubmitting}
        >
          {localize('com_ui_pick_another_model')}
        </ErrorAction>
      )}
    </ErrorActions>
  );
}
