import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { fmt } from './strings';
import type { Strings } from './strings';
import { absoluteUri, clock, pollToken, requestCode } from './deviceLogin';
import type { DeviceCode } from './deviceLogin';
import { statusOf } from './api';
import type { Reminder, TvUser } from './api';
import { showsTechnicalDetails } from './roles';
import { ago, isRinging, plainParagraphs, sortReminders, when } from './format';
import type { RecentTopic } from './format';
import type { Voice } from './useVoice';

/* Joins class names; a template literal would lose its spaces to the class sorter. */
const cls = (...names: Array<string | false | null | undefined>) => names.filter(Boolean).join(' ');

export type ContextChoice = {
  mode: 'new' | 'continue';
  by: 'default' | 'tap';
  id: string | null;
  label: string | null;
};

/* ------------------------------------------------------------------ sign in */

type SignInState =
  | { kind: 'loading' }
  | { kind: 'code'; code: DeviceCode; expiresAt: number }
  | { kind: 'expired' | 'denied' | 'unsupported' | 'error' };

export function SignIn({
  s,
  onSignedIn,
}: {
  s: Strings;
  onSignedIn: (token: string, user: TvUser | null) => void;
}) {
  const [state, setState] = useState<SignInState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const done = useRef(onSignedIn);
  done.current = onSignedIn;

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setState({ kind: 'loading' });
    const poll = (code: DeviceCode, interval: number, expiresAt: number) => {
      timer = setTimeout(async () => {
        if (!alive) {
          return;
        }
        if (Date.now() >= expiresAt) {
          setState({ kind: 'expired' });
          return;
        }
        try {
          const r = await pollToken(code.device_code);
          if (!alive) {
            return;
          }
          if (r.status === 'ok') {
            done.current(r.token, r.user);
          } else if (r.status === 'pending') {
            poll(code, interval, expiresAt);
          } else if (r.status === 'slow_down') {
            poll(code, Math.max(interval + 5, r.interval || 0), expiresAt);
          } else {
            setState({ kind: r.status });
          }
        } catch {
          /* A dropped poll is retried; the code stays on screen. */
          if (alive) {
            poll(code, interval, expiresAt);
          }
        }
      }, interval * 1000);
    };
    requestCode('TV')
      .then((code) => {
        if (!alive) {
          return;
        }
        const expiresAt = Date.now() + (code.expires_in || 600) * 1000;
        setState({ kind: 'code', code, expiresAt });
        poll(code, Math.max(1, code.interval || 5), expiresAt);
      })
      .catch((err) => {
        if (alive) {
          const status = statusOf(err);
          setState({ kind: status === 404 ? 'unsupported' : 'error' });
        }
      });
    return () => {
      alive = false;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [attempt]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const origin = window.location.origin;
  const code = state.kind === 'code' ? state.code : null;
  const target = code
    ? absoluteUri(code.verification_uri_complete || code.verification_uri, origin)
    : '';
  const shown = code ? absoluteUri(code.verification_uri, origin).replace(/^https?:\/\//, '') : '';
  let line = s.signinLoading;
  if (state.kind === 'code') {
    line = fmt(s.signinWaiting, { t: clock((state.expiresAt - now) / 1000) });
  } else if (state.kind === 'expired') {
    line = s.signinExpired;
  } else if (state.kind === 'denied') {
    line = s.signinDenied;
  } else if (state.kind === 'unsupported') {
    line = s.signinUnsupported;
  } else if (state.kind === 'error') {
    line = s.signinError;
  }

  return (
    <main className="tv-screen tv-signin" aria-labelledby="tv-title">
      <h1 id="tv-title" className="tv-h1">
        {s.signinTitle}
      </h1>
      <div className="tv-signin-body">
        <div className="tv-qr" aria-hidden={!code}>
          {code ? (
            <QRCodeSVG value={target} size={512} level="M" includeMargin={true} />
          ) : (
            <div className="tv-qr-empty" />
          )}
        </div>
        <div className="tv-signin-words">
          {code ? (
            <>
              <p className="tv-dim">{s.signinScan}</p>
              <p className="tv-url" data-testid="tv-url">
                {shown}
              </p>
              <p className="tv-dim">{s.signinEnter}</p>
              <p className="tv-code" data-testid="tv-user-code">
                {code.user_code}
              </p>
            </>
          ) : null}
          <p className="tv-status" role="status" data-testid="tv-signin-status">
            {line}
          </p>
          <div className="tv-row">
            <button
              type="button"
              className="tv-btn"
              data-nav=""
              data-tv-id="new-code"
              onClick={() => setAttempt((n) => n + 1)}
            >
              {state.kind === 'error' ? s.retry : s.newCode}
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ home */

function MicGlyph({ phase }: { phase: string }) {
  if (phase === 'thinking') {
    return (
      <svg viewBox="0 0 48 48" className="tv-glyph tv-spin" aria-hidden="true">
        <circle
          cx="24"
          cy="24"
          r="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="5"
          strokeDasharray="60 40"
        />
      </svg>
    );
  }
  if (phase === 'answering') {
    return (
      <svg viewBox="0 0 48 48" className="tv-glyph" aria-hidden="true">
        <path d="M8 18h8l10-8v28l-10-8H8z" fill="currentColor" />
        <path
          d="M32 16a10 10 0 0 1 0 16M36 11a16 16 0 0 1 0 26"
          stroke="currentColor"
          strokeWidth="3.5"
          fill="none"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (phase === 'error') {
    return (
      <svg viewBox="0 0 48 48" className="tv-glyph" aria-hidden="true">
        <path d="M24 8v22" stroke="currentColor" strokeWidth="6" strokeLinecap="round" />
        <circle cx="24" cy="38" r="3.5" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 48 48" className="tv-glyph" aria-hidden="true">
      <rect x="17" y="5" width="14" height="24" rx="7" fill="currentColor" />
      <path
        d="M11 22a13 13 0 0 0 26 0M24 35v8M17 43h14"
        stroke="currentColor"
        strokeWidth="3.5"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
}

function stateLines(voice: Voice, s: Strings): [string, string] {
  switch (voice.phase) {
    case 'listening':
      return [fmt(s.listeningLine, { s: clock(voice.seconds) }), s.listeningHint];
    case 'stopped':
      return [voice.stopReason === 'max' ? s.stoppedMax : s.stoppedSilence, s.listeningHint];
    case 'thinking':
      return [s.thinking, voice.turn.tier === 0 ? s.quickAnswer : ''];
    case 'answering':
      return [
        voice.speaking ? s.readingAloud : s.answering,
        voice.turn.tier === 0 ? s.quickAnswer : '',
      ];
    case 'error': {
      const map: Record<string, string> = {
        mic: s.errMic,
        micDenied: s.errMicDenied,
        nothing: s.errNothing,
        network: s.errNetwork,
        limit: s.errLimit,
        failed: s.errFailed,
      };
      return [map[voice.error || 'failed'] || s.errFailed, s.tryAgain];
    }
    default:
      return [voice.speaking ? s.readingAloud : s.idleLine, s.idleHint];
  }
}

function actionLabel(
  a: { type: string; reminder?: Reminder },
  s: Strings,
  now: number,
  lang: string,
) {
  if (a.reminder) {
    const at = when(a.reminder.nextFireAt, now, lang, s);
    return fmt(s.reminderSet, { text: at ? `${a.reminder.text}, ${at}` : a.reminder.text });
  }
  return fmt(s.actionDone, { type: a.type.replace(/_/g, ' ') });
}

export function Home({
  s,
  lang,
  now,
  voice,
  choice,
  setChoice,
  readAloud,
  toggleReadAloud,
  reminderCount,
  open,
}: {
  s: Strings;
  lang: string;
  now: number;
  voice: Voice;
  choice: ContextChoice;
  setChoice: (c: ContextChoice) => void;
  readAloud: boolean;
  toggleReadAloud: () => void;
  reminderCount: number;
  open: (screen: 'recent' | 'reminders' | 'account', from: string) => void;
}) {
  const [line, hint] = stateLines(voice, s);
  const { turn } = voice;
  const hasTurn = !!(turn.transcript || turn.answer || turn.actions.length);
  const busy = voice.phase === 'listening' || voice.phase === 'stopped';
  const bars = [0.35, 0.7, 1, 0.7, 0.35];

  const onMicKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'keydown') {
      if (!e.repeat) {
        voice.press();
      }
    } else {
      voice.release();
    }
  };

  return (
    <main className="tv-screen tv-home" aria-label={s.assistant}>
      <section className="tv-left">
        <button
          type="button"
          className={cls('tv-mic', `tv-mic-${voice.phase}`, voice.speaking && 'tv-mic-speaking')}
          data-nav=""
          data-tv-id="mic"
          data-nav-down={choice.mode === 'new' || !choice.id ? 'ctx-new' : 'ctx-this'}
          data-phase={voice.phase}
          aria-label={line}
          onKeyDown={onMicKey}
          onKeyUp={onMicKey}
          onMouseDown={(e) => {
            e.preventDefault();
            voice.press();
          }}
          onMouseUp={() => voice.release()}
        >
          <MicGlyph phase={voice.phase} />
          {voice.phase === 'listening' ? (
            <span className="tv-bars" aria-hidden="true">
              {bars.map((b, i) => (
                <span key={i} style={{ transform: `scaleY(${Math.max(0.15, voice.level * b)})` }} />
              ))}
            </span>
          ) : null}
        </button>
        <p className="tv-state" role="status" data-testid="tv-state">
          {line}
        </p>
        <p className="tv-hint">{hint}</p>
        {voice.phase === 'stopped' ? (
          <div className="tv-row tv-center">
            <button
              type="button"
              className="tv-btn"
              data-nav=""
              data-tv-id="keep"
              onClick={voice.keepListening}
            >
              {s.keepListening}
            </button>
          </div>
        ) : null}
        <div className="tv-toggle" role="radiogroup" aria-label={s.assistant}>
          <button
            type="button"
            role="radio"
            aria-checked={choice.mode === 'new'}
            className={cls('tv-btn tv-seg', choice.mode === 'new' && 'tv-on')}
            data-nav=""
            data-tv-id="ctx-new"
            data-nav-up="mic"
            disabled={busy}
            onClick={() => setChoice({ ...choice, mode: 'new', by: 'tap' })}
          >
            {choice.mode === 'new' ? '✓ ' : ''}
            {s.newChat}
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={choice.mode === 'continue'}
            className={cls('tv-btn tv-seg tv-seg-wide', choice.mode === 'continue' && 'tv-on')}
            data-nav=""
            data-tv-id="ctx-this"
            data-nav-up="mic"
            disabled={busy || !choice.id}
            onClick={() => setChoice({ ...choice, mode: 'continue', by: 'tap' })}
          >
            {choice.mode === 'continue' ? '✓ ' : ''}
            {choice.label ? fmt(s.thisChat, { label: choice.label }) : s.thisChatBare}
          </button>
        </div>
      </section>
      <section className="tv-right">
        <div
          className="tv-answer"
          data-nav={hasTurn ? '' : undefined}
          data-nav-scroll=""
          data-tv-id="answer"
          data-nav-left="mic"
          tabIndex={hasTurn ? 0 : -1}
          aria-live="polite"
          data-testid="tv-answer"
        >
          {hasTurn ? (
            <>
              {turn.transcript ? (
                <>
                  <p className="tv-label">{s.youSaid}</p>
                  <p className="tv-said">{turn.transcript}</p>
                </>
              ) : null}
              {turn.actions.map((a, i) => (
                <p key={i} className="tv-chip" data-testid="tv-action">
                  {actionLabel(a, s, now, lang)}
                </p>
              ))}
              {plainParagraphs(turn.answer).map((p, i) => (
                <p key={i} className="tv-text">
                  {p}
                </p>
              ))}
            </>
          ) : (
            <p className="tv-dim tv-text">{s.answerEmpty}</p>
          )}
        </div>
        {turn.answer && voice.phase === 'idle' ? (
          <div className="tv-row">
            <button
              type="button"
              className="tv-btn tv-small"
              data-nav=""
              data-tv-id="read-again"
              onClick={voice.readAgain}
            >
              {s.readAgain}
            </button>
          </div>
        ) : null}
      </section>
      <nav className="tv-bottom" aria-label={s.assistant}>
        <button
          type="button"
          className="tv-btn"
          data-nav=""
          data-tv-id="open-recent"
          onClick={() => open('recent', 'open-recent')}
        >
          {s.recent}
        </button>
        <button
          type="button"
          className="tv-btn"
          data-nav=""
          data-tv-id="open-reminders"
          onClick={() => open('reminders', 'open-reminders')}
        >
          {reminderCount ? fmt(s.remindersCount, { n: reminderCount }) : s.reminders}
        </button>
        <button
          type="button"
          className="tv-btn"
          data-nav=""
          data-tv-id="read-aloud"
          aria-pressed={readAloud}
          onClick={toggleReadAloud}
        >
          {readAloud ? s.readAloudOn : s.readAloudOff}
        </button>
        <button
          type="button"
          className="tv-btn"
          data-nav=""
          data-tv-id="open-account"
          onClick={() => open('account', 'open-account')}
        >
          {s.account}
        </button>
      </nav>
    </main>
  );
}

/* ------------------------------------------------------------------ recent */

export function Recent({
  s,
  now,
  topics,
  loading,
  onPick,
  onBack,
}: {
  s: Strings;
  now: number;
  topics: RecentTopic[];
  loading: boolean;
  onPick: (t: RecentTopic) => void;
  /** Offered on a child's TV: an empty list still has something to focus. */
  onBack?: () => void;
}) {
  return (
    <main className="tv-screen tv-list-screen" aria-labelledby="tv-title">
      <h1 id="tv-title" className="tv-h1">
        {s.recent}
      </h1>
      <div className="tv-list" data-testid="tv-recent">
        {loading ? <p className="tv-dim tv-text">{s.loading}</p> : null}
        {!loading && !topics.length ? <p className="tv-dim tv-text">{s.recentEmpty}</p> : null}
        {!loading && !topics.length && onBack ? (
          <div className="tv-row">
            <button type="button" className="tv-btn" data-nav="" data-tv-id="back" onClick={onBack}>
              {s.back}
            </button>
          </div>
        ) : null}
        {topics.map((t) => (
          <button
            key={t.id}
            type="button"
            className="tv-btn tv-item"
            data-nav=""
            onClick={() => onPick(t)}
          >
            <span className="tv-item-top">
              <span className="tv-item-title">{t.label}</span>
              <span className="tv-dim">{ago(t.lastAt, now, s)}</span>
            </span>
            {t.turn.answer ? (
              <span className="tv-dim tv-item-sub">{plainParagraphs(t.turn.answer)[0]}</span>
            ) : null}
          </button>
        ))}
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ reminders */

export function Reminders({
  s,
  lang,
  now,
  list,
  loading,
  onTimer,
  onSay,
  onDone,
  onSnooze,
  onCancel,
}: {
  s: Strings;
  lang: string;
  now: number;
  list: Reminder[];
  loading: boolean;
  onTimer: (min: number) => void;
  onSay: () => void;
  onDone: (r: Reminder) => void;
  onSnooze: (r: Reminder) => void;
  onCancel: (r: Reminder) => void;
}) {
  const rows = sortReminders(list);
  return (
    <main className="tv-screen tv-list-screen" aria-labelledby="tv-title">
      <h1 id="tv-title" className="tv-h1">
        {s.reminders}
      </h1>
      <div className="tv-row tv-chips">
        {[5, 10, 15, 30].map((n) => (
          <button
            key={n}
            type="button"
            className="tv-btn"
            data-nav=""
            data-tv-id={`timer-${n}`}
            onClick={() => onTimer(n)}
          >
            {fmt(s.timerChip, { n })}
          </button>
        ))}
        <button
          type="button"
          className="tv-btn"
          data-nav=""
          data-tv-id="say-reminder"
          onClick={onSay}
        >
          {s.sayReminder}
        </button>
      </div>
      <div className="tv-list" data-testid="tv-reminders">
        {loading && !rows.length ? <p className="tv-dim tv-text">{s.loading}</p> : null}
        {!loading && !rows.length ? <p className="tv-dim tv-text">{s.remindersEmpty}</p> : null}
        {rows.map((r) => {
          const policy = r.policy || {};
          return (
            <div
              key={r.id}
              className={cls('tv-rem', isRinging(r) && 'tv-rem-ring')}
              data-testid="tv-reminder"
            >
              <div className="tv-rem-words">
                <span className="tv-item-title">{r.text}</span>
                <span className="tv-dim">
                  {isRinging(r) ? s.ringing : when(r.snoozeUntil || r.nextFireAt, now, lang, s)}
                </span>
              </div>
              <button type="button" className="tv-btn" data-nav="" onClick={() => onDone(r)}>
                {s.done}
              </button>
              {policy.ownerMaySnooze === false ? null : (
                <button type="button" className="tv-btn" data-nav="" onClick={() => onSnooze(r)}>
                  {s.snooze}
                </button>
              )}
              {policy.ownerMayCancel === false ? null : (
                <button type="button" className="tv-btn" data-nav="" onClick={() => onCancel(r)}>
                  {s.cancel}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ account */

export function Account({
  s,
  user,
  onSignOut,
  onBack,
}: {
  s: Strings;
  user: TvUser | null;
  onSignOut: () => void;
  onBack: () => void;
}) {
  /* A child's TV: Back is focused first, signing out asks once, and no server address shows. */
  const kid = user != null && !showsTechnicalDetails(user.role);
  const [asking, setAsking] = useState(false);
  if (kid && asking) {
    return (
      <main className="tv-screen tv-list-screen" aria-labelledby="tv-title">
        <h1 id="tv-title" className="tv-h1">
          {s.signOutAsk}
        </h1>
        <div className="tv-row">
          <button
            type="button"
            className="tv-btn"
            data-nav=""
            data-tv-id="back"
            onClick={() => setAsking(false)}
          >
            {s.back}
          </button>
          <button
            type="button"
            className="tv-btn"
            data-nav=""
            data-tv-id="sign-out-yes"
            onClick={onSignOut}
          >
            {s.signOut}
          </button>
        </div>
      </main>
    );
  }
  return (
    <main className="tv-screen tv-list-screen" aria-labelledby="tv-title">
      <h1 id="tv-title" className="tv-h1">
        {s.account}
      </h1>
      <p className="tv-label">{s.signedInAs}</p>
      <p className="tv-big">{user ? user.name || user.id : ''}</p>
      {kid ? null : (
        <>
          <p className="tv-label">{s.server}</p>
          <p className="tv-big">{window.location.host}</p>
        </>
      )}
      <div className="tv-row">
        {kid ? (
          <button type="button" className="tv-btn" data-nav="" data-tv-id="back" onClick={onBack}>
            {s.back}
          </button>
        ) : null}
        <button
          type="button"
          className="tv-btn"
          data-nav=""
          data-tv-id="sign-out"
          onClick={kid ? () => setAsking(true) : onSignOut}
        >
          {s.signOut}
        </button>
      </div>
    </main>
  );
}

/* ------------------------------------------------------------------ overlays */

export function Ringing({
  s,
  reminder,
  onDone,
  onSnooze,
}: {
  s: Strings;
  reminder: Reminder;
  onDone: () => void;
  onSnooze: () => void;
}) {
  const canSnooze = !(reminder.policy && reminder.policy.ownerMaySnooze === false);
  return (
    <div
      className="tv-overlay"
      data-nav-layer=""
      role="alertdialog"
      aria-labelledby="tv-ring-title"
    >
      <div className="tv-ring">
        <p className="tv-label tv-warn">{s.reminder}</p>
        <p id="tv-ring-title" className="tv-ring-text">
          {reminder.text}
        </p>
        <div className="tv-row tv-center">
          <button
            type="button"
            className="tv-btn"
            data-nav=""
            data-tv-id="ring-done"
            onClick={onDone}
          >
            {s.done}
          </button>
          {canSnooze ? (
            <button
              type="button"
              className="tv-btn"
              data-nav=""
              data-tv-id="ring-snooze"
              onClick={onSnooze}
            >
              {s.snooze}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function Notice({
  s,
  title,
  hint,
  onRetry,
  onSignOut,
}: {
  s: Strings;
  title: string;
  hint: string;
  onRetry?: () => void;
  onSignOut: () => void;
}) {
  return (
    <main className="tv-screen tv-list-screen" aria-labelledby="tv-title">
      <h1 id="tv-title" className="tv-h1">
        {s.assistant}
      </h1>
      <p className="tv-big" data-testid="tv-notice">
        {title}
      </p>
      <p className="tv-dim tv-text">{hint}</p>
      <div className="tv-row">
        {onRetry ? (
          <button type="button" className="tv-btn" data-nav="" data-tv-id="retry" onClick={onRetry}>
            {s.retry}
          </button>
        ) : null}
        <button
          type="button"
          className="tv-btn"
          data-nav=""
          data-tv-id="sign-out"
          onClick={onSignOut}
        >
          {s.signOut}
        </button>
      </div>
    </main>
  );
}
