import { useCallback, useEffect, useRef, useState } from 'react';
import { speakText, statusOf, talkStream } from './api';
import type { Reminder, TalkEvent, Topic } from './api';
import useRecorder from './useRecorder';

export type Phase = 'idle' | 'listening' | 'stopped' | 'thinking' | 'answering' | 'error';
export type VoiceError = 'mic' | 'micDenied' | 'nothing' | 'network' | 'limit' | 'failed';
export type TurnAction = { type: string; reminder?: Reminder };

export type Turn = {
  transcript: string;
  answer: string;
  tier: number | null;
  actions: TurnAction[];
};

export type TopicEvent = Topic & {
  mode: 'new' | 'continue';
  singleShot?: boolean;
  next: Topic | null;
};

/* A press held this long is hold-to-talk: release sends. Shorter is a tap. */
export const HOLD_MS = 350;

const EMPTY: Turn = { transcript: '', answer: '', tier: null, actions: [] };

type Options = {
  readAloud: boolean;
  fields: () => Record<string, string | undefined>;
  onContext: (ctx: TopicEvent) => void;
  onDone: () => void;
};

export default function useVoice({ readAloud, fields, onContext, onDone }: Options) {
  const rec = useRecorder();
  const [phase, setPhaseState] = useState<Phase>('idle');
  const [error, setError] = useState<VoiceError | null>(null);
  const [turn, setTurn] = useState<Turn>(EMPTY);
  const [speaking, setSpeaking] = useState(false);
  const phaseRef = useRef<Phase>('idle');
  const abort = useRef<AbortController | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const pressAt = useRef(0);
  const startedByPress = useRef(false);
  const sendOnStart = useRef(false);
  const opts = useRef<Options>({ readAloud, fields, onContext, onDone });
  opts.current = { readAloud, fields, onContext, onDone };

  const setPhase = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);

  const stopAudio = useCallback(() => {
    if (audio.current) {
      audio.current.onended = null;
      audio.current.pause();
      audio.current = null;
    }
    setSpeaking(false);
  }, []);

  const play = useCallback(
    (src: string, after?: () => void) => {
      stopAudio();
      const a = new Audio(src);
      audio.current = a;
      setSpeaking(true);
      const end = () => {
        if (audio.current === a) {
          audio.current = null;
          setSpeaking(false);
          if (after) {
            after();
          }
        }
      };
      a.onended = end;
      a.onerror = end;
      a.play().catch(end);
    },
    [stopAudio],
  );

  useEffect(
    () => () => {
      if (abort.current) {
        abort.current.abort();
      }
      stopAudio();
    },
    [stopAudio],
  );

  /* The recorder pauses itself at a limit; the screen then says why and waits for a press. */
  useEffect(() => {
    if (rec.state === 'paused' && phaseRef.current === 'listening') {
      setPhase('stopped');
    }
  }, [rec.state, setPhase]);

  const fail = useCallback(
    (why: VoiceError) => {
      setError(why);
      setPhase('error');
    },
    [setPhase],
  );

  const send = useCallback(async () => {
    sendOnStart.current = false;
    setPhase('thinking');
    const blob = await rec.finish();
    if (!blob) {
      fail('nothing');
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    let spoken = false;
    let next: Turn = { transcript: '', answer: '', tier: null, actions: [] };
    setTurn(next);
    const update = (patch: Partial<Turn>) => {
      next = { ...next, ...patch };
      setTurn(next);
    };
    const onEvent = (event: TalkEvent) => {
      if (abort.current !== controller) {
        return;
      }
      switch (event.type) {
        case 'transcript':
          update({ transcript: event.data.text || '' });
          break;
        case 'route':
          update({ tier: typeof event.data.tier === 'number' ? event.data.tier : null });
          break;
        case 'context':
          opts.current.onContext(event.data);
          break;
        case 'delta':
          update({ answer: next.answer + (event.data.text || '') });
          setPhase('answering');
          break;
        case 'action':
          update({ actions: next.actions.concat([event.data]) });
          break;
        case 'audio':
          if (opts.current.readAloud && event.data && event.data.data) {
            spoken = true;
            setPhase('answering');
            play(`data:${event.data.mime || 'audio/mpeg'};base64,${event.data.data}`, () => {
              if (phaseRef.current === 'answering') {
                setPhase('idle');
              }
            });
          }
          break;
        case 'error':
          fail(/nothing/i.test(event.data.error || '') ? 'nothing' : 'failed');
          break;
        default:
          break;
      }
    };
    const readAloud = opts.current.readAloud;
    try {
      await talkStream(
        { via: 'talk', speak: readAloud ? 'true' : undefined, ...opts.current.fields() },
        blob,
        onEvent,
        controller.signal,
      );
    } catch (err) {
      if (abort.current !== controller || (err as { name?: string }).name === 'AbortError') {
        return;
      }
      const status = statusOf(err);
      abort.current = null;
      const why: Record<number, VoiceError> = { 0: 'network', 429: 'limit' };
      fail(why[status] || 'failed');
      return;
    }
    if (abort.current !== controller) {
      return;
    }
    abort.current = null;
    if (phaseRef.current === 'thinking' || (phaseRef.current === 'answering' && !spoken)) {
      setPhase('idle');
    }
    opts.current.onDone();
  }, [fail, play, rec, setPhase]);

  const listen = useCallback(async () => {
    setError(null);
    setPhase('listening');
    const why = await rec.start();
    if (why) {
      sendOnStart.current = false;
      fail(why === 'denied' ? 'micDenied' : 'mic');
      return;
    }
    if (phaseRef.current !== 'listening') {
      rec.cancel();
      return;
    }
    if (sendOnStart.current) {
      send();
    }
  }, [fail, rec, send, setPhase]);

  /** Stops whatever runs; true when there was something to stop. */
  const cancel = useCallback((): boolean => {
    const p = phaseRef.current;
    sendOnStart.current = false;
    if (p === 'listening' || p === 'stopped') {
      rec.cancel();
      setPhase('idle');
      return true;
    }
    if (p === 'thinking' || p === 'answering' || speaking) {
      if (abort.current) {
        abort.current.abort();
        abort.current = null;
      }
      stopAudio();
      setPhase('idle');
      return true;
    }
    if (p === 'error') {
      setError(null);
      setPhase('idle');
      return true;
    }
    return false;
  }, [rec, setPhase, speaking, stopAudio]);

  /** OK (or the mic key) went down. */
  const press = useCallback(() => {
    const p = phaseRef.current;
    pressAt.current = Date.now();
    startedByPress.current = false;
    if (p === 'listening' || p === 'stopped') {
      send();
      return;
    }
    if (p === 'thinking' || p === 'answering' || speaking) {
      if (abort.current) {
        abort.current.abort();
        abort.current = null;
      }
      stopAudio();
    }
    startedByPress.current = true;
    listen();
  }, [listen, send, speaking, stopAudio]);

  /** OK (or the mic key) came up: a hold sends, a tap keeps listening. */
  const release = useCallback(() => {
    if (!startedByPress.current) {
      return;
    }
    startedByPress.current = false;
    if (Date.now() - pressAt.current < HOLD_MS) {
      return;
    }
    if (phaseRef.current === 'listening') {
      if (rec.state === 'recording') {
        send();
      } else {
        sendOnStart.current = true;
      }
    }
  }, [rec.state, send]);

  const keepListening = useCallback(() => {
    if (phaseRef.current === 'stopped') {
      rec.resume();
      setPhase('listening');
    }
  }, [rec, setPhase]);

  const readAgain = useCallback(async () => {
    if (!turn.answer) {
      return;
    }
    try {
      const blob = await speakText(turn.answer);
      play(URL.createObjectURL(blob));
    } catch {
      fail('failed');
    }
  }, [fail, play, turn.answer]);

  /** A turn picked from Recent: shown as the last exchange, nothing runs. */
  const show = useCallback(
    (t: Turn) => {
      cancel();
      setTurn(t);
    },
    [cancel],
  );

  return {
    phase,
    error,
    turn,
    speaking,
    stopReason: rec.reason,
    seconds: rec.seconds,
    level: rec.level,
    press,
    release,
    cancel,
    keepListening,
    readAgain,
    show,
  };
}

export type Voice = ReturnType<typeof useVoice>;
