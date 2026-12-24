import type { Reminder } from '~/data-provider/Assistant';

export const RINGING = new Set(['firing', 'delivered']);
export const LIVE = new Set(['scheduled', 'snoozed', 'firing', 'delivered']);

/** "4:05" or "1:02:05" left until an instant. */
export function countdown(target: string | null, now: number): string {
  if (!target) {
    return '';
  }
  const total = Math.max(0, Math.round((new Date(target).getTime() - now) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** When it rings next: a snoozed reminder rings at the end of its snooze. */
export const dueAt = (r: Reminder): string | null =>
  r.state === 'snoozed' ? r.snoozeUntil : r.nextFireAt;

/** Chips above the composer: what rings now, running timers, the next reminder, missed ones. */
export function chipsOf(reminders: Reminder[]) {
  const ringing = reminders.filter((r) => RINGING.has(r.state));
  const timers = reminders
    .filter((r) => r.kind === 'timer' && (r.state === 'scheduled' || r.state === 'snoozed'))
    .sort((a, b) => String(dueAt(a)).localeCompare(String(dueAt(b))));
  const next = reminders
    .filter((r) => r.kind === 'reminder' && (r.state === 'scheduled' || r.state === 'snoozed'))
    .sort((a, b) => String(dueAt(a)).localeCompare(String(dueAt(b))))[0];
  const missed = reminders.filter((r) => r.state === 'missed');
  return { ringing, timers, next: next ?? null, missed };
}
