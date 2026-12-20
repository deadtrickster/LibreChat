import { memo, useRef, useState } from 'react';
import { useConversationMembersQuery } from 'librechat-data-provider/react-query';
import { useSocialEnabled } from '~/data-provider/Social';
import MemberAvatar from './MemberAvatar';
import { memberKey, memberName } from './utils';
import InviteDialog from './InviteDialog';
import { useLocalize } from '~/hooks';

const MAX_AVATARS = 4;

/** Who is in a shared conversation. Names show from `sm` up; phones get the avatars only. */
function MembersStrip({ conversationId }: { conversationId: string }) {
  const localize = useLocalize();
  const enabled = useSocialEnabled();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { data: members = [] } = useConversationMembersQuery(conversationId, {
    enabled: enabled && !!conversationId,
  });

  if (!enabled || members.length < 2) {
    return null;
  }

  const names = members.map(memberName);
  const shown = members.slice(0, MAX_AVATARS);
  const extra = members.length - shown.length;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid="social-members-strip"
        aria-label={localize('com_social_members_of', { names: names.join(', ') })}
        className="hover:bg-surface-hover flex h-9 max-w-[16rem] min-w-0 items-center gap-2 rounded-lg px-2"
        onClick={() => setOpen(true)}
      >
        <span className="flex shrink-0 -space-x-1.5 rtl:space-x-reverse">
          {shown.map((m) => (
            <MemberAvatar key={memberKey(m)} name={memberName(m)} role={m.role} />
          ))}
          {extra > 0 && (
            <span className="bg-surface-secondary text-text-secondary ring-surface-primary text-3xs flex size-6 items-center justify-center rounded-full ring-2">
              +{extra}
            </span>
          )}
        </span>
        <span aria-hidden="true" className="hidden truncate text-sm font-normal sm:inline">
          {shown.map(memberName).join(', ')}
        </span>
      </button>
      <InviteDialog
        conversationId={conversationId}
        open={open}
        onOpenChange={setOpen}
        triggerRef={buttonRef}
      />
    </>
  );
}

export default memo(MembersStrip);
