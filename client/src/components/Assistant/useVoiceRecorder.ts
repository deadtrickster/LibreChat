import { useCallback, useEffect, useRef, useState } from 'react';

/* Limits only pause the recorder; sending is always the person's tap or release. */
export const MAX_SECONDS = 120;
export const SILENCE_SECONDS = 20;
const SILENCE_RMS = 0.01;
const TICK_MS = 250;

export type RecorderState = 'idle' | 'recording' | 'paused';
export type PauseReason = 'silence' | 'max' | null;

function pickMime(): string | undefined {
  const MR = typeof MediaRecorder !== 'undefined' ? MediaRecorder : null;
  if (!MR?.isTypeSupported) {
    return undefined;
  }
  return ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) =>
    MR.isTypeSupported(t),
  );
}

/**
 * The microphone for the voice sheet. start/finish/cancel are explicit; there is no voice
 * activity detection that ends a turn. Silence and length limits pause and say why.
 */
export default function useVoiceRecorder() {
  const [state, setState] = useState<RecorderState>('idle');
  const [reason, setReason] = useState<PauseReason>(null);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<Blob[]>([]);
  const audioCtx = useRef<AudioContext | null>(null);
  const analyser = useRef<AnalyserNode | null>(null);
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordedMs = useRef(0);
  const quietMs = useRef(0);

  const stopTicker = () => {
    if (ticker.current) {
      clearInterval(ticker.current);
      ticker.current = null;
    }
  };

  const release = useCallback(() => {
    stopTicker();
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    audioCtx.current?.close().catch(() => undefined);
    audioCtx.current = null;
    analyser.current = null;
    recorder.current = null;
  }, []);

  useEffect(() => release, [release]);

  const level = (): number | null => {
    const node = analyser.current;
    if (!node) {
      return null;
    }
    const buf = new Float32Array(node.fftSize);
    node.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      sum += buf[i] * buf[i];
    }
    return Math.sqrt(sum / buf.length);
  };

  const pause = useCallback((why: PauseReason) => {
    const rec = recorder.current;
    if (rec?.state === 'recording') {
      rec.pause();
    }
    stopTicker();
    setReason(why);
    setState('paused');
  }, []);

  const startTicker = useCallback(() => {
    stopTicker();
    ticker.current = setInterval(() => {
      recordedMs.current += TICK_MS;
      const rms = level();
      quietMs.current = rms != null && rms < SILENCE_RMS ? quietMs.current + TICK_MS : 0;
      setSeconds(Math.floor(recordedMs.current / 1000));
      if (recordedMs.current >= MAX_SECONDS * 1000) {
        pause('max');
      } else if (quietMs.current >= SILENCE_SECONDS * 1000) {
        pause('silence');
      }
    }, TICK_MS);
  }, [pause]);

  const start = useCallback(async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('unavailable');
      return false;
    }
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.current = media;
      const mimeType = pickMime();
      const rec = new MediaRecorder(media, mimeType ? { mimeType } : undefined);
      chunks.current = [];
      rec.ondataavailable = (e) => {
        if (e.data?.size) {
          chunks.current.push(e.data);
        }
      };
      recorder.current = rec;
      try {
        const Ctx =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          const ctx = new Ctx();
          const node = ctx.createAnalyser();
          node.fftSize = 1024;
          ctx.createMediaStreamSource(media).connect(node);
          audioCtx.current = ctx;
          analyser.current = node;
        }
      } catch {
        /* No level meter: the silence limit is off, the length limit still applies. */
      }
      recordedMs.current = 0;
      quietMs.current = 0;
      setSeconds(0);
      setReason(null);
      rec.start(1000);
      setState('recording');
      startTicker();
      return true;
    } catch {
      release();
      setError('denied');
      setState('idle');
      return false;
    }
  }, [release, startTicker]);

  /** After a limit: keep recording into the same turn. */
  const resume = useCallback(() => {
    const rec = recorder.current;
    if (!rec || rec.state !== 'paused') {
      return;
    }
    if (recordedMs.current >= MAX_SECONDS * 1000) {
      return;
    }
    quietMs.current = 0;
    rec.resume();
    setReason(null);
    setState('recording');
    startTicker();
  }, [startTicker]);

  /** Stops and hands back the whole turn's audio. */
  const finish = useCallback(
    () =>
      new Promise<Blob | null>((resolve) => {
        const rec = recorder.current;
        if (!rec || rec.state === 'inactive') {
          release();
          setState('idle');
          resolve(null);
          return;
        }
        rec.onstop = () => {
          const type = rec.mimeType || chunks.current[0]?.type || 'audio/webm';
          const blob = chunks.current.length ? new Blob(chunks.current, { type }) : null;
          chunks.current = [];
          release();
          resolve(blob);
        };
        rec.stop();
        setState('idle');
        setReason(null);
      }),
    [release],
  );

  /** Throws the turn away. */
  const cancel = useCallback(() => {
    const rec = recorder.current;
    if (rec && rec.state !== 'inactive') {
      rec.onstop = null;
      rec.stop();
    }
    chunks.current = [];
    release();
    setState('idle');
    setReason(null);
  }, [release]);

  return { state, reason, seconds, error, start, resume, finish, cancel };
}
