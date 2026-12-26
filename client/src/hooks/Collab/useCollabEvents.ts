import { useEffect, useRef, useState } from 'react';
import { SSE } from 'sse.js';
import { useQueryClient } from '@tanstack/react-query';
import {
  QueryKeys,
  PersonaQueryKeys,
  apiBaseUrl,
  imageVersionsKey,
  request,
} from 'librechat-data-provider';
import type { TCollabSettings, TConversation, TMessage, TPersona } from 'librechat-data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { settingsFields } from './settings';

export type CollabActor = { kind: 'user' | 'persona'; id: string; name?: string };

export type CollabEvent = {
  type: string;
  personaId?: string;
  name?: string;
  conversationId: string;
  at?: number;
  userId?: string;
  actor?: CollabActor;
  holder?: CollabActor;
  message?: TMessage;
  messageId?: string;
  index?: number;
  delta?: string;
  status?: string;
  settings?: TCollabSettings;
  changed?: string[];
  by?: CollabActor;
  systemLine?: string;
  persona?: TPersona;
};

const EVENT_TYPES = [
  'ready',
  'selection',
  'image_version',
  'generation',
  'generation_done',
  'human_turn',
  'typing',
  'message',
  'conversation_settings',
  'persona',
  'persona_typing',
  'persona_idle',
  'persona_message',
  'persona_delta',
  'persona_stream_end',
  'members',
  'floor',
  'floor_released',
  'member_removed',
  'revoked',
  'deleted',
];

const TYPING_TTL_MS = 5_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/** Merges a message another participant produced (a persona reply, say) into the cache. */
export function upsertMessage(messages: TMessage[] | undefined, message: TMessage): TMessage[] {
  const list = messages ?? [];
  const index = list.findIndex((m) => m.messageId === message.messageId);
  if (index < 0) {
    return [...list, message];
  }
  const next = list.slice();
  next[index] = { ...list[index], ...message };
  return next;
}

/** The Assistant chat's message for a reminder or timer that just rang. */
export function isReminderRing(message: TMessage): boolean {
  const meta = message.metadata as { assistant?: { reminder?: unknown } } | undefined;
  return meta?.assistant?.reminder != null;
}

export type PersonaStreams = Map<string, string>;

/**
 * Applies a persona's streamed tokens to the cached messages: the reply grows under the
 * persona's name and avatar, `unfinished` until the saved message replaces it. A missed delta
 * stops the growth; a stream dropped before its first word is removed.
 */
export function applyPersonaStream(
  streams: PersonaStreams,
  messages: TMessage[] | undefined,
  event: CollabEvent,
): TMessage[] {
  const list = messages ?? [];
  const id = event.messageId;
  if (!id) {
    return list;
  }
  if (event.type === 'persona_stream_end') {
    streams.delete(id);
    return event.status === 'dropped' ? list.filter((m) => m.messageId !== id) : list;
  }
  const text = streams.get(id) ?? '';
  if (typeof event.delta !== 'string' || event.index !== text.length || !event.message) {
    return list;
  }
  const next = text + event.delta;
  streams.set(id, next);
  return upsertMessage(list, { ...event.message, messageId: id, text: next, unfinished: true });
}

/**
 * Follows a shared conversation's live events. Another participant's turn re-arms the
 * active-job check, so the existing resume path attaches to their stream; finished turns
 * and persona messages land in the message cache. Returns who is typing right now.
 */
