import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useRecoilState, useRecoilValue } from 'recoil';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys, getSpeechText } from 'librechat-data-provider';
import {
  usePersonasQuery,
  usePersonasEnabledQuery,
  useConversationPersonasQuery,
} from 'librechat-data-provider/react-query';
import type { TMessage, TPersona } from 'librechat-data-provider';
import { rememberPersonaMessage } from '~/utils/personaVoice';
import { personaSpeaker, speakPersonaText } from './personaSpeaker';
import store from '~/store';

/** The user setting, overridden per conversation; and the setter for this conversation. */
export function usePersonaAutoReadSetting(conversationId: string | null | undefined) {
  const userDefault = useRecoilValue(store.personaAutoRead);
  const [byConversation, setByConversation] = useRecoilState(store.personaAutoReadByConversation);
  const override = conversationId ? byConversation[conversationId] : undefined;
  const setForConversation = useCallback(
    (value: boolean) => {
      if (!conversationId) {
        return;
      }
      setByConversation((prev) => ({ ...prev, [conversationId]: value }));
    },
    [conversationId, setByConversation],
  );
  return { enabled: override ?? userDefault, setForConversation };
}

/** The personas a conversation's messages may come from: present ones and the home chat's. */
export function useConversationPersonaVoices(conversationId: string | null | undefined) {
  const { data: flag } = usePersonasEnabledQuery();
  const on = flag?.enabled === true && !!conversationId;
  const { data: mine = [] } = usePersonasQuery({ enabled: on });
  const { data: present = [] } = useConversationPersonasQuery(on ? conversationId : null);
  return useMemo(() => {
    const byId = new Map<string, TPersona>();
    for (const persona of [...mine, ...present]) {
      byId.set(persona.personaId, { ...byId.get(persona.personaId), ...persona });
    }
    const home = mine.find((p) => p.homeConversationId === conversationId) ?? null;
    return { byId, home, present };
  }, [mine, present, conversationId]);
}

/** Which persona wrote a message: its `metadata.personaId`, or the home chat's persona. */
export function personaOf(message: TMessage, home: TPersona | null): string | null {
  if (message.isCreatedByUser) {
    return null;
  }
  const id = (message.metadata as { personaId?: string } | undefined)?.personaId;
  return id ?? home?.personaId ?? null;
}

/**
 * Speaks persona replies that arrive in the open conversation. Messages already there when the
 * conversation's history loaded stay silent; a reply still streaming speaks as it grows.
 */
export default function usePersonaAutoRead({
  conversationId,
  isSubmitting,
}: {
  conversationId: string | null | undefined;
  isSubmitting: boolean;
}) {
  const queryClient = useQueryClient();
  const textToSpeech = useRecoilValue(store.textToSpeech);
  const engineTTS = useRecoilValue(store.engineTTS);
  const voice = useRecoilValue(store.voice);
  const { enabled } = usePersonaAutoReadSetting(conversationId);
  const { byId, home } = useConversationPersonaVoices(conversationId);
  const active = enabled && textToSpeech && engineTTS === 'external';

  const live = useRef({ active, voice, byId, home, isSubmitting });
  live.current = { active, voice, byId, home, isSubmitting };
  const baseline = useRef<Set<string> | null>(null);
  const spoken = useRef(new Set<string>());

  const check = useCallback(() => {
    if (!conversationId) {
      return;
    }
    const messages = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, conversationId]);
    if (!messages) {
      return;
    }
    const { active, voice, byId, home, isSubmitting } = live.current;
    if (baseline.current == null) {
      baseline.current = new Set(messages.map((m) => m.messageId));
    }
    const history = baseline.current;
    const last = messages[messages.length - 1];
    for (const message of messages) {
      const personaId = personaOf(message, home);
      if (!personaId) {
        continue;
      }
      const voices = byId.get(personaId)?.voices ?? null;
      rememberPersonaMessage(message.messageId, voices);
      if (!active || history.has(message.messageId)) {
        continue;
      }
      // A streamed reply changes its id when it is saved; its parent does not.
      const key = `${message.parentMessageId ?? message.messageId}:${personaId}`;
      if (spoken.current.has(key)) {
        continue;
      }
      const streaming = message.unfinished === true || (isSubmitting && message === last);
      speakPersonaText({
        messageId: key,
        text: getSpeechText(message),
        done: !streaming,
        voices,
        fallbackVoice: voice ?? '',
      });
      if (!streaming) {
        spoken.current.add(key);
      }
    }
  }, [conversationId, queryClient]);

  useEffect(() => {
    baseline.current = null;
    check();
    const cache = queryClient.getQueryCache();
    const unsubscribe = cache.subscribe((event) => {
      const key = event?.query?.queryKey;
      if (Array.isArray(key) && key[0] === QueryKeys.messages && key[1] === conversationId) {
        check();
      }
    });
    return () => {
      unsubscribe();
      personaSpeaker.stop();
    };
  }, [check, conversationId, queryClient]);

  useEffect(() => {
    check();
  }, [check, isSubmitting, byId]);

  useEffect(() => {
    if (!active) {
      personaSpeaker.stop();
    }
  }, [active]);
}
