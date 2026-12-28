/**
 * The parts a letibot reply is made of besides its tool rows: the api maps the head's fences into
 * them, old messages on read and live turns as they stream, so nothing here reads a fence.
 */
import { useContext, useEffect } from 'react';
import { useSetAtom } from 'jotai';
import { ChatContext, useMessageContext } from '@librechat/chat/react';
import { AttachmentGroup, noticeKey } from '@librechat/chat/components';
import { LETIBOT_ENDPOINT, LETIBOT_TURN_CONTINUES } from 'librechat-data-provider';
import type { ChangedFile, NoticePayload, TAttachment } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import FileChangesSummary from './Parts/FileChangesSummary';
import LetibotNotice from './Parts/LetibotNotice';
import { letibotNoticeArrivedAtom } from '~/components/Letibot/state';
import LetibotReplyRecovery from '~/components/Letibot/ReplyRecovery';

function useIsLetibotChat(): boolean {
  const chat = useContext(ChatContext);
  return (chat?.conversation?.endpoint as string | undefined) === LETIBOT_ENDPOINT;
}

/**
 * A letibot reply's prose. The message is a shrink-to-fit item of a flex column: bounded to the
 * column, a long unbroken line cuts instead of widening the column past the viewport.
 */
export function LetibotText({
  isLast,
  letibot,
  children,
}: {
  isLast?: boolean;
  /** The message's own endpoint says it is a letibot reply, whatever chat draws it. */
  letibot?: boolean;
  children: ReactNode;
}) {
  const chat = useIsLetibotChat();
  if (!(letibot === true || chat)) {
    return <>{children}</>;
  }
  return (
    <div
      data-testid="letibot-message"
      className="max-w-full min-w-0"
      data-latest={isLast ? 'true' : undefined}
    >
      {children}
    </div>
  );
}

/**
 * A notice where it arrived. One arriving mid-turn is news the banner above the composer has not
 * read yet; a turn that went on past its stream offers the rest of it.
 */
export function LetibotNoticePart({
  notice,
  isSubmitting,
}: {
  notice: NoticePayload;
  isSubmitting: boolean;
}) {
  const message = useMessageContext();
  const letibot = useIsLetibotChat();
  const announce = useSetAtom(letibotNoticeArrivedAtom);
  const key = noticeKey(notice);
  const conversationId = message.conversationId;
  useEffect(() => {
    if (isSubmitting && conversationId) {
      announce({ conversationId, at: Date.now() });
    }
  }, [isSubmitting, key, conversationId, announce]);
  return (
    <>
      {/* A session's notes keep the TUI's tight line spacing; a native run notice its gap. */}
      <LetibotNotice {...notice} placement="inline" className={letibot ? undefined : 'my-2'} />
      {!isSubmitting && notice.kind === LETIBOT_TURN_CONTINUES && <LetibotReplyRecovery />}
    </>
  );
}

/** The files a turn changed, listed where the list arrived. */
export function LetibotFilesPart({ files }: { files: ChangedFile[] }) {
  return <FileChangesSummary rows={files} />;
}

/** Media a call produced, drawn by the shared attachments, spaced as a native tool's are. */
export function LetibotMediaPart({ media }: { media: TAttachment[] }) {
  if (media.length === 0) {
    return null;
  }
  return (
    <div
      data-testid="letibot-tool-media"
      data-card=""
      className="not-prose mt-2 max-w-full min-w-0"
    >
      <AttachmentGroup attachments={media} />
    </div>
  );
}
