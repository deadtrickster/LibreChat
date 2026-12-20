import type { TPersonaVoices } from 'librechat-data-provider';
import { detectSpeechLanguage } from './speechLanguage';
import type { SpeechLanguage } from './speechLanguage';

/** The persona's voice for a language, else its one voice for all, else the app voice. */
export function pickPersonaVoice(
  voices: TPersonaVoices | null | undefined,
  language: SpeechLanguage,
  fallback: string,
): string {
  return voices?.[language] || voices?.all || fallback;
}

/** The voice for one spoken text: its dominant language picks among the persona's voices. */
export function personaVoiceForText(
  voices: TPersonaVoices | null | undefined,
  text: string,
  fallback: string,
): string {
  return pickPersonaVoice(voices, detectSpeechLanguage(text), fallback);
}

const messageVoices = new Map<string, TPersonaVoices | null>();

/** Marks a message as a persona's, so its read-aloud button uses the persona's voice. */
export function rememberPersonaMessage(messageId: string, voices: TPersonaVoices | null): void {
  messageVoices.set(messageId, voices);
}

/** The voice a message's manual read-aloud uses; `fallback` for anything but a persona's. */
export function voiceForMessage(messageId: string | undefined, text: string, fallback: string) {
  if (!messageId || !messageVoices.has(messageId)) {
    return fallback;
  }
  return personaVoiceForText(messageVoices.get(messageId), text, fallback);
}
