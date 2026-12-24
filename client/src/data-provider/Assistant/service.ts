import { request } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';

export type SafetyLevel = 'strict' | 'standard' | 'relaxed';

export type EffectiveSafety = {
  level: SafetyLevel;
  safeSearch: 'off' | 'moderate' | 'strict';
  fetchFilter: 'off' | 'check' | 'allowlist';
  imageSearch: boolean;
  notify: 'none' | 'every_search';
  tools: string[];
};

export type SafetyOverrides = Partial<
  Pick<EffectiveSafety, 'safeSearch' | 'fetchFilter' | 'imageSearch' | 'notify'>
> & { allowSites?: string[]; disableTools?: string[] };

export type FamilyKid = {
  userId: string;
  name: string;
  assistantName: string | null;
  ageBand: string | null;
  safety: { level: SafetyLevel; overrides: SafetyOverrides };
  effective: EffectiveSafety;
  allowedHours: Array<{ days: number[]; from: string; to: string }> | null;
  dailyBudget: number | null;
};

export type FamilyView = {
  role: 'admin' | 'adult' | 'kid';
  userId: string;
  guardians: string[];
  kids: FamilyKid[];
  safety?: EffectiveSafety & { setBy: string | null };
  supervised?: boolean;
};

export type AssistantMe = {
  enabled: true;
  profile: {
    name: string;
    conversationId: string;
    personaId: string | null;
    tz: string;
    namedBy: string | null;
    newAfterMin?: number;
  };
  family: FamilyView;
  canRename: boolean;
};

export type ReminderState =
  | 'scheduled'
  | 'firing'
  | 'delivered'
  | 'snoozed'
  | 'acked'
  | 'missed'
  | 'cancelled'
  | 'done';

export type Reminder = {
  id: string;
  owner: string;
  createdBy: string;
  text: string;
  kind: 'timer' | 'reminder';
  recurring: boolean;
  nextFireAt: string | null;
  state: ReminderState;
  occurrence: number;
  snoozes: number;
  snoozeUntil: string | null;
  rungAt?: string | null;
  policy: { ownerMayCancel: boolean; ownerMaySnooze: boolean; maxSnoozes: number | null };
  history: Array<{ occurrence: number; state: string; at: string }>;
  words: string | null;
};

export type ReminderList = { reminders: Reminder[]; setForOthers: Reminder[] };

export type NewReminder = {
  text: string;
  kind?: 'timer' | 'reminder';
  inMinutes?: number;
  at?: string;
  rrule?: string;
  dtstart?: string;
  tz?: string;
  forUserId?: string;
};

export type TalkResult = {
  route: { tier: 0 | 1 | 2; rule: string; decidedBy: string };
  text: string;
  actions: Array<{ type: string; reminder?: Reminder }>;
  cards: Array<Record<string, unknown>>;
  ask: TMessage;
  answer: TMessage;
  timings: Record<string, number | null>;
};

/** Where a turn went: a topic of the pinned chat, or a one-off action. */
export type TopicContext = {
  id: string;
  label: string | null;
  mode: 'new' | 'continue';
  by: 'default' | 'tap' | 'voice';
  singleShot?: boolean;
};

export type Topic = { id: string; label: string | null; lastAt?: string | null };

export type ContextInfo = {
  current: Topic | null;
  newAfterMin: number;
  defaultMode: 'new' | 'continue';
};

export type KidChat = {
  readOnly: true;
  name: string;
  messages: Array<{
    messageId: string;
    text: string;
    sender: string;
    isCreatedByUser: boolean;
    createdAt: string;
    via: string | null;
    context?: TopicContext | null;
  }>;
};

export type KidLogEntry = {
  id: string;
  ts: string;
  tool: 'web_search' | 'web_fetch';
  query?: string;
  url?: string;
  level: SafetyLevel;
  result: 'allowed' | 'blocked';
  reason?: string;
};

const BASE = '/api/assistant';
const id = (value: string) => encodeURIComponent(value);

export const localZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export const getAssistantMe = (): Promise<AssistantMe> =>
  request.get(`${BASE}/me?tz=${id(localZone())}`);

export const renameAssistant = (name: string): Promise<{ name: string }> =>
  request.put(`${BASE}/me/name`, { name });

