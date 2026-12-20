import { useEffect } from 'react';
import { useRecoilValue } from 'recoil';
import { useIsSubmitting } from '@librechat/chat/react';
import usePersonaAutoRead, {
  usePersonaAutoReadSetting,
  useConversationPersonaVoices,
} from '~/hooks/Audio/usePersonaAutoRead';
import { setPersonaPlaybackRate, unlockPersonaAudio } from '~/hooks/Audio/personaSpeaker';
import { stopAllSpeech } from '~/hooks/Audio/activeSpeech';
import store from '~/store';

const COMPOSER_ID = 'prompt-textarea';

/** Typing in the composer stops every voice; the first tap unlocks audio on mobile browsers. */
export function useSpeechInterrupts() {
  useEffect(() => {
    const onInput = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target?.id === COMPOSER_ID) {
        stopAllSpeech();
      }
    };
    const unlock = () => unlockPersonaAudio();
    document.addEventListener('input', onInput, true);
    document.addEventListener('pointerdown', unlock, { capture: true, once: true });
    document.addEventListener('keydown', unlock, { capture: true, once: true });
    return () => {
      document.removeEventListener('input', onInput, true);
      document.removeEventListener('pointerdown', unlock, true);
      document.removeEventListener('keydown', unlock, true);
    };
  }, []);
}

/** True where persona replies are read by the persona's voice, so the app voice stays quiet. */
export function usePersonaVoiceOwnsChat(conversationId: string | null | undefined) {
  const { enabled } = usePersonaAutoReadSetting(conversationId);
  const { home, present } = useConversationPersonaVoices(conversationId);
  return enabled && (home != null || present.length > 0);
}

type Props = {
  index: number;
  conversationId: string | null | undefined;
  /** The app's own automatic playback, shown where no persona speaks. */
  automaticPlayback?: React.ReactNode;
};

export default function PersonaVoice({ index, conversationId, automaticPlayback }: Props) {
  const isSubmitting = useIsSubmitting(index);
  const playbackRate = useRecoilValue(store.playbackRate);
  const personaSpeaks = usePersonaVoiceOwnsChat(conversationId);
  usePersonaAutoRead({ conversationId, isSubmitting });
  useSpeechInterrupts();
  useEffect(() => setPersonaPlaybackRate(playbackRate), [playbackRate]);
  return personaSpeaks ? null : <>{automaticPlayback}</>;
}
