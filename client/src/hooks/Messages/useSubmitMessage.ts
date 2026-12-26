import { useCallback, useEffect, useRef, useState } from 'react';
import { v4 } from 'uuid';
import { useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { useRecoilValue, useSetRecoilState } from 'recoil';
import { partitionComposerFiles } from '@librechat/chat';
import { turnRefusalFamily } from '@librechat/chat/react';
import {
  Constants,
  QueryKeys,
  addressedBot,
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
import { refusedTurn } from '~/hooks/Messages/turnRefusal';
import { useGetLatestMessage } from '~/hooks/Messages/useLatestMessage';
import { notifyDraftSubmission } from '~/utils/drafts';
import { repliesModeOf } from '~/hooks/Collab/settings';
import { useAuthContext } from '~/hooks/AuthContext';
import { composerTextareaId } from '~/common';
import { talk as talkToAssistant } from '~/data-provider/Assistant';
import useAssistantChat from '~/components/Assistant/useAssistantChat';
import store from '~/store';

const INVITE_NOTICE_MS = 8_000;
/** A second send of the same words this soon is the same tap delivered twice (a double tap, a
 *  key repeat, Enter plus the button), not a new prompt: a deliberate re-run is Resend. */
export const DUPLICATE_SUBMIT_MS = 2_000;

export default function useSubmitMessage() {
  const { user } = useAuthContext();
  const queryClient = useQueryClient();
  const methods = useChatFormContext();
  const { conversation: addedConvo } = useAddedChatContext();
  const { ask, index, getMessages, setMessages, conversation, files, setFiles } = useChatContext();
  const getLatestMessage = useGetLatestMessage(index);
  const conversationId = conversation?.conversationId;
  const { data: personasEnabled } = usePersonasEnabledQuery();
  const { data: personas } = useConversationPersonasQuery(
    personasEnabled?.enabled === true && conversationId !== Constants.NEW_CONVO
      ? conversationId
      : null,
  );
  const routed = !!conversationId && conversationId !== Constants.NEW_CONVO;
  const { isAssistantChat } = useAssistantChat(conversationId);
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
  /** The line under the composer when a post the server refused leaves the chat. */
  const setTurnRefusal = useSetAtom(turnRefusalFamily(index));

  const lastSubmitRef = useRef<{ key: string; at: number } | null>(null);

  const autoSendPrompts = useRecoilValue(store.autoSendPrompts);
  const setActivePrompt = useSetRecoilState(store.activePromptByIndex(index));

  useEffect(() => {
    if (inviteNotice.length === 0) {
      return;
    }
    const timer = setTimeout(() => setInviteNotice([]), INVITE_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [inviteNotice]);

  const sendMessage = useCallback(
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
      const transportable =
        !addedConvo &&
        !data.overrideFiles?.length &&
        !data.overrideQuotes?.length &&
        data.overrideRecoverySteerId == null &&
        data.overrideQueuedMessageOrigin == null;
      const plain = transportable && (files?.size ?? 0) === 0;
      const roomPost = (
        text: string,
        post: (message: TMessage) => Promise<unknown>,
        attached?: TMessage['files'],
      ) => {
        const message = {
          messageId: v4(),
          conversationId,
          parentMessageId: latestMessage?.messageId ?? Constants.NO_PARENT,
          text,
          sender: 'User',
          isCreatedByUser: true,
          user: user?.id,
          createdAt: new Date().toISOString(),
          ...(attached?.length ? { files: attached } : {}),
        } as TMessage;
        const composerFiles = files;
        setMessages([...(getMessages() ?? []), message]);
        methods.reset();
        setTurnRefusal(null);
        if (attached?.length) {
          setFiles?.(new Map());
        }
        post(message).catch((error: unknown) => {
          lastSubmitRef.current = null;
          setMessages((getMessages() ?? []).filter((m) => m.messageId !== message.messageId));
          methods.setValue('text', text);
          /** A post that never landed keeps its pictures in the composer too. */
          if (attached?.length) {
            setFiles?.(composerFiles ?? new Map());
          }
          /** The words are back: the one thing a person can act on is why they bounced. */
          setTurnRefusal(refusedTurn(error));
        });
      };
      /* The Assistant chat goes through the assistant's router, not a model turn. */
      if (isAssistantChat && plain && conversationId) {
        roomPost(data.text, (message) =>
          talkToAssistant({
            text: data.text,
            via: 'chat',
            messageId: message.messageId,
            parentMessageId: message.parentMessageId ?? undefined,
          }).then((result) => {
            const current = getMessages() ?? [];
            if (!current.some((m) => m.messageId === result.answer.messageId)) {
              setMessages([...current, result.answer]);
            }
            queryClient.invalidateQueries(['assistant', 'reminders']);
            return result;
          }),
        );
        return;
      }
      /**
       * A shared chat that answers only when mentioned: the model runs on `@bot` (or the bot's
       * name), a persona answers only when named, and every other message is a human post. The
       * chat's own model is shared, so its display name is the model label people see.
       */
      const mentionsMode = repliesModeOf(conversation, members) === 'mentions';
      /* Speaking to a persona is a post to the room: the persona answers, no model turn. */
      const personaHit =
        (plain || mentionsMode) && conversationId && personas?.length
          ? addressedPersona(data.text, personas, { conversationId })
          : null;
      const explicitPersona =
        personaHit != null && (personaHit.reason === 'mention' || personaHit.reason === 'name');
      /** Speaking only to people: saved once and published, no AI turn of any kind. */
      const postToRoom = (text: string, attached?: TMessage['files']) => {
        setInviteNotice([]);
        roomPost(
          text,
          (message) =>
            postConversationMessage(conversationId as string, {
              text,
              messageId: message.messageId,
              parentMessageId: message.parentMessageId ?? undefined,
              ...(attached?.length ? { files: attached } : {}),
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
          attached,
        );
      };
      /** A photo or a file sent to the room rides the post itself, as a turn carries it. */
      const attached =
        mentionsMode && transportable && routed && conversationId && (files?.size ?? 0) > 0
          ? partitionComposerFiles(data.text, files)
          : null;
      const attachedFiles = attached != null && !attached.hasIncompleteFiles ? attached.files : [];
      if (mentionsMode && routed && conversationId) {
        const botHit = addressedBot(data.text, {
          modelLabel: conversation?.modelLabel ?? conversation?.model,
        });
        if (!botHit) {
          if (attachedFiles.length > 0) {
            /** Nobody names the AI here: the files post to the room with the caption. A named
             *  persona keeps today's turn, which carries the file itself. */
            if (!explicitPersona) {
              postToRoom(attached?.text ?? data.text, attachedFiles);
              return;
            }
          } else if (plain) {
            if (explicitPersona) {
              roomPost(data.text, (message) =>
                postPersonaMessage(conversationId, {
                  text: data.text,
                  messageId: message.messageId,
                  parentMessageId: message.parentMessageId ?? undefined,
                }),
              );
              return;
            }
            postToRoom(data.text);
            return;
          }
        }
        /** `@bot` alone is a model turn; with a persona named too, the model turn saves the
         *  message and the floor answers the persona from it. */
      } else if (explicitPersona && conversationId) {
        roomPost(data.text, (message) =>
          postPersonaMessage(conversationId, {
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
      if (!mentionsMode && plain && routed && socialEnabled && conversationId) {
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
          postToRoom(data.text);
          return;
        }
      }
      /* Its home chat, or a question with one persona present: as before, the persona answers. */
      if (!mentionsMode && personaHit && conversationId) {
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
      index,
      methods,
      members,
      contacts,
      personas,
      addedConvo,
      setMessages,
      getMessages,
      conversationId,
      conversation,
      routed,
      socialEnabled,
      queryClient,
      getLatestMessage,
      setFiles,
      setTurnRefusal,
      isAssistantChat,
    ],
  );

  /** Each tap sends once. A refused send leaves no mark, so the words it hands back go out again. */
  const submitMessage = useCallback(
    (data?: Parameters<typeof sendMessage>[0]) => {
      /* Drains and recoveries carry their own request id and are deduplicated by it. */
      const keyed =
        data != null &&
        data.overrideClientRequestId == null &&
        data.overrideQueuedMessageOrigin == null;
      if (keyed) {
        const key = `${conversationId ?? ''}\u0000${data.text}\u0000${files?.size ?? 0}`;
        const now = Date.now();
        const last = lastSubmitRef.current;
        if (last != null && last.key === key && now - last.at < DUPLICATE_SUBMIT_MS) {
          return;
        }
        lastSubmitRef.current = { key, at: now };
      }
      const result = sendMessage(data);
      if (keyed && result === false) {
        lastSubmitRef.current = null;
      }
      return result;
    },
    [sendMessage, conversationId, files],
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