export const talk = (body: {
  text: string;
  via?: 'chat' | 'talk' | 'quick';
  messageId?: string;
  parentMessageId?: string;
}): Promise<TalkResult> => request.post(`${BASE}/talk`, { ...body, tz: localZone() });

export const getReminders = (owner?: string): Promise<ReminderList> =>
  request.get(`${BASE}/reminders${owner ? `?owner=${id(owner)}` : ''}`);

export const createReminder = (body: NewReminder): Promise<Reminder> =>
  request.post(`${BASE}/reminders`, { tz: localZone(), ...body });

export const snoozeReminder = (reminderId: string, minutes?: number): Promise<Reminder> =>
  request.post(`${BASE}/reminders/${id(reminderId)}/snooze`, minutes ? { minutes } : {});

export const finishReminder = (reminderId: string): Promise<Reminder> =>
  request.post(`${BASE}/reminders/${id(reminderId)}/done`, {});

export const cancelReminder = (reminderId: string, all = true): Promise<Reminder> =>
  request.delete(`${BASE}/reminders/${id(reminderId)}${all ? '' : '?all=0'}`);

export const saveKidSettings = (
  kidId: string,
  body: { level?: SafetyLevel; overrides?: SafetyOverrides },
): Promise<FamilyKid> => request.put(`${BASE}/family/${id(kidId)}/settings`, body);

export const nameKidAssistant = (kidId: string, name: string): Promise<{ name: string }> =>
  request.put(`${BASE}/family/${id(kidId)}/assistant`, { name });

export const getKidChat = (kidId: string): Promise<KidChat> =>
  request.get(`${BASE}/family/${id(kidId)}/chat`);

export const getKidSearches = (kidId: string): Promise<{ entries: KidLogEntry[] }> =>
  request.get(`${BASE}/family/${id(kidId)}/searches`);

export const getAssistantContext = (): Promise<ContextInfo> => request.get(`${BASE}/context`);

export const saveAssistantSettings = (body: {
  newAfterMin: number;
}): Promise<{ newAfterMin: number }> => request.put(`${BASE}/me/settings`, body);

export type TalkEvent =
  | { type: 'transcript'; data: { text: string } }
  | { type: 'route'; data: TalkResult['route'] }
  | { type: 'context'; data: TopicContext & { next: Topic | null } }
  | { type: 'delta'; data: { text: string } }
  | { type: 'action'; data: { type: string; reminder?: Reminder } }
  | { type: 'card'; data: Record<string, unknown> }
  | { type: 'audio'; data: { mime: string; data: string } }
  | { type: 'error'; data: { error: string } }
  | { type: 'done'; data: Record<string, unknown> };

/** One SSE block ("event: x\ndata: {...}") as a talk event; null for anything else. */
export function parseTalkEvent(block: string): TalkEvent | null {
  let type = '';
  let data = '';
  for (const line of block.split('\n')) {
    if (line.startsWith('event: ')) {
      type = line.slice(7).trim();
    } else if (line.startsWith('data: ')) {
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

/**
 * /talk as a stream, so the transcript shows before the answer. Fields go as multipart when
 * there is audio, else JSON. Resolves when the stream ends; a non-2xx rejects with its status.
 */
export async function talkStream(
  fields: Record<string, string | boolean | undefined>,
  audio: Blob | null,
  token: string | undefined,
  onEvent: (event: TalkEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const clean = Object.fromEntries(
    Object.entries({ ...fields, tz: localZone() }).filter(([, v]) => v !== undefined),
  );
  let body: BodyInit;
  const headers: Record<string, string> = { Accept: 'text/event-stream' };
  if (audio) {
    const form = new FormData();
    const ext = ['mp4', 'ogg', 'wav'].find((t) => audio.type.includes(t)) ?? 'webm';
    form.append('audio', audio, `talk.${ext}`);
    for (const [k, v] of Object.entries(clean)) {
      form.append(k, String(v));
    }
    body = form;
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(clean);
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${BASE}/talk`, {
    method: 'POST',
    headers,
    body,
    credentials: 'include',
    signal,
  });
  if (!res.ok || !res.body) {
    throw Object.assign(new Error(`talk failed: ${res.status}`), { status: res.status });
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
