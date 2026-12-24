/*
 * The TV's own small client: plain fetch, the access token in memory, the refresh cookie for
 * reloads. It avoids the app's data layer so the chunk stays small and Chrome 83 safe.
 */

export type TvUser = { id: string; name: string; role: string };

/* A plain Error with a status: class fields would pull a runtime helper into the Chrome 83 chunk. */
export type HttpError = Error & { status: number; body: unknown };

export function httpError(status: number, body: unknown): HttpError {
  const err = new Error(`HTTP ${status}`) as HttpError;
  err.status = status;
  err.body = body;
  return err;
}

/** The HTTP status of a failed call: 0 for no connection, -1 for anything else. */
export function statusOf(err: unknown): number {
  const status = err ? (err as { status?: unknown }).status : undefined;
  return typeof status === 'number' ? status : -1;
}

let token: string | null = null;
let onSignedOut: (() => void) | null = null;

export const setToken = (value: string | null) => {
  token = value;
};
export const getToken = () => token;
export const setSignedOutHandler = (fn: (() => void) | null) => {
  onSignedOut = fn;
};

function userOf(raw: unknown): TvUser | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const u = raw as Record<string, unknown>;
  const id = String(u.id || u._id || '');
  if (!id) {
    return null;
  }
  const name = String(u.name || u.username || u.email || '');
  return { id, name, role: String(u.role || '') };
}

/** The refresh cookie as a session: `{token, user}` or null when signed out. */
export async function refresh(): Promise<{ token: string; user: TvUser | null } | null> {
  let res: Response;
  try {
    res = await fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
  } catch {
    throw httpError(0, null);
  }
  if (!res.ok) {
    return null;
  }
  const text = await res.text();
  let data: { token?: string; user?: unknown } | null = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* "Refresh token not provided" arrives as plain text with a 200. */
    return null;
  }
  if (!data || typeof data.token !== 'string') {
    return null;
  }
  token = data.token;
  return { token: data.token, user: userOf(data.user) };
}

export { userOf };

async function call<T>(method: string, path: string, body?: unknown, retry = true): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'include',
    });
  } catch {
    throw httpError(0, null);
  }
  if (res.status === 401 && retry) {
    const again = await refresh().catch(() => null);
    if (again) {
      return call<T>(method, path, body, false);
    }
    onSignedOut?.();
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    throw httpError(res.status, data);
  }
  return data as T;
}

export type Topic = { id: string; label: string | null; lastAt?: string | null };

export type ContextInfo = {
  current: Topic | null;
  newAfterMin: number;
  defaultMode: 'new' | 'continue';
};

export type AssistantMe = {
  enabled: true;
  profile: { name: string; conversationId: string; tz: string; newAfterMin?: number };
  family?: { role?: string };
};

export type Reminder = {
  id: string;
  text: string;
  kind: 'timer' | 'reminder';
  recurring: boolean;
  nextFireAt: string | null;
  state: string;
  snoozeUntil?: string | null;
  policy?: { ownerMayCancel?: boolean; ownerMaySnooze?: boolean };
};

export type TvMessage = {
  messageId: string;
  text: string;
  isCreatedByUser: boolean;
  createdAt?: string;
  metadata?: {
    assistant?: { context?: { id?: string; label?: string | null; singleShot?: boolean } };
  };
};

export const localZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

const A = '/api/assistant';
const q = encodeURIComponent;

export const api = {
  me: () => call<AssistantMe>('GET', `${A}/me?tz=${q(localZone())}`),
  context: () => call<ContextInfo>('GET', `${A}/context`),
  reminders: () => call<{ reminders: Reminder[] }>('GET', `${A}/reminders`),
  timer: (minutes: number, text: string) =>
    call<Reminder>('POST', `${A}/reminders`, {
      text,
      kind: 'timer',
      inMinutes: minutes,
      tz: localZone(),
    }),
  snooze: (id: string) => call<Reminder>('POST', `${A}/reminders/${q(id)}/snooze`, {}),
  done: (id: string) => call<Reminder>('POST', `${A}/reminders/${q(id)}/done`, {}),
  cancel: (id: string) => call<Reminder>('DELETE', `${A}/reminders/${q(id)}`),
  messages: (conversationId: string) =>
    call<TvMessage[]>('GET', `/api/messages/${q(conversationId)}`),
  logout: () => call<unknown>('POST', '/api/auth/logout', {}, false),
};

/** The web client's TTS endpoint, for reading an answer again. */
export async function speakText(text: string): Promise<Blob> {
  const form = new FormData();
  form.append('input', text.slice(0, 1000));
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch('/api/files/speech/tts/manual', {
    method: 'POST',
    headers,
    body: form,
    credentials: 'include',
  });
  if (!res.ok) {
    throw httpError(res.status, null);
  }
  return res.blob();
}

export type TalkEvent =
  | { type: 'transcript'; data: { text: string } }
  | { type: 'route'; data: { tier: number; rule?: string } }
  | {
      type: 'context';
      data: Topic & { mode: 'new' | 'continue'; singleShot?: boolean; next: Topic | null };
    }
  | { type: 'delta'; data: { text: string } }
  | { type: 'action'; data: { type: string; reminder?: Reminder } }
  | { type: 'card'; data: Record<string, unknown> }
  | { type: 'audio'; data: { mime: string; data: string } }
  | { type: 'error'; data: { error: string } }
  | { type: 'done'; data: Record<string, unknown> };

export function parseTalkEvent(block: string): TalkEvent | null {
  let type = '';
  let data = '';
  for (const line of block.split('\n')) {
    if (line.indexOf('event: ') === 0) {
      type = line.slice(7).trim();
    } else if (line.indexOf('data: ') === 0) {
      data += line.slice(6);
    }
  }
  if (!type) {
    return null;
  }
  try {
    return { type, data: data ? JSON.parse(data) : {} } as TalkEvent;
  } catch {
    return null;
  }
}

/** `/talk` as a stream: multipart with the audio, the context fields beside it. */
export async function talkStream(
  fields: Record<string, string | boolean | undefined>,
  audio: Blob | null,
  onEvent: (event: TalkEvent) => void,
  signal?: AbortSignal,
  retry = true,
): Promise<void> {
  const all: Record<string, string | boolean | undefined> = { ...fields, tz: localZone() };
  const headers: Record<string, string> = { Accept: 'text/event-stream' };
  let body: BodyInit;
  if (audio) {
    const form = new FormData();
    const ext = ['mp4', 'ogg', 'wav'].filter((t) => audio.type.indexOf(t) >= 0)[0] || 'webm';
    form.append('audio', audio, `talk.${ext}`);
    Object.keys(all).forEach((k) => {
      if (all[k] !== undefined) {
        form.append(k, String(all[k]));
      }
    });
    body = form;
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(all);
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  let res: Response;
  try {
    res = await fetch(`${A}/talk`, {
      method: 'POST',
      headers,
      body,
      credentials: 'include',
      signal,
    });
  } catch (error) {
    if ((error as { name?: string })?.name === 'AbortError') {
      throw error;
    }
    throw httpError(0, null);
  }
  if (res.status === 401 && retry && (await refresh().catch(() => null))) {
    return talkStream(fields, audio, onEvent, signal, false);
  }
  if (!res.ok || !res.body) {
    throw httpError(res.status, null);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    let cut = buffer.indexOf('\n\n');
    while (cut >= 0) {
      const event = parseTalkEvent(buffer.slice(0, cut));
      buffer = buffer.slice(cut + 2);
      if (event) {
        onEvent(event);
      }
      cut = buffer.indexOf('\n\n');
    }
  }
}
