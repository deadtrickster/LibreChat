import { useCallback, useEffect, useState } from 'react';
import { v4 } from 'uuid';
import { useQueryClient } from '@tanstack/react-query';
import { useRecoilValue, useSetRecoilState } from 'recoil';
import {
  Constants,
  QueryKeys,
  addressedPersona,
  postConversationMessage,
  postPersonaMessage,
  replaceSpecialVars,
  resolveMentions,
} from 'librechat-data-provider';
import {
  useContactsQuery,
  usePersonasEnabledQuery,
  useSocialEnabledQuery,
  useConversationMembersQuery,
  useConversationPersonasQuery,
} from 'librechat-data-provider/react-query';
import type { TMessage, TReasoningOverride } from 'librechat-data-provider';
import { useChatContext, useChatFormContext, useAddedChatContext } from '~/Providers';
import { useGetLatestMessage } from '~/hooks/Messages/useLatestMessage';
import { notifyDraftSubmission } from '~/utils/drafts';
import { useAuthContext } from '~/hooks/AuthContext';
import { composerTextareaId } from '~/common';
import store from '~/store';

const INVITE_NOTICE_MS = 8_000;

export default function useSubmitMessage() {
  const { user } = useAuthContext();
  const queryClient = useQueryClient();
  const methods = useChatFormContext();
  const { conversation: addedConvo } = useAddedChatContext();
  const { ask, index, getMessages, setMessages, conversation, files } = useChatContext();
  const getLatestMessage = useGetLatestMessage(index);
  const conversationId = conversation?.conversationId;
  const { data: personasEnabled } = usePersonasEnabledQuery();
  const { data: personas } = useConversationPersonasQuery(
    personasEnabled?.enabled === true && conversationId !== Constants.NEW_CONVO
      ? conversationId
      : null,
  );
  const routed = !!conversationId && conversationId !== Constants.NEW_CONVO;
  const socialEnabled = useSocialEnabledQuery().data?.enabled === true;
  const { data: members } = useConversationMembersQuery(conversationId ?? '', {
    enabled: socialEnabled && routed,
  });
  const { data: contacts } = useContactsQuery({
    enabled: socialEnabled && routed,
    staleTime: 30_000,
  });
  /** People a typed `@name` could not invite; shown under the composer. */
  const [inviteNotice, setInviteNotice] = useState<string[]>([]);

  const autoSendPrompts = useRecoilValue(store.autoSendPrompts);
  const setActivePrompt = useSetRecoilState(store.activePromptByIndex(index));

  useEffect(() => {
    if (inviteNotice.length === 0) {
      return;
    }
    const timer = setTimeout(() => setInviteNotice([]), INVITE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [inviteNotice]);

  const submitMessage = useCallback(
    (data?: {
      text: string;
      overrideFiles?: TMessage['files'];
      overrideQuotes?: string[];
      overrideManualSkills?: string[];
      overrideReasoning?: TReasoningOverride | null;
      overrideClientRequestId?: string;
      overrideRecoverySteerId?: string;
      overrideExpectedPredecessorCreatedAt?: number;
      overrideQueuedMessageOrigin?: unknown;
    }) => {
      if (!data) {
        return console.warn('No data provided to submitMessage');
      }
      const latestMessage = getLatestMessage();
      const plain =
        !addedConvo &&
        !data.overrideFiles?.length &&
        !data.overrideQuotes?.length &&
        data.overrideRecoverySteerId == null &&
        data.overrideQueuedMessageOrigin == null &&
        (files?.size ?? 0) === 0;
      const roomPost = (text: string, post: (message: TMessage) => Promise<unknown>) => {
        const message = {
          messageId: v4(),
          conversationId,
          parentMessageId: latestMessage?.messageId ?? Constants.NO_PARENT,
          text,
          sender: 'User',
          isCreatedByUser: true,
          user: user?.id,
          createdAt: new Date().toISOString(),
        } as TMessage;
        setMessages([...(getMessages() ?? []), message]);
        methods.reset();
        post(message).catch(() => {
          setMessages((getMessages() ?? []).filter((m) => m.messageId !== message.messageId));
          methods.setValue('text', text);
        });
      };
      /* Speaking to a persona is a post to the room: the persona answers, no model turn. */
      const personaHit =
        plain && conversationId && personas?.length
          ? addressedPersona(data.text, personas, { conversationId })
          : null;
      const explicitPersona =
        personaHit != null && (personaHit.reason === 'mention' || personaHit.reason === 'name');
      if (explicitPersona) {
        roomPost(data.text, (message) =>
          postPersonaMessage(conversationId as string, {
            text: data.text,
            messageId: message.messageId,
            parentMessageId: message.parentMessageId ?? undefined,
          }),
        );
        return;
      }
      /* Speaking only to people is a post to the room too: saved once and published, no AI turn.
       * Every `@name` must name someone here or in the sender's contacts; anything else (a
       * persona, an unknown handle, no mention at all) takes the turn it took before. */
      if (plain && routed && socialEnabled && conversationId) {
        const people = new Map<string, { userId: string; name?: string; username?: string }>();
        for (const m of members ?? []) {
          if (m.role === 'persona' || !m.userId) {
            continue;
          }
          people.set(m.userId, { userId: m.userId, name: m.name, username: m.username });
        }
        for (const contact of contacts ?? []) {
          if (contact.userId && !people.has(contact.userId)) {
            people.set(contact.userId, {
              userId: contact.userId,
              name: contact.name,
              username: contact.username,
            });
          }
        }
        const personasHere =
          personas && personas.length > 0
            ? personas
            : (members ?? [])
                .filter((m) => m.role === 'persona' && m.personaId)
                .map((m) => ({ personaId: m.personaId as string, name: m.name ?? '' }));
        const resolved = resolveMentions(data.text, {
          people: [...people.values()],
          personas: personasHere,
        });
        const humanOnly =
          resolved.people.length > 0 &&
          resolved.personas.length === 0 &&
          resolved.unresolved.length === 0;
        if (humanOnly) {
          const text = data.text;
          setInviteNotice([]);
          roomPost(text, (message) =>
            postConversationMessage(conversationId, {
              text,
              messageId: message.messageId,
              parentMessageId: message.parentMessageId ?? undefined,
            }).then((result) => {
              const blocked = (result?.notices ?? [])
                .filter((notice) => notice.code === 'only_owner_can_invite')
                .map((notice) => notice.name || notice.userId || '')
                .filter(Boolean);
              if (blocked.length > 0) {
                setInviteNotice(blocked);
              }
              if ((result?.invited ?? []).length > 0) {
                queryClient.invalidateQueries([
                  QueryKeys.socialConversationMembers,
                  conversationId,
                ]);
                queryClient.invalidateQueries([QueryKeys.socialSharedConversations]);
                queryClient.invalidateQueries([QueryKeys.conversation, conversationId]);
              }
              return result;
            }),
          );
          return;
        }
      }
      /* Its home chat, or a question with one persona present: as before, the persona answers. */
      if (personaHit && conversationId) {
        roomPost(data.text, (message) =>
          postPersonaMessage(conversationId, {
            text: data.text,
            messageId: message.messageId,
            parentMessageId: message.parentMessageId ?? undefined,
          }),
        );
        return;
      }
      const rootMessages = getMessages();
      const isLatestInRootMessages = rootMessages?.some(
        (message) => message.messageId === latestMessage?.messageId,
      );
      if (!isLatestInRootMessages && latestMessage) {
        setMessages([...(rootMessages || []), latestMessage]);
      }

      const submitted = ask(
        {
          text: data.text,
          ...(data.overrideRecoverySteerId != null && {
            overrideUserMessageId: data.overrideRecoverySteerId,
          }),
        },
        {
          addedConvo: addedConvo ?? undefined,
          // Queued during-run messages carry their own consumed attachments,
          // quote chips, and manual skill picks (undefined = drain composer).
          overrideFiles: data.overrideFiles,
          overrideQuotes: data.overrideQuotes,
          overrideManualSkills: data.overrideManualSkills,
          overrideReasoning: data.overrideReasoning,
          overrideClientRequestId: data.overrideClientRequestId,
          overrideRecoverySteerId: data.overrideRecoverySteerId,
          overrideExpectedPredecessorCreatedAt: data.overrideExpectedPredecessorCreatedAt,
          overrideQueuedMessageOrigin: data.overrideQueuedMessageOrigin,
        },
      );
      if (submitted === false) {
        return false;
      }
      if (data.overrideFiles == null && data.overrideQueuedMessageOrigin == null) {
        notifyDraftSubmission(index);
      }
      methods.reset();
    },
    [
      ask,
      user,
      files,
      methods,
      members,
      contacts,
      personas,
      addedConvo,
      setMessages,
      getMessages,
      conversationId,
      routed,
      socialEnabled,
      queryClient,
      getLatestMessage,
    ],
  );

  const submitPrompt = useCallback(
    (text: string) => {
      const parsedText = replaceSpecialVars({ text, user });
      if (autoSendPrompts && submitMessage({ text: parsedText }) !== false) {
        return;
      }
      /** A refused auto-send still belongs to the user. Stage it exactly like
       * a non-auto-sent prompt so every picker, including variable dialogs,
       * preserves the text for the composer's guarded submit route. */

      const textarea = document.getElementById(
        composerTextareaId(index),
      ) as HTMLTextAreaElement | null;
      const currentText = textarea?.value ?? methods.getValues('text');
      const newText = currentText.trim().length > 1 ? `\n${parsedText}` : parsedText;
      setActivePrompt(newText);
    },
    [autoSendPrompts, submitMessage, setActivePrompt, methods, user, index],
  );

  return { submitMessage, submitPrompt, inviteNotice };
}
