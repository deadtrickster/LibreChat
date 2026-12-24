import { fmt } from './strings';
import type { Strings } from './strings';
import type { Reminder, TvMessage } from './api';
import type { Turn } from './useVoice';

/*
 * Answers are drawn as plain paragraphs: links become their words and pictures their alt text,
 * so nothing on a shared screen leads off the page.
 */
export function plainParagraphs(markdown: string): string[] {
  const text = String(markdown || '')
    .replace(/```[a-z0-9_-]*\n?/gi, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/^#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '• ')
    .replace(/^[ \t]*>[ \t]?/gm, '');
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function ago(iso: string | null | undefined, now: number, s: Strings): string {
  if (!iso) {
    return '';
  }
  const min = Math.floor((now - new Date(iso).getTime()) / 60000);
  if (!(min >= 1)) {
    return s.justNow;
  }
  if (min < 60) {
    return fmt(s.minAgo, { n: min });
  }
  if (min < 48 * 60) {
    return fmt(s.hAgo, { n: Math.floor(min / 60) });
  }
  return fmt(s.daysAgo, { n: Math.floor(min / 1440) });
}

export function timeOf(iso: string, lang: string): string {
  try {
    return new Date(iso).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso.slice(11, 16);
  }
}

/** "in 4 min" within the hour, else the clock time with the weekday when not today. */
export function when(
  iso: string | null | undefined,
  now: number,
  lang: string,
  s: Strings,
): string {
  if (!iso) {
    return '';
  }
  const at = new Date(iso);
  const min = Math.round((at.getTime() - now) / 60000);
  if (min >= 0 && min < 60) {
    return fmt(s.inMin, { n: Math.max(1, min) });
  }
  const sameDay = new Date(now).toDateString() === at.toDateString();
  if (sameDay) {
    return timeOf(iso, lang);
  }
  try {
    return at.toLocaleString(lang, {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

const ACTIVE = ['scheduled', 'snoozed', 'firing', 'delivered'];

export const isActive = (r: Reminder) => ACTIVE.indexOf(r.state) >= 0;
export const isRinging = (r: Reminder) => r.state === 'firing' || r.state === 'delivered';

/** Ringing first, then by the next time it fires. */
export function sortReminders(list: Reminder[]): Reminder[] {
  return list.filter(isActive).sort((a, b) => {
    const ra = isRinging(a) ? 0 : 1;
    const rb = isRinging(b) ? 0 : 1;
    if (ra !== rb) {
      return ra - rb;
    }
    const ta = a.nextFireAt ? new Date(a.nextFireAt).getTime() : Infinity;
    const tb = b.nextFireAt ? new Date(b.nextFireAt).getTime() : Infinity;
    return ta - tb;
  });
}

export function nextReminder(list: Reminder[]): Reminder | null {
  const upcoming = sortReminders(list).filter((r) => !isRinging(r) && r.nextFireAt);
  return upcoming.length ? upcoming[0] : null;
}

export type RecentTopic = { id: string; label: string; lastAt: string | null; turn: Turn };

/** Topics of the pinned chat, newest first, single-shot runs left out. */
export function recentTopics(messages: TvMessage[], limit = 8): RecentTopic[] {
  const sorted = messages.slice().sort((a, b) => {
    const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return ta - tb;
  });
  const byId: Record<string, RecentTopic> = {};
  const order: string[] = [];
  let lastTopic: string | null = null;
  sorted.forEach((m) => {
    const meta = m.metadata && m.metadata.assistant;
    const c = meta && meta.context;
    let id: string | null = null;
    if (m.isCreatedByUser) {
      id = c && c.id && !c.singleShot ? c.id : null;
      lastTopic = id;
    } else {
      /* Answers carry no context of their own: they belong to the ask before them. */
      if (!c || !c.id) {
        id = lastTopic;
      } else {
        id = c.singleShot ? null : c.id;
      }
    }
    if (!id) {
      return;
    }
    let t = byId[id];
    if (!t) {
      t = {
        id,
        label: '',
        lastAt: null,
        turn: { transcript: '', answer: '', tier: null, actions: [] },
      };
      byId[id] = t;
    }
    if (!t.label && c && c.label) {
      t.label = c.label;
    }
    t.lastAt = m.createdAt || t.lastAt;
    if (m.isCreatedByUser) {
      t.turn = { transcript: m.text, answer: '', tier: null, actions: [] };
    } else {
      t.turn = { ...t.turn, answer: m.text };
    }
    const at = order.indexOf(id);
    if (at >= 0) {
      order.splice(at, 1);
    }
    order.push(id);
  });
  return order
    .reverse()
    .slice(0, limit)
    .map((id) => {
      const t = byId[id];
      return { ...t, label: t.label || t.turn.transcript.slice(0, 48) };
    });
}
