import { useId, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Radio,
  Button,
  Spinner,
  OGDialog,
  OGDialogTitle,
  OGDialogHeader,
  OGDialogContent,
} from '@librechat/client';
import {
  useContactsQuery,
  useSocialGroupsQuery,
  useLeaveConversationMutation,
  useConversationMembersQuery,
  useAddConversationMemberMutation,
  useRemoveConversationMemberMutation,
} from 'librechat-data-provider/react-query';
import type { TSocialMember } from 'librechat-data-provider';
import type { RefObject } from 'react';
import type { TranslationKeys } from '~/hooks';
import { memberKey, memberName, partyName } from './utils';
import { useAuthContext, useLocalize } from '~/hooks';
import AiRepliesSwitch from './AiRepliesSwitch';
import MemberAvatar from './MemberAvatar';
import { getInviteTabs } from './slots';

type Props = {
  conversationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef?: RefObject<HTMLButtonElement>;
};

function PickRow({
  name,
  hint,
  disabled,
  onInvite,
}: {
  name: string;
  hint?: string;
  disabled: boolean;
  onInvite: () => void;
}) {
  const localize = useLocalize();
  return (
    <li className="flex items-center gap-2 py-1">
      <MemberAvatar name={name} />
      <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
      {hint && <span className="text-text-secondary text-xs">{hint}</span>}
      <Button
        size="compact"
        variant="outline"
        disabled={disabled}
        aria-label={localize('com_social_invite_name', { name })}
        onClick={onInvite}
      >
        {localize('com_social_invite')}
      </Button>
    </li>
  );
}

function Members({
  conversationId,
  members,
  isOwner,
  onLeft,
}: {
  conversationId: string;
  members: TSocialMember[];
  isOwner: boolean;
  onLeft: () => void;
}) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const remove = useRemoveConversationMemberMutation();
  const leave = useLeaveConversationMutation();

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-1" aria-label={localize('com_social_members')}>
        {members.map((m) => {
          const name = memberName(m);
          const persona = m.role === 'persona';
          const userId = m.role === 'member' ? m.userId : undefined;
          const canRemove = isOwner && userId != null;
          return (
            <li key={memberKey(m)} className="flex items-center gap-2 py-1">
              <MemberAvatar name={name} role={m.role} />
              <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
              {m.role === 'owner' && (
                <span className="text-text-secondary text-xs">{localize('com_social_owner')}</span>
              )}
              {persona && (
                <span className="text-text-secondary text-xs">
                  {localize('com_social_persona')}
                </span>
              )}
              {canRemove && (
                <Button
                  size="compact"
                  variant="ghost"
                  disabled={remove.isLoading}
                  aria-label={localize('com_social_remove_member', { name })}
                  onClick={() => userId && remove.mutate({ conversationId, userId })}
                >
                  {localize('com_ui_remove')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {!isOwner && members.some((m) => m.userId === user?.id) && (
        <Button
          variant="destructive-soft"
          className="self-start"
          disabled={leave.isLoading}
          onClick={() => leave.mutate(conversationId, { onSuccess: onLeft })}
        >
          {localize('com_social_leave')}
        </Button>
      )}
      {(remove.isError || leave.isError) && (
        <p role="alert" className="text-text-destructive text-sm">
          {localize('com_social_error')}
        </p>
      )}
    </div>
  );
}

function Pickers({
  conversationId,
  members,
  isOwner,
}: {
  conversationId: string;
  members: TSocialMember[];
  isOwner: boolean;
}) {
  const localize = useLocalize();
  const { data: contacts = [] } = useContactsQuery();
  const { data: groups = [] } = useSocialGroupsQuery();
  const add = useAddConversationMemberMutation();
  const memberIds = useMemo(() => new Set(members.map((m) => m.userId).filter(Boolean)), [members]);
  const candidates = contacts.filter((c) => !memberIds.has(c.userId));
  const extraTabs = getInviteTabs();
  const [view, setView] = useState('contacts');
  const labelId = useId();

  const views = [
    { value: 'contacts', label: localize('com_social_contacts') },
    { value: 'groups', label: localize('com_social_groups') },
    ...extraTabs.map((tab) => ({
      value: tab.id,
      label: localize(tab.labelKey as TranslationKeys),
    })),
  ];
  const extra = extraTabs.find((tab) => tab.id === view);

  return (
    <div className="flex flex-col gap-2">
      <span id={labelId} className="sr-only">
        {localize('com_social_invite_from')}
      </span>
      <Radio
        wrap
        size="sm"
        options={views}
        value={view}
        onChange={setView}
        className="self-start"
        aria-labelledby={labelId}
      />
      {view === 'contacts' &&
        (candidates.length === 0 ? (
          <p className="text-text-secondary text-sm">
            {localize('com_social_no_contacts_to_invite')}
          </p>
        ) : (
          <ul className="flex max-h-56 flex-col overflow-y-auto">
            {candidates.map((c) => (
              <PickRow
                key={c.userId}
                name={partyName(c)}
                disabled={add.isLoading}
                onInvite={() => add.mutate({ conversationId, userId: c.userId })}
              />
            ))}
          </ul>
        ))}
      {view === 'groups' &&
        (groups.length === 0 ? (
          <p className="text-text-secondary text-sm">{localize('com_social_no_groups')}</p>
        ) : (
          <ul className="flex max-h-56 flex-col overflow-y-auto">
            {groups.map((g) => (
              <PickRow
                key={g.groupId}
                name={g.name}
                hint={localize('com_social_group_size', { count: g.members.length })}
                disabled={add.isLoading}
                onInvite={() => add.mutate({ conversationId, groupId: g.groupId })}
              />
            ))}
          </ul>
        ))}
      {extra?.render({ conversationId, isOwner })}
      {add.isError && (
        <p role="alert" className="text-text-destructive text-sm">
          {localize('com_social_invite_error')}
        </p>
      )}
    </div>
  );
}

function InviteContent({ conversationId, onOpenChange }: Omit<Props, 'open' | 'triggerRef'>) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const { data: members = [], isLoading } = useConversationMembersQuery(conversationId);
  const owner = members.find((m) => m.role === 'owner');
  /* A conversation nobody was invited to yet lists no members; only its owner can reach this. */
  const isOwner = owner == null ? true : owner.userId === user?.id;

  return (
    <OGDialogContent className="w-11/12 max-w-md" aria-describedby={undefined}>
      <OGDialogHeader>
        <OGDialogTitle>{localize('com_social_invite_title')}</OGDialogTitle>
      </OGDialogHeader>
      {isLoading ? (
        <Spinner className="m-auto" />
      ) : (
        <div className="flex flex-col gap-4">
          {isOwner && (
            <Pickers conversationId={conversationId} members={members} isOwner={isOwner} />
          )}
          {members.length > 0 && (
            <Members
              conversationId={conversationId}
              members={members}
              isOwner={isOwner}
              onLeft={() => {
                onOpenChange(false);
                navigate('/c/new', { replace: true });
              }}
            />
          )}
          <AiRepliesSwitch />
        </div>
      )}
    </OGDialogContent>
  );
}

export default function InviteDialog({ conversationId, open, onOpenChange, triggerRef }: Props) {
  return (
    <OGDialog open={open} onOpenChange={onOpenChange} triggerRef={triggerRef}>
      {open && <InviteContent conversationId={conversationId} onOpenChange={onOpenChange} />}
    </OGDialog>
  );
}
