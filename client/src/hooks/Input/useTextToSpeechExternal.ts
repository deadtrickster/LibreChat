import { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import { useRecoilValue } from 'recoil';
import { useMutation } from '@tanstack/react-query';
import { useToastContext } from '@librechat/client';
import { dataService, MutationKeys, getClientLimit } from 'librechat-data-provider';
import {
  getTTSCacheKey,
  setCachedTTSAudio,
  getCachedTTSAudio,
  getTTSCacheGeneration,
} from '~/utils';
import { MediaSourceAppender } from '~/hooks/Audio/MediaSourceAppender';
import { splitSpeechSegments } from '~/hooks/Audio/speechSegments';
import { claimActiveSpeech, releaseActiveSpeech } from '~/hooks/Audio/activeSpeech';
import { useLocalize, useAuthContext } from '~/hooks';
import { useVoicesQuery } from '~/data-provider';
import store from '~/store';

type TUseTTSExternal = {
  setIsSpeaking: React.Dispatch<React.SetStateAction<boolean>>;
  audioRef: React.MutableRefObject<HTMLAudioElement | null>;
  messageId?: string;
  isLast: boolean;
  index?: number;
};

/** jsdom's Blob has no `arrayBuffer()`, and older browsers either. */
function readBlob(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

function useTextToSpeechExternal({
  setIsSpeaking,
  audioRef,
  messageId,
  isLast,
  index = 0,
}: TUseTTSExternal) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const { showToast } = useToastContext();
  const voice = useRecoilValue(store.voice);
  const cacheTTS = useRecoilValue(store.cacheTTS);
  const playbackRate = useRecoilValue(store.playbackRate);
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const [isLoading, setIsLoading] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const controllerRef = useRef<AbortController>();
  const sourceRef = useRef<MediaSourceAppender>();
  const promiseAudioRef = useRef<HTMLAudioElement | null>(null);
  const pausedRef = useRef(false);
  const tokenRef = useRef<symbol>(Symbol('tts-external'));
  const stopRef = useRef<() => void>(() => undefined);
  const globalIsFetching = useRecoilValue(store.globalAudioFetchingFamily(index));
  const globalIsPlaying = useRecoilValue(store.globalAudioPlayingFamily(index));

  const releaseAudio = useCallback(() => {
    sourceRef.current?.dispose();
    sourceRef.current = undefined;
    const audio = promiseAudioRef.current;
    if (audio) {
      promiseAudioRef.current = null;
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      URL.revokeObjectURL(audio.src);
      audio.removeAttribute('src');
      audio.load();
    }
  }, []);

  const cancelSpeech = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = undefined;
    releaseAudio();
    const messageAudio = document.getElementById(`audio-${messageId}`) as HTMLAudioElement | null;
    messageAudio?.pause();
    pausedRef.current = false;
    setIsPaused(false);
    setIsLoading(false);
    setIsSpeaking(false);
    releaseActiveSpeech(tokenRef.current);
  }, [messageId, releaseAudio, setIsSpeaking]);

  useEffect(() => {
    stopRef.current = cancelSpeech;
  }, [cancelSpeech]);

  useEffect(
    () => () => {
      controllerRef.current?.abort();
      controllerRef.current = undefined;
      releaseAudio();
      releaseActiveSpeech(tokenRef.current);
    },
    [releaseAudio],
  );

  useEffect(() => {
    if (promiseAudioRef.current && playbackRate != null && playbackRate > 0) {
      promiseAudioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  const pauseSpeech = useCallback(() => {
    if (!controllerRef.current) {
      return;
    }
    pausedRef.current = true;
    setIsPaused(true);
    promiseAudioRef.current?.pause();
  }, []);

  const resumeSpeech = useCallback(() => {
    if (!controllerRef.current) {
      return;
    }
    pausedRef.current = false;
    setIsPaused(false);
    const audio = promiseAudioRef.current;
    if (audio) {
      void audio.play().catch(() => undefined);
    }
  }, []);

  const { mutate } = useMutation({
    mutationKey: [MutationKeys.textToSpeech],
    mutationFn: async ({
      text,
      download,
      controller,
    }: {
      text: string;
      download: boolean;
      controller: AbortController;
    }) => {
      const { signal } = controller;
      const isCurrent = () => controllerRef.current === controller && !signal.aborted;
      const generation = getTTSCacheGeneration();
      const failPlayback = () => {
        if (!isCurrent()) {
          return;
        }
        cancelSpeech();
        showToast({ message: localize('com_nav_audio_play_error', { 0: '' }), status: 'error' });
      };
      const play = (url: string) => {
        const audio = new Audio(url);
        promiseAudioRef.current = audio;
        const rate = playbackRateRef.current;
        if (rate != null && rate > 0) {
          audio.playbackRate = rate;
        }
        audio.onended = () => {
          if (!isCurrent()) {
            return;
          }
          pausedRef.current = false;
          setIsPaused(false);
          releaseAudio();
          releaseActiveSpeech(tokenRef.current);
          setIsSpeaking(false);
        };
        audio.onerror = failPlayback;
        if (pausedRef.current) {
          return;
        }
        void audio
          .play()
          .then(() => {
            if (isCurrent()) {
              setIsLoading(false);
            }
          })
          .catch(failPlayback);
      };
      const deliverBlob = (blob: Blob) => {
        const url = URL.createObjectURL(blob);
        if (!download) {
          play(url);
          return;
        }
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'audio.mp3';
        anchor.click();
        URL.revokeObjectURL(url);
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (text.length >= 4096) {
          showToast({ message: localize('com_nav_long_audio_warning'), status: 'warning' });
        }
        const segments = splitSpeechSegments(text);
        /** The first segment's cache is read before any audio exists: a cancelled lookup
         *  must not leave a playing element behind. */
        let firstCacheKey: string | null = null;
        let firstCached: Blob | undefined;
        if (cacheTTS && segments.length > 0) {
          firstCacheKey = await getTTSCacheKey(segments[0], voice ?? '', user?.id);
          if (!isCurrent()) {
            return;
          }
          firstCached = firstCacheKey ? getCachedTTSAudio(firstCacheKey) : undefined;
          if (!isCurrent()) {
            return;
          }
        }
        const streaming =
          !download &&
          typeof MediaSource !== 'undefined' &&
          MediaSource.isTypeSupported('audio/mpeg');
        const chunks: Blob[] = [];
        let source: MediaSourceAppender | undefined;
        let receivedAudio = false;
        /** Created on the first audio that will actually play, so a failed request never
         *  attaches a media element. */
        const ensureSource = () => {
          if (!streaming || source) {
            return source;
          }
          source = new MediaSourceAppender('audio/mpeg');
          sourceRef.current = source;
          play(source.mediaSourceUrl);
          return source;
        };
        /** Segments are requested in order and appended in order, so the queue plays as written. */
        for (let i = 0; i < segments.length; i++) {
          if (!isCurrent()) {
            return;
          }
          const segment = segments[i];
          let cacheKey: string | null = null;
          let cached: Blob | undefined;
          if (i === 0) {
            cacheKey = firstCacheKey;
            cached = firstCached;
          } else if (cacheTTS) {
            cacheKey = await getTTSCacheKey(segment, voice ?? '', user?.id);
            if (!isCurrent()) {
              return;
            }
            if (cacheKey) {
              cached = getCachedTTSAudio(cacheKey);
            }
          }
          if (cached) {
            receivedAudio = true;
            const target = ensureSource();
            if (target) {
              const data = await readBlob(cached);
              if (!isCurrent()) {
                return;
              }
              target.addData(data);
            } else {
              chunks.push(cached);
            }
            continue;
          }
          const formData = new FormData();
          formData.append('input', segment);
          formData.append('voice', voice ?? '');
          timer = setTimeout(() => controller.abort(), getClientLimit('ttsMs'));
          let response: Response;
          try {
            response = await dataService.streamTextToSpeech(formData, signal);
          } finally {
            clearTimeout(timer);
            timer = undefined;
          }
          if (!isCurrent()) {
            return;
          }
          if (!response.ok || !response.body) {
            throw new Error('Audio request failed');
          }
          const target = ensureSource();
          const segmentChunks: ArrayBuffer[] = [];
          const reader = response.body.getReader();
          try {
            while (isCurrent()) {
              const { value, done } = await reader.read();
              if (!isCurrent() || done) {
                break;
              }
              if (!value.byteLength) {
                continue;
              }
              receivedAudio = true;
              const chunk = new Uint8Array(value).buffer as ArrayBuffer;
              target?.addData(chunk);
              if (cacheKey || !target) {
                segmentChunks.push(chunk);
              }
            }
          } finally {
            reader.releaseLock();
          }
          if (!isCurrent()) {
            return;
          }
          if (segmentChunks.length) {
            const blob = new Blob(segmentChunks as BlobPart[], { type: 'audio/mpeg' });
            if (cacheKey) {
              setCachedTTSAudio(cacheKey, blob, generation);
            }
            if (!target) {
              chunks.push(blob);
            }
          }
        }
        if (!isCurrent()) {
          return;
        }
        if (!receivedAudio) {
          releaseAudio();
          setIsSpeaking(false);
          return;
        }
        source?.close();
        if (chunks.length) {
          const blob = new Blob(chunks, { type: 'audio/mpeg' });
          if (!source) {
            deliverBlob(blob);
          }
        } else if (!source) {
          setIsSpeaking(false);
        }
      } catch {
        if (controllerRef.current === controller) {
          controller.abort();
          releaseAudio();
          pausedRef.current = false;
          setIsPaused(false);
          setIsSpeaking(false);
          showToast({
            message: localize('com_nav_audio_process_error', { 0: '' }),
            status: 'error',
          });
        }
      } finally {
        clearTimeout(timer);
        if (controllerRef.current === controller) {
          setIsLoading(false);
          if (download || signal.aborted) {
            releaseAudio();
            pausedRef.current = false;
            setIsPaused(false);
            setIsSpeaking(false);
          }
        }
      }
    },
  });

  const generateSpeechExternal = (text: string, download: boolean) => {
    cancelSpeech();
    const controller = new AbortController();
    controllerRef.current = controller;
    pausedRef.current = false;
    claimActiveSpeech(tokenRef.current, () => stopRef.current());
    setIsPaused(false);
    setIsLoading(true);
    setIsSpeaking(!download);
    mutate({ text, download, controller });
  };

  const isFetching = useMemo(
    () => isLast && globalIsFetching && !globalIsPlaying,
    [globalIsFetching, globalIsPlaying, isLast],
  );
  const { data: voicesData = [] } = useVoicesQuery();
  return {
    generateSpeechExternal,
    cancelSpeech,
    pauseSpeech,
    resumeSpeech,
    isPaused,
    isLoading: isFetching || isLoading,
    audioRef,
    voices: voicesData,
  };
}

export default useTextToSpeechExternal;
