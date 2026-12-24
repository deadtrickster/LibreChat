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
