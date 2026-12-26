import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { TABLES, pickLang } from './strings';
import { api, refresh, setSignedOutHandler, setToken, statusOf } from './api';
import type { Reminder, TvUser } from './api';
import { isRinging, nextReminder, recentTopics, sortReminders, when } from './format';
import type { RecentTopic } from './format';
import { DIRS, focusFirst, move } from './spatialNav';
import useVoice from './useVoice';
import type { TopicEvent } from './useVoice';
import { Account, Home, Notice, Recent, Reminders, Ringing, SignIn } from './screens';
import { showsTechnicalDetails } from './roles';
import type { ContextChoice } from './screens';
import './tv.css';

type Screen = 'home' | 'recent' | 'reminders' | 'account';
type Session =
  | { kind: 'checking' }
  | { kind: 'signedOut' }
  | { kind: 'wrongRole'; user: TvUser | null }
  | { kind: 'signedIn'; user: TvUser | null };
type Ready = 'loading' | 'ok' | 'unavailable' | 'error';

/* Remote keys that mean "the microphone"; the APK can also send `letichat:tv-mic`. */
const MIC_KEYS = ['MediaRecord', 'BrowserSearch', 'MicrophoneToggle', 'VoiceDial'];
const BACK_KEYS = ['Escape', 'GoBack', 'BrowserBack', 'Backspace'];
/* A shared screen never holds an admin session; USER (kid-safe) and ADULT device accounts are fine. */
const REFUSED_ROLES = ['ADMIN'];
const READ_ALOUD_KEY = 'tv.readAloud';

function screenOf(pathname: string): Screen {
  const tail = pathname.replace(/\/+$/, '').split('/').pop();
  return tail === 'recent' || tail === 'reminders' || tail === 'account' ? tail : 'home';
}