export default function useCollabEvents(
  conversationId: string | undefined,
  enabled: boolean,
  handlers: { onSettings?: (fields: Partial<TConversation>) => void } = {},
): CollabActor[] {
  const queryClient = useQueryClient();
  const { token, user } = useAuthContext();
  const userId = user?.id;
  const [typing, setTyping] = useState<Record<string, CollabActor & { until: number }>>({});
  const tokenRef = useRef(token);
  tokenRef.current = token;
  /** The page's conversation state lives in its own store; a settings event reaches it here. */
  const onSettingsRef = useRef(handlers.onSettings);
  onSettingsRef.current = handlers.onSettings;

  useEffect(() => {
    if (!enabled || !conversationId || !tokenRef.current) {
      return;
    }
    let source: SSE | null = null;
    let stopped = false;
    let retryMs = RETRY_MIN_MS;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const messagesKey = [QueryKeys.messages, conversationId];
    const streams: PersonaStreams = new Map();

    const fromOther = (event: CollabEvent) => {
      const id = event.userId ?? event.actor?.id;
      return id == null || id !== userId;
    };

    const handle = (event: CollabEvent) => {
      switch (event.type) {
        case 'ready':
          retryMs = RETRY_MIN_MS;
          return;
        case 'selection':
          /* Another tab of this person changed their selection; the stream sends only theirs. */
          queryClient.invalidateQueries([QueryKeys.selection, conversationId]);
          return;
        case 'image_version':
          /* An edit made a new version of a picture: the picture shows it. */
          queryClient.invalidateQueries(imageVersionsKey(conversationId));
          return;
        case 'generation':
        case 'human_turn':
          if (fromOther(event)) {
            queryClient.invalidateQueries([QueryKeys.activeJobs]);
          }
          return;
        case 'generation_done':
          if (fromOther(event)) {
            queryClient.invalidateQueries(messagesKey);
            queryClient.invalidateQueries([QueryKeys.activeJobs]);
          }
          return;
        case 'persona_typing':
          if (event.personaId) {
            const persona = { kind: 'persona' as const, id: event.personaId, name: event.name };
            setTyping((prev) => ({
              ...prev,
              [persona.id]: { ...persona, until: Date.now() + TYPING_TTL_MS * 24 },
            }));
          }
          return;
        case 'persona_idle':
          if (event.personaId) {
            const id = event.personaId;
            setTyping(({ [id]: _idle, ...rest }) => rest);
          }
          return;
        case 'persona_delta':
        case 'persona_stream_end':
          queryClient.setQueryData<TMessage[]>(messagesKey, (messages) =>
            applyPersonaStream(streams, messages, event),
          );
          if (event.personaId) {
            const id = event.personaId;
            setTyping((prev) => {
              if (!(id in prev)) {
                return prev;
              }
              const { [id]: _speaking, ...rest } = prev;
              return rest;
            });
          }
          return;
        case 'conversation_settings': {
          if (!event.settings) {
            return;
          }
          const fields = settingsFields(event.settings);
          queryClient.setQueryData<TConversation>(
            [QueryKeys.conversation, conversationId],
            (prev) => (prev ? ({ ...prev, ...fields } as TConversation) : prev),
          );
          if (event.by?.id !== userId) {
            queryClient.invalidateQueries([QueryKeys.conversation, conversationId], {
              refetchType: 'none',
            });
          }
          onSettingsRef.current?.(fields);
          if (event.message) {
            if (queryClient.getQueryData<TMessage[]>(messagesKey) == null) {
              queryClient.invalidateQueries(messagesKey);
            } else {
              queryClient.setQueryData<TMessage[]>(messagesKey, (messages) =>
                upsertMessage(messages, event.message as TMessage),
              );
            }
          }
          return;
        }
        case 'persona': {
          const persona = event.persona;
          if (!persona) {
            return;
          }
          /** A persona's messages keep their author id and show its current name. */
          queryClient.setQueryData<TMessage[]>(messagesKey, (messages) =>
            messages == null
              ? messages
              : messages.map((m) =>
                  (m.metadata as { personaId?: string } | undefined)?.personaId ===
                  persona.personaId
                    ? { ...m, sender: persona.name }
                    : m,
                ),
          );
          queryClient.invalidateQueries([PersonaQueryKeys.conversationPersonas, conversationId]);
          queryClient.invalidateQueries([PersonaQueryKeys.personas]);
          return;
        }
        case 'persona_message':
        case 'message':
          if (event.message) {
            /** A history this pane has not loaded is refetched whole: seeding the cache
             * with one row would show a conversation of one message. */
            if (queryClient.getQueryData<TMessage[]>(messagesKey) == null) {
              queryClient.invalidateQueries(messagesKey);
            } else {
              queryClient.setQueryData<TMessage[]>(messagesKey, (messages) =>
                upsertMessage(messages, event.message as TMessage),
              );
            }
            /* A reminder ringing in the Assistant chat: its chips refresh now, not on the poll. */
            if (isReminderRing(event.message)) {
              queryClient.invalidateQueries(['assistant', 'reminders']);
            }
          }
          return;
        case 'typing': {
          const actor = event.actor;
          if (actor && actor.id !== userId) {
            setTyping((prev) => ({
              ...prev,
              [actor.id]: { ...actor, until: Date.now() + TYPING_TTL_MS },
            }));
          }
          return;
        }
        case 'floor':
          if (event.holder && event.holder.kind === 'persona') {
            const holder = event.holder;
            setTyping((prev) => ({
              ...prev,
              [holder.id]: { ...holder, until: Date.now() + TYPING_TTL_MS * 6 },
            }));
          }
          return;
        case 'floor_released':
          if (event.holder) {
            const id = event.holder.id;
            setTyping(({ [id]: _released, ...rest }) => rest);
          }
          return;
        case 'revoked':
        case 'deleted':
          stopped = true;
          source?.close();
          queryClient.invalidateQueries([QueryKeys.allConversations]);
          queryClient.invalidateQueries([QueryKeys.conversation, conversationId]);
          return;
        case 'members':
        case 'member_removed':
          queryClient.invalidateQueries([QueryKeys.socialConversationMembers, conversationId]);
          queryClient.invalidateQueries([QueryKeys.socialSharedConversations]);
          return;
        default:
          return;
      }
    };

    const connect = () => {
      if (stopped) {
        return;
      }
      source = new SSE(`${apiBaseUrl()}/api/convos/${encodeURIComponent(conversationId)}/events`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${tokenRef.current}` },
      });
      for (const type of EVENT_TYPES) {
        source.addEventListener(type, (e: MessageEvent) => {
          try {
            handle(JSON.parse(e.data) as CollabEvent);
          } catch {
            /* a frame that is not JSON carries nothing to act on */
          }
        });
      }
      source.addEventListener('error', async (e: MessageEvent & { responseCode?: number }) => {
        source?.close();
        if (stopped || e.responseCode === 404) {
          return;
        }
        if (e.responseCode === 401) {
          try {
            const refreshed = await request.refreshToken();
            if (refreshed?.token) {
              tokenRef.current = refreshed.token;
            }
          } catch {
            /* the retry below fails the same way and backs off */
          }
        }
        retryTimer = setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
      });
      source.stream();
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      source?.close();
      setTyping({});
    };
  }, [conversationId, enabled, queryClient, userId]);

  const hasTyping = Object.keys(typing).length > 0;
  useEffect(() => {
    if (!hasTyping) {
      return;
    }
    const timer = setInterval(() => {
      const now = Date.now();
      setTyping((prev) => {
        const live = Object.entries(prev).filter(([, actor]) => actor.until > now);
        return live.length === Object.keys(prev).length ? prev : Object.fromEntries(live);
      });
    }, 1_000);
    return () => clearInterval(timer);
  }, [hasTyping]);

  return Object.values(typing).map(({ until: _until, ...actor }) => actor);
}
