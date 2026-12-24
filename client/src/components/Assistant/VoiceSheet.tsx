import { useCallback, useEffect, useRef, useState } from 'react';
import { useRecoilValue } from 'recoil';
import { useSearchParams } from 'react-router-dom';
import { request } from 'librechat-data-provider';
import { Bell, Lock, MessageSquare, Mic, Send, Square, X } from 'lucide-react';
import { disabledFillClasses, disabledInkClasses } from '@librechat/client';
import type { TalkEvent, Topic, TopicContext } from '~/data-provider/Assistant';
import {
  talkStream,
  useAssistantContextQuery,
  useAssistantMeQuery,
  useAssistantSettingsMutation,
  useRemindersQuery,
} from '~/data-provider/Assistant';
import useAuthRedirect from '~/routes/useAuthRedirect';
import { useAuthContext } from '~/hooks/AuthContext';
import useVoiceRecorder, { MAX_SECONDS, SILENCE_SECONDS } from './useVoiceRecorder';
import { chipsOf, dueAt } from './reminderFormat';
import { contextWords } from './contextWords';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import store from '~/store';

/* A press longer than this is hold-to-talk: the release sends. Shorter is a tap. */
const HOLD_MS = 350;
const NEW_AFTER_CHOICES = [1, 5, 10, 15, 30, 60, 120, 240];
const TIMER_CHIPS = [5, 10, 15, 30];
const MIC_FILL = {
  idle: 'bg-surface-submit hover:bg-surface-submit-hover',
  recording: 'animate-pulse bg-status-error-strong',
  paused: 'bg-status-warning',
} as const;
const roundButton = cn(
  'border-border-medium inline-flex h-12 w-12 items-center justify-center rounded-full border disabled:opacity-40',
  disabledInkClasses,
);

type Turn = {
  key: number;
  said: string | null;
  answer: string | null;
  context: TopicContext | null;
  actions: string[];
  unlock: boolean;
  failed: boolean;
};

type Choice = { mode: 'new' | 'continue'; by: 'default' | 'tap' };

type Native = { postMessage: (message: string) => void };
const nativeBridge = (): Native | null =>
  (window as unknown as { letichatNative?: Native }).letichatNative ?? null;
const toNative = (op: string, args: Record<string, unknown> = {}) =>
  nativeBridge()?.postMessage(JSON.stringify({ op, args }));

function uiLang(lang: string | undefined): 'en' | 'ru' | 'de' | undefined {
  const base = String(lang ?? '').slice(0, 2);
  return base === 'ru' || base === 'de' || base === 'en' ? base : undefined;
}

/** The context line: where the next utterance goes, and the one tap that switches it. */
function ContextBar({
  choice,
  current,
  onToggle,
  newAfterMin,
  onNewAfter,
}: {
  choice: Choice;
  current: Topic | null;
  onToggle: () => void;
  newAfterMin: number;
  onNewAfter: (n: number) => void;
}) {
  const localize = useLocalize();
  const continuing = choice.mode === 'continue' && current != null;
  const named = continuing && current?.label;
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
      data-testid="voice-context"
    >
      <span
        className="border-border-medium bg-surface-secondary inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm"
        data-testid="voice-context-label"
        data-mode={continuing ? 'continue' : 'new'}
      >
        <MessageSquare className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">
          {named
            ? localize('com_assistant_ctx_continuing', { 0: current.label ?? '' })
            : localize('com_assistant_ctx_new')}
        </span>
      </span>
      {current != null && (
        <button
          type="button"
          onClick={onToggle}
          className="text-text-secondary hover:text-text-primary min-h-10 shrink-0 rounded-lg px-2 text-sm underline"
          data-testid="voice-context-toggle"
        >
          {continuing
            ? localize('com_assistant_ctx_switch_new')
            : localize('com_assistant_ctx_switch_continue')}
        </button>
      )}
      <label className="text-text-secondary ms-auto flex shrink-0 items-center gap-1.5 text-xs">
        {localize('com_assistant_ctx_new_after')}
        <select
          value={newAfterMin}
          onChange={(e) => onNewAfter(Number(e.target.value))}
          className="border-border-light bg-surface-primary min-h-8 rounded-md border ps-2 pe-7 text-xs"
          data-testid="voice-new-after"
        >
          {Array.from(new Set([...NEW_AFTER_CHOICES, newAfterMin]))
            .sort((a, b) => a - b)
            .map((n) => (
              <option key={n} value={n}>
                {localize('com_assistant_ctx_minutes', { 0: String(n) })}
              </option>
            ))}
        </select>
      </label>
    </div>
  );
}

/**
 * The quick voice sheet at /voice: one mic, the live transcript, the answer and a stop control.
 * Turn end is a tap or a release, never a pause. The context line says where each turn goes.
 */