function initialTheme(): 'dark' | 'light' {
  const param = new URLSearchParams(window.location.search).get('theme');
  if (param === 'light' || param === 'dark') {
    return param;
  }
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function readStored(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export default function TvApp() {
  const lang = useMemo(() => pickLang(navigator.language), []);
  const s = TABLES[lang];
  const theme = useMemo(initialTheme, []);
  const location = useLocation();
  const navigate = useNavigate();
  const screen = screenOf(location.pathname);
  const root = useRef<HTMLDivElement>(null);
  const depth = useRef(0);
  const returnTo = useRef<string | null>(null);

  const [session, setSession] = useState<Session>({ kind: 'checking' });
  const [ready, setReady] = useState<Ready>('loading');
  const [assistantName, setAssistantName] = useState('');
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [choice, setChoice] = useState<ContextChoice>({
    mode: 'new',
    by: 'default',
    id: null,
    label: null,
  });
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [remindersLoaded, setRemindersLoaded] = useState(false);
  const [topics, setTopics] = useState<RecentTopic[]>([]);
  const [topicsLoading, setTopicsLoading] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [readAloud, setReadAloud] = useState(() => readStored(READ_ALOUD_KEY));
  const [now, setNow] = useState(Date.now());
  const choiceRef = useRef(choice);
  choiceRef.current = choice;

  const signedIn = session.kind === 'signedIn' && ready === 'ok';

  /* ---------------------------------------------------------------- session */

  const accept = useCallback((token: string, user: TvUser | null) => {
    setToken(token);
    if (user && REFUSED_ROLES.indexOf(user.role.toUpperCase()) >= 0) {
      setSession({ kind: 'wrongRole', user });
      return;
    }
    setSession({ kind: 'signedIn', user });
  }, []);

  useEffect(() => {
    setSignedOutHandler(() => {
      setToken(null);
      setSession({ kind: 'signedOut' });
    });
    refresh()
      .then((r) => (r ? accept(r.token, r.user) : setSession({ kind: 'signedOut' })))
      .catch(() => setSession({ kind: 'signedOut' }));
    return () => setSignedOutHandler(null);
  }, [accept]);

  const signOut = useCallback(() => {
    api.logout().catch(() => undefined);
    setToken(null);
    setReady('loading');
    setSession({ kind: 'signedOut' });
    navigate(`/tv${window.location.search}`, { replace: true });
    depth.current = 0;
  }, [navigate]);

  /* ---------------------------------------------------------------- data */

  const loadContext = useCallback(() => {
    api
      .context()
      .then((c) => {
        const cur = choiceRef.current;
        if (cur.by === 'tap') {
          return;
        }
        setChoice({
          mode: c.defaultMode,
          by: 'default',
          id: c.current ? c.current.id : null,
          label: c.current ? c.current.label : null,
        });
      })
      .catch(() => undefined);
  }, []);

  const loadReminders = useCallback(() => {
    api
      .reminders()
      .then((r) => {
        setReminders(r.reminders || []);
        setRemindersLoaded(true);
      })
      .catch(() => setRemindersLoaded(true));
  }, []);

  const loadAssistant = useCallback(() => {
    setReady('loading');
    api
      .me()
      .then((me) => {
        setAssistantName(me.profile.name || '');
        setConversationId(me.profile.conversationId || null);
        setReady('ok');
        loadContext();
        loadReminders();
      })
      .catch((err) => {
        const status = statusOf(err);
        setReady(status === 403 || status === 404 ? 'unavailable' : 'error');
      });
  }, [loadContext, loadReminders]);

  useEffect(() => {
    if (session.kind === 'signedIn') {
      loadAssistant();
    }
  }, [session.kind, loadAssistant]);

  useEffect(() => {
    if (!signedIn) {
      return undefined;
    }
    const tick = setInterval(() => setNow(Date.now()), 15000);
    const poll = setInterval(() => {
      loadReminders();
      loadContext();
    }, 30000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [signedIn, loadReminders, loadContext]);

  /* ---------------------------------------------------------------- voice */

  const onContext = useCallback((ctx: TopicEvent) => {
    if (ctx.singleShot) {
      return;
    }
    const next = ctx.next || { id: ctx.id, label: ctx.label };
    setChoice({ mode: 'continue', by: 'default', id: next.id, label: next.label || null });
  }, []);

  const fields = useCallback(() => {
    const c = choiceRef.current;
    return {
      context: c.mode,
      contextBy: c.by,
      contextId: c.mode === 'continue' && c.id ? c.id : undefined,
    };
  }, []);

  const voice = useVoice({ readAloud, fields, onContext, onDone: loadReminders });

  const toggleReadAloud = useCallback(() => {
    setReadAloud((on) => {
      try {
        window.localStorage.setItem(READ_ALOUD_KEY, on ? '0' : '1');
      } catch {
        /* Private mode: the choice lasts for this page only. */
      }
      return !on;
    });
  }, []);

  /* ---------------------------------------------------------------- screens */

  const open = useCallback(
    (to: 'recent' | 'reminders' | 'account', from: string) => {
      returnTo.current = from;
      depth.current += 1;
      navigate(`/tv/${to}${window.location.search}`);
    },
    [navigate],
  );

  const goHome = useCallback(() => {
    if (screen === 'home') {
      return;
    }
    if (depth.current > 0) {
      depth.current -= 1;
      navigate(-1);
    } else {
      navigate(`/tv${window.location.search}`, { replace: true });
    }
  }, [navigate, screen]);

  useEffect(() => {
    if (screen === 'recent' && conversationId && signedIn) {
      setTopicsLoading(true);
      api
        .messages(conversationId)
        .then((m) => setTopics(recentTopics(Array.isArray(m) ? m : [])))
        .catch(() => setTopics([]))
        .then(() => setTopicsLoading(false));
    }
    if (screen === 'reminders' && signedIn) {
      loadReminders();
    }
  }, [screen, conversationId, signedIn, loadReminders]);

  const ringing = useMemo(
    () =>
      reminders.filter(
        (r) => r.state === 'firing' && dismissed.indexOf(`${r.id}@${r.nextFireAt}`) < 0,
      )[0] || null,
    [reminders, dismissed],
  );
  const dismiss = useCallback((r: Reminder) => {
    setDismissed((d) => d.concat([`${r.id}@${r.nextFireAt}`]));
  }, []);

  const act = useCallback(
    (fn: () => Promise<unknown>) => {
      fn()
        .catch(() => undefined)
        .then(loadReminders);
    },
    [loadReminders],
  );

  /* Focus follows the screen: back on Home it returns to the button that opened the screen. */
  const layerKey = `${session.kind}:${ready}:${screen}:${ringing ? ringing.id : ''}`;
  useEffect(() => {
    if (!root.current) {
      return;
    }
    let id: string | null = screen === 'home' ? returnTo.current || 'mic' : null;
    if (screen === 'home') {
      returnTo.current = null;
    }
    if (session.kind === 'signedOut') {
      id = 'new-code';
    }
    if (ringing) {
      id = 'ring-done';
    }
    focusFirst(root.current, id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layerKey]);

  /* A focused control can vanish (a list reloads, a state button goes away): focus then moves
     to the layer's first control instead of being lost on the page body. */
  useEffect(() => {
    const el = root.current;
    if (!el || typeof MutationObserver === 'undefined') {
      return undefined;
    }
    const observer = new MutationObserver(() => {
      const active = document.activeElement;
      if (!active || active === document.body || !el.contains(active)) {
        focusFirst(el, null);
      }
    });
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  /* ---------------------------------------------------------------- keys */

  const onBack = useCallback((): boolean => {
    if (ringing) {
      dismiss(ringing);
      return true;
    }
    if (voice.cancel()) {
      return true;
    }
    if (screen !== 'home') {
      goHome();
      return true;
    }
    return false;
  }, [dismiss, goHome, ringing, screen, voice]);

  const micDown = useCallback(() => {
    if (!signedIn) {
      return;
    }
    if (screen !== 'home') {
      goHome();
    }
    voice.press();
  }, [goHome, screen, signedIn, voice]);

  const keys = useRef({ onBack, micDown, release: voice.release });
  keys.current = { onBack, micDown, release: voice.release };

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const dir = DIRS[e.key];
      if (dir && root.current) {
        e.preventDefault();
        e.stopPropagation();
        move(root.current, dir);
        return;
      }
      if (BACK_KEYS.indexOf(e.key) >= 0) {
        e.preventDefault();
        e.stopPropagation();
        keys.current.onBack();
        return;
      }
      if (MIC_KEYS.indexOf(e.key) >= 0) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) {
          keys.current.micDown();
        }
      }
    };
    const up = (e: KeyboardEvent) => {
      if (MIC_KEYS.indexOf(e.key) >= 0) {
        e.preventDefault();
        keys.current.release();
      }
    };
    const bridge = (e: Event) => {
      const phase = (e as CustomEvent<{ phase?: string }>).detail;
      if (phase && phase.phase === 'up') {
        keys.current.release();
      } else {
        keys.current.micDown();
      }
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('letichat:tv-mic', bridge);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('letichat:tv-mic', bridge);
    };
  }, []);

  /* A sub-screen left by the hardware back (history) still counts down. */
  useEffect(() => {
    if (screen === 'home') {
      depth.current = 0;
    }
  }, [screen]);

  useEffect(() => {
    const prev = document.title;
    document.title = assistantName || s.assistant;
    return () => {
      document.title = prev;
    };
  }, [assistantName, s.assistant]);

  /* ---------------------------------------------------------------- render */

  const active = sortReminders(reminders);
  const next = nextReminder(reminders);
  const clockText = new Date(now).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });

  let body: ReactElement;
  if (session.kind === 'checking' || (session.kind === 'signedIn' && ready === 'loading')) {
    body = (
      <main className="tv-screen tv-list-screen">
        <p className="tv-big tv-dim">{s.loading}</p>
      </main>
    );
  } else if (session.kind === 'signedOut') {
    body = <SignIn s={s} onSignedIn={accept} />;
  } else if (session.kind === 'wrongRole') {
    body = <Notice s={s} title={s.wrongRole} hint={s.wrongRoleHint} onSignOut={signOut} />;
  } else if (ready === 'unavailable' || ready === 'error') {
    body = (
      <Notice
        s={s}
        title={ready === 'unavailable' ? s.unavailable : s.errNetwork}
        hint={ready === 'unavailable' ? s.unavailableHint : ''}
        onRetry={loadAssistant}
        onSignOut={signOut}
      />
    );
  } else if (screen === 'recent') {
    body = (
      <Recent
        s={s}
        now={now}
        topics={topics}
        loading={topicsLoading}
        onBack={
          session.user != null && !showsTechnicalDetails(session.user.role) ? goHome : undefined
        }
        onPick={(t) => {
          setChoice({ mode: 'continue', by: 'tap', id: t.id, label: t.label });
          voice.show(t.turn);
          returnTo.current = 'mic';
          goHome();
        }}
      />
    );
  } else if (screen === 'reminders') {
    body = (
      <Reminders
        s={s}
        lang={lang}
        now={now}
        list={reminders}
        loading={!remindersLoaded}
        onTimer={(n) => act(() => api.timer(n, s.timerText.replace('{n}', String(n))))}
        onSay={() => {
          returnTo.current = 'mic';
          goHome();
          voice.press();
        }}
        onDone={(r) => act(() => api.done(r.id))}
        onSnooze={(r) => act(() => api.snooze(r.id))}
        onCancel={(r) => act(() => api.cancel(r.id))}
      />
    );
  } else if (screen === 'account') {
    body = <Account s={s} user={session.user} onSignOut={signOut} onBack={goHome} />;
  } else {
    body = (
      <Home
        s={s}
        lang={lang}
        now={now}
        voice={voice}
        choice={choice}
        setChoice={setChoice}
        readAloud={readAloud}
        toggleReadAloud={toggleReadAloud}
        reminderCount={active.length}
        open={open}
      />
    );
  }

  return (
    <div className={`tv-root tv-${theme}`} data-theme={theme} ref={root} lang={lang}>
      {signedIn ? (
        <header className="tv-top">
          <span className="tv-name">{assistantName || s.assistant}</span>
          <span className="tv-next" data-testid="tv-next">
            {next
              ? s.next
                  .replace('{text}', next.text)
                  .replace('{when}', when(next.nextFireAt, now, lang, s))
              : ''}
          </span>
          <span className="tv-clock">{clockText}</span>
        </header>
      ) : null}
      {body}
      {signedIn && ringing && isRinging(ringing) ? (
        <Ringing
          s={s}
          reminder={ringing}
          onDone={() => {
            dismiss(ringing);
            act(() => api.done(ringing.id));
          }}
          onSnooze={() => {
            dismiss(ringing);
            act(() => api.snooze(ringing.id));
          }}
        />
      ) : null}
    </div>
  );
}
