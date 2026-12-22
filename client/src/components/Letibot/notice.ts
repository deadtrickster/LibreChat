import { useEffect, useState } from 'react';
import type { LetibotNotice, LetibotNoticeLevel } from 'librechat-data-provider';

/** How long a notice has stood, as the banner says it: `2m`, `1h`, `3d`. */
export function sinceLabel(sinceMs: number, now = Date.now()): string {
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

/** What a notice is about and how long it has stood, for a tooltip. */
export function noticeTitle(notice: LetibotNotice, now = Date.now()): string {
  return [notice.kind, `since ${sinceLabel(notice.since_ms, now)}`, notice.model]
    .filter(Boolean)
    .join(' · ');
}

export const noticeLevel = (level: string): LetibotNoticeLevel =>
  level === 'warn' || level === 'error' ? level : 'info';

/** The same notice across polls has the same key, so a dismissed one stays hidden until a newer one. */
export function noticeKey(notice: LetibotNotice): string {
  return [noticeLevel(notice.level), notice.kind, notice.since_ms, notice.text].join('|');
}

/** `now`, advanced now and then so a relative time on screen stays true. */
export function useNoticeClock(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
