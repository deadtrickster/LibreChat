import { useEffect, useState } from 'react';
import type { NoticeLevel, NoticePayload } from 'librechat-data-provider';

/** A level the writer did not name reads as info: a notice never invents an alarm it was not given. */
export const noticeLevel = (level?: string): NoticeLevel =>
  level === 'warn' || level === 'error' ? level : 'info';

/** A start below this is an age or a zero read as a stamp, never a time a notice stood since. */
const SINCE_FLOOR_MS = 1_000_000_000_000;

/** Whether a notice's start is a time worth saying "since" about. */
export const knownSince = (sinceMs?: number): sinceMs is number =>
  sinceMs != null && Number.isFinite(sinceMs) && sinceMs >= SINCE_FLOOR_MS;

/** How long a notice has stood, as the pinned one says it: `2m`, `1h`, `3d`. */
export function sinceLabel(sinceMs: number, now: number = Date.now()): string {
  const minutes = Math.floor(Math.max(0, now - sinceMs) / 60_000);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  return `${Math.floor(hours / 24)}d`;
}

/** What a notice is about, how long it has stood and which model it names, for a tooltip. */
export function noticeTitle(notice: NoticePayload, now: number = Date.now()): string {
  return [
    notice.kind,
    knownSince(notice.sinceMs) ? `since ${sinceLabel(notice.sinceMs, now)}` : '',
    notice.model,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The same notice across polls has the same key, so a dismissed one stays hidden until a newer one.
 * The start is kept to the minute: a start counted back from an age moves by the poll's latency.
 */
export function noticeKey(notice: NoticePayload): string {
  const minute = notice.sinceMs != null ? Math.round(notice.sinceMs / 60_000) : 0;
  return [noticeLevel(notice.level), notice.kind ?? '', minute, notice.text].join('|');
}

/** `now`, advanced now and then so a relative time on screen stays true. */
export function useNoticeClock(intervalMs: number = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
