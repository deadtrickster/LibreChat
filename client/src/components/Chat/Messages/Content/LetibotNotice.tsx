import { useEffect } from 'react';
import { useSetAtom } from 'jotai';
import { cn } from '@librechat/client';
import { AlertTriangle, Info, XCircle } from 'lucide-react';
import type { LetibotNotice } from 'librechat-data-provider';
import { noticeKey, noticeLevel, noticeTitle } from '~/components/Letibot/notice';
import { letibotNoticeArrivedAtom } from '~/components/Letibot/state';

/** The icon and ink of each level; the ink is the level's status token. */
const LEVEL = {
  warn: { icon: AlertTriangle, ink: 'text-status-warning' },
  error: { icon: XCircle, ink: 'text-status-error' },
  info: { icon: Info, ink: 'text-status-info' },
} as const;

export type LetibotNoticeViewProps = {
  notice: LetibotNotice;
  /** The conversation the message is in: its banner looks again when a notice arrives. */
  conversationId?: string | null;
  /** The message is still streaming, so the notice is news: the banner is told. */
  arriving?: boolean;
};

/**
 * A notice in a message is one compact line: the level's icon in its status colour and the
 * sentence head-api wrote, cut to one line. The fence's JSON is never shown.
 */
export function LetibotNoticeView({
  notice,
  conversationId = null,
  arriving = false,
}: LetibotNoticeViewProps) {
  const { icon: Icon, ink } = LEVEL[noticeLevel(notice.level)];
  const announce = useSetAtom(letibotNoticeArrivedAtom);
  const key = noticeKey(notice);

  useEffect(() => {
    if (arriving && conversationId) {
      announce({ conversationId, at: Date.now() });
    }
  }, [arriving, conversationId, announce, key]);

  return (
    <div
      data-testid="letibot-notice"
      data-level={noticeLevel(notice.level)}
      data-kind={notice.kind || undefined}
      title={noticeTitle(notice)}
      className="not-prose my-1 flex w-full items-center gap-2 text-sm"
    >
      <Icon className={cn('size-4 shrink-0', ink)} aria-hidden="true" />
      <span className="text-text-primary min-w-0 flex-1 truncate">{notice.text}</span>
    </div>
  );
}