export default function VoiceSheet() {
  const localize = useLocalize();
  const { isAuthenticated } = useAuthRedirect();
  const { token } = useAuthContext();
  const lang = uiLang(useRecoilValue(store.lang));
  const [params] = useSearchParams();
  const wantTimer = params.get('intent') === 'timer';
  const autostart = params.get('autostart') === '1';
  const [locked, setLocked] = useState(params.get('locked') === '1');

  const { data: me } = useAssistantMeQuery(isAuthenticated);
  const contextQuery = useAssistantContextQuery(isAuthenticated);
  const settings = useAssistantSettingsMutation();
  const reminders = useRemindersQuery(undefined, isAuthenticated && !locked);
  const recorder = useVoiceRecorder();

  const [choice, setChoice] = useState<Choice | null>(null);
  const [current, setCurrent] = useState<Topic | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState<'sending' | null>(null);
  const [typed, setTyped] = useState('');
  const abort = useRef<AbortController | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const pressedAt = useRef<number | null>(null);
  const startedByPress = useRef(false);
  const started = useRef(false);
  const seq = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const ctxInfo = contextQuery.data;
  const newAfterMin = ctxInfo?.newAfterMin ?? me?.profile.newAfterMin ?? 10;

  /* A fresh read of the server's default replaces the shown choice unless the person tapped. */
  useEffect(() => {
    if (!ctxInfo) {
      return;
    }
    setCurrent(ctxInfo.current);
    setChoice((prev) => (prev?.by === 'tap' ? prev : { mode: ctxInfo.defaultMode, by: 'default' }));
  }, [ctxInfo]);

  const next = chipsOf(reminders.data?.reminders ?? []).next;
  const nextAt = next ? dueAt(next) : null;
  useEffect(() => {
    if (reminders.data) {
      toNative('voice.next', { text: next?.text ?? null, at: nextAt });
    }
  }, [reminders.data, next?.text, nextAt]);

  useEffect(() => {
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns]);

  const stopSpeech = () => {
    audio.current?.pause();
    audio.current = null;
  };

  const send = useCallback(
    async ({ text, blob }: { text?: string; blob?: Blob | null }) => {
      if (!text && !blob) {
        return;
      }
      stopSpeech();
      const key = ++seq.current;
      const shown = choice ?? { mode: 'new', by: 'default' };
      setTurns((t) => [
        ...t,
        {
          key,
          said: text ?? null,
          answer: null,
          context: null,
          actions: [],
          unlock: false,
          failed: false,
        },
      ]);
      const patch = (p: Partial<Turn> | ((t: Turn) => Partial<Turn>)) =>
        setTurns((all) =>
          all.map((t) => (t.key === key ? { ...t, ...(typeof p === 'function' ? p(t) : p) } : t)),
        );
      const controller = new AbortController();
      abort.current = controller;
      setBusy('sending');
      const onEvent = (event: TalkEvent) => {
        switch (event.type) {
          case 'transcript':
            patch({ said: event.data.text });
            break;
          case 'context': {
            const { next: nextTopic, ...ctx } = event.data;
            patch({ context: ctx });
            setCurrent(nextTopic);
            setChoice({ mode: 'continue', by: 'default' });
            break;
          }
          case 'delta':
            patch((t) => ({ answer: (t.answer ?? '') + event.data.text }));
            break;
          case 'action':
            if (event.data.type === 'unlock') {
              patch({ unlock: true });
            } else {
              patch((t) => ({ actions: [...t.actions, event.data.type] }));
            }
            break;
          case 'audio': {
            const player = new Audio(`data:${event.data.mime};base64,${event.data.data}`);
            audio.current = player;
            player.play().catch(() => undefined);
            break;
          }
          case 'error':
            patch({ failed: true, answer: event.data.error });
            break;
          default:
            break;
        }
      };
      const run = (bearer: string | undefined) =>
        talkStream(
          {
            text,
            via: 'talk',
            lang: text && !blob ? lang : undefined,
            speak: blob ? true : undefined,
            context: shown.mode,
            contextId: shown.mode === 'continue' ? current?.id : undefined,
            contextBy: shown.by,
            locked: locked || undefined,
          },
          blob ?? null,
          bearer,
          onEvent,
          controller.signal,
        );
      try {
        try {
          await run(token);
        } catch (error) {
          /* An access token that ran out while the sheet was open: refresh once and resend. */
          if ((error as { status?: number })?.status !== 401) {
            throw error;
          }
          const fresh = await request.refreshToken();
          if (!fresh?.token) {
            throw error;
          }
          request.dispatchTokenUpdatedEvent(fresh.token);
          await run(fresh.token);
        }
      } catch (error) {
        if ((error as Error)?.name !== 'AbortError') {
          patch({ failed: true });
        }
      } finally {
        if (abort.current === controller) {
          abort.current = null;
        }
        setBusy(null);
        reminders.refetch?.();
        contextQuery.refetch();
      }
    },
    [choice, current?.id, lang, locked, token, reminders, contextQuery],
  );

  const finishAndSend = useCallback(async () => {
    const blob = await recorder.finish();
    if (blob) {
      await send({ blob });
    }
  }, [recorder, send]);

  const listen = useCallback(async () => {
    stopSpeech();
    if (recorder.state === 'idle') {
      await recorder.start();
    }
  }, [recorder]);

  /* The side key, tile and widget open the sheet already listening. */
  useEffect(() => {
    if (autostart && isAuthenticated && token && !started.current) {
      started.current = true;
      listen();
    }
  }, [autostart, isAuthenticated, token, listen]);

  /* The app says when the phone was unlocked, or asks to listen again without a reload. */
  useEffect(() => {
    const onNative = (e: Event) => {
      const detail = (e as CustomEvent<{ locked?: boolean; action?: string }>).detail ?? {};
      if (detail.locked === false) {
        setLocked(false);
      }
      if (detail.action === 'listen') {
        contextQuery.refetch();
        listen();
      }
    };
    window.addEventListener('letichat:voice', onNative);
    return () => window.removeEventListener('letichat:voice', onNative);
  }, [contextQuery, listen]);

  const onMicDown = () => {
    pressedAt.current = Date.now();
    startedByPress.current = false;
    if (recorder.state === 'idle' && !busy) {
      startedByPress.current = true;
      listen();
    }
  };

  const onMicUp = () => {
    const held = pressedAt.current != null && Date.now() - pressedAt.current >= HOLD_MS;
    pressedAt.current = null;
    if (recorder.state === 'paused') {
      recorder.resume();
      return;
    }
    if (startedByPress.current) {
      /* A hold that started recording sends on release; a tap keeps listening. */
      if (held && recorder.state === 'recording') {
        finishAndSend();
      }
      return;
    }
    if (recorder.state === 'recording') {
      finishAndSend();
    }
  };

  const onMicKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') {
      return;
    }
    e.preventDefault();
    if (recorder.state === 'idle') {
      listen();
    } else if (recorder.state === 'paused') {
      recorder.resume();
    } else {
      finishAndSend();
    }
  };

  const stop = () => {
    if (recorder.state !== 'idle') {
      recorder.cancel();
    }
    abort.current?.abort();
    stopSpeech();
  };

  const toggle = () =>
    setChoice((c) => ({ mode: c?.mode === 'continue' ? 'new' : 'continue', by: 'tap' }));

  const close = () => {
    stop();
    if (nativeBridge()) {
      toNative('voice.close');
    } else if (me) {
      window.location.assign(`/c/${me.profile.conversationId}`);
    }
  };

  const openChat = () => {
    const path = me ? `/c/${me.profile.conversationId}` : '/c/new';
    if (nativeBridge()) {
      toNative('voice.open', { path });
    } else {
      window.location.assign(path);
    }
  };

  const statusText = () => {
    if (recorder.error) {
      return localize('com_assistant_voice_no_mic');
    }
    if (recorder.state === 'recording') {
      return `${localize('com_assistant_voice_listening')} ${recorder.seconds} s`;
    }
    if (recorder.state === 'paused') {
      return recorder.reason === 'max'
        ? localize('com_assistant_voice_stopped_max', { 0: String(MAX_SECONDS) })
        : localize('com_assistant_voice_stopped_silence', { 0: String(SILENCE_SECONDS) });
    }
    if (busy) {
      return localize('com_assistant_voice_thinking');
    }
    return localize(wantTimer ? 'com_assistant_voice_say_timer' : 'com_assistant_voice_tap');
  };

  const active = recorder.state !== 'idle' || busy != null;

  return (
    <main
      className="bg-surface-primary text-text-primary flex h-dvh min-h-0 flex-col"
      data-testid="voice-sheet"
    >
      <div className="mx-auto flex h-full min-h-0 w-full max-w-xl flex-col gap-2 px-3 py-2 sm:px-4">
        <header className="flex min-w-0 items-center gap-2">
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold">
            {me?.profile.name ?? localize('com_assistant_title')}
          </h1>
          <button
            type="button"
            onClick={openChat}
            className="text-text-secondary hover:bg-surface-hover inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-2 text-sm"
            data-testid="voice-open-chat"
          >
            {locked ? <Lock className="h-4 w-4" aria-hidden="true" /> : null}
            {localize('com_assistant_voice_open_chat')}
          </button>
          <button
            type="button"
            onClick={close}
            aria-label={localize('com_ui_close')}
            className="text-text-secondary hover:bg-surface-hover inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
            data-testid="voice-close"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </header>

        {choice && (
          <ContextBar
            choice={choice}
            current={current}
            onToggle={toggle}
            newAfterMin={newAfterMin}
            onNewAfter={(n) => settings.mutate(n)}
          />
        )}

        {locked && (
          <p
            className="text-text-secondary flex items-center gap-1.5 text-xs"
            data-testid="voice-locked"
          >
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {localize('com_assistant_voice_locked')}
          </p>
        )}

        <div
          ref={listRef}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-1"
          aria-live="polite"
          data-testid="voice-turns"
        >
          {turns.map((t) => (
            <div key={t.key} className="flex flex-col gap-1" data-testid="voice-turn">
              <p className="text-text-secondary text-sm" data-testid="voice-said">
                <span className="font-medium">{localize('com_assistant_voice_you')}: </span>
                {t.said ?? localize('com_assistant_voice_transcribing')}
              </p>
              {t.context && (
                <span className="text-text-tertiary text-xs" data-testid="voice-turn-context">
                  {contextWords(localize, t.context)}
                </span>
              )}
              <p className="text-base" data-testid="voice-answer">
                {t.answer ??
                  (t.failed
                    ? localize('com_assistant_voice_failed')
                    : localize('com_assistant_voice_thinking'))}
              </p>
              {t.unlock && (
                <button
                  type="button"
                  onClick={openChat}
                  className="border-border-medium inline-flex min-h-10 w-fit items-center gap-1.5 rounded-lg border px-3 text-sm"
                  data-testid="voice-unlock"
                >
                  <Lock className="h-4 w-4" aria-hidden="true" />
                  {localize('com_assistant_voice_unlock')}
                </button>
              )}
            </div>
          ))}
        </div>

        {wantTimer && (
          <div className="flex flex-wrap gap-2" data-testid="voice-timer-chips">
            {TIMER_CHIPS.map((n) => (
              <button
                key={n}
                type="button"
                disabled={busy != null || !token}
                onClick={() => {
                  recorder.cancel();
                  send({ text: `timer ${n} min` });
                }}
                className="border-border-medium bg-surface-secondary min-h-10 rounded-full border px-3 text-sm"
              >
                {localize('com_assistant_voice_timer_chip', { 0: String(n) })}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-col items-center gap-1.5">
          <p
            className={cn(
              'min-h-5 text-center text-sm',
              recorder.state === 'paused' ? 'text-status-warning' : 'text-text-secondary',
            )}
            role="status"
            data-testid="voice-status"
            data-state={recorder.state}
            data-reason={recorder.reason ?? ''}
          >
            {statusText()}
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={stop}
              disabled={!active}
              className={roundButton}
              aria-label={localize('com_assistant_voice_stop')}
              data-testid="voice-stop"
            >
              <Square className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onPointerDown={onMicDown}
              onPointerUp={onMicUp}
              onKeyDown={onMicKey}
              onContextMenu={(e) => e.preventDefault()}
              disabled={busy != null || !token}
              aria-label={localize('com_assistant_voice_mic')}
              aria-pressed={recorder.state === 'recording'}
              className={cn(
                'inline-flex h-16 w-16 touch-none items-center justify-center rounded-full text-white shadow select-none disabled:opacity-50',
                disabledFillClasses,
                MIC_FILL[recorder.state],
              )}
              data-testid="voice-mic"
            >
              <Mic className="h-7 w-7" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={finishAndSend}
              disabled={recorder.state === 'idle'}
              className={roundButton}
              aria-label={localize('com_assistant_voice_send')}
              data-testid="voice-send"
            >
              <Send className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <form
          className="flex min-w-0 items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const text = typed.trim();
            if (text && !busy && token) {
              setTyped('');
              send({ text });
            }
          }}
        >
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={localize('com_assistant_voice_type')}
            aria-label={localize('com_assistant_voice_type')}
            className="border-border-light bg-surface-primary min-h-10 min-w-0 flex-1 rounded-lg border px-3 text-sm"
            disabled={!token}
            data-testid="voice-text"
          />
        </form>

        {!locked && (
          <p
            className="text-text-secondary flex min-w-0 items-center gap-1.5 text-xs"
            data-testid="voice-next"
          >
            <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">
              {next
                ? localize('com_assistant_voice_next', {
                    0: next.words ? `${next.text} · ${next.words}` : next.text,
                  })
                : localize('com_assistant_voice_no_next')}
            </span>
          </p>
        )}
      </div>
    </main>
  );
}
