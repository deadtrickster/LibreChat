import { useCallback } from 'react';
import type { MicError } from './useSpeechToTextExternal';
import useSpeechToTextExternal from './useSpeechToTextExternal';
import useSpeechToTextBrowser from './useSpeechToTextBrowser';
import { stopAllSpeech } from '~/hooks/Audio/activeSpeech';
import useGetAudioSettings from './useGetAudioSettings';

const useSpeechToText = (
  setText: (text: string, takeId?: number) => void,
  onTranscriptionComplete: (text: string, takeId?: number) => void,
  onTranscriptionSettled: (takeId?: number) => void,
  /** Host-owned Auto Send Text preference. */
  autoSendText: number,
  /** Names to spell for one take: the chat's personas and its bot. */
  getSttPrompt?: () => string | null | undefined,
): {
  isLoading?: boolean;
  isListening?: boolean;
  stopRecording: () => void | Promise<void>;
  /** `unattended` is a take the app starts by itself, with nobody known to be there. */
  startRecording: (takeId?: number, unattended?: boolean) => void | Promise<void>;
  /** Ends capture without producing a transcript. */
  abortRecording: () => void;
  /** Why the selected engine cannot start a take in this browser, when it cannot. */
  unavailable?: string | null;
  /** Why the last start could not open the microphone (external engine only). */
  micError: MicError | null;
} => {
  const { speechToTextEndpoint } = useGetAudioSettings();
  const externalSpeechToText = speechToTextEndpoint === 'external';

  const {
    isListening: speechIsListeningBrowser,
    isLoading: speechIsLoadingBrowser,
    unavailable,
    startRecording: startSpeechRecordingBrowser,
    stopRecording: stopSpeechRecordingBrowser,
    abortRecording: abortSpeechRecordingBrowser,
  } = useSpeechToTextBrowser(
    setText,
    onTranscriptionComplete,
    onTranscriptionSettled,
    autoSendText,
  );

  const {
    isListening: speechIsListeningExternal,
    isLoading: speechIsLoadingExternal,
    externalStartRecording: startSpeechRecordingExternal,
    externalStopRecording: stopSpeechRecordingExternal,
    externalAbortRecording: abortSpeechRecordingExternal,
    micError: micErrorExternal,
  } = useSpeechToTextExternal(
    setText,
    onTranscriptionComplete,
    onTranscriptionSettled,
    autoSendText,
    getSttPrompt,
  );

  const isListening = externalSpeechToText ? speechIsListeningExternal : speechIsListeningBrowser;
  const isLoading = externalSpeechToText ? speechIsLoadingExternal : speechIsLoadingBrowser;

  const startCapture = externalSpeechToText
    ? startSpeechRecordingExternal
    : startSpeechRecordingBrowser;
  /** A person starting to talk silences every voice, which the microphone would also hear. */
  const startRecording = useCallback(
    (takeId?: number) => {
      stopAllSpeech();
      return startCapture(takeId);
    },
    [startCapture],
  );
  const stopRecording = externalSpeechToText
    ? stopSpeechRecordingExternal
    : stopSpeechRecordingBrowser;

  const abortRecording = externalSpeechToText
    ? abortSpeechRecordingExternal
    : abortSpeechRecordingBrowser;

  return {
    isLoading,
    isListening,
    stopRecording,
    startRecording,
    abortRecording,
    unavailable: externalSpeechToText ? null : unavailable,
    micError: externalSpeechToText ? micErrorExternal : null,
  };
};

export default useSpeechToText;
