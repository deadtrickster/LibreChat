import { useId, useMemo } from 'react';
import * as Ariakit from '@ariakit/react';
import { PlusCircle } from 'lucide-react';
import { Button, TooltipAnchor } from '@librechat/client';
import type { ReactNode } from 'react';
import {
  useContactsQuery,
  useSocialGroupsQuery,
  useConversationMembersQuery,
  useAddConversationMemberMutation,
} from 'librechat-data-provider/react-query';
import ConversationPersonas from '~/components/Personas/ConversationPersonas';
import MemberAvatar from './MemberAvatar';
import { partyName } from './utils';
import { useAuthContext, useLocalize } from '~/hooks';

function Section({
  title,
  children,
  testId,
}: {
  title: string;
  children: ReactNode;
  testId: string;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-testid={testId} className="flex flex-col gap-1">
      <h3 id={id} className="text-text-secondary px-1 text-xs font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Contacts and groups of the social graph, invited with the same mutation as the invite dialog. */
function PeoplePicker({ conversationId }: { conversationId: string }) {
  const localize = useLocalize();
  const { data: contacts = [] } = useContactsQuery();
  const { data: groups = [] } = useSocialGroupsQuery();
  const { data: members = [] } = useConversationMembersQuery(conversationId);
  const add = useAddConversationMemberMutation();
  const memberIds = useMemo(() => new Set(members.map((m) => m.userId).filter(Boolean)), [members]);
  const candidates = contacts.filter((c) => !memberIds.has(c.userId));

  if (candidates.length === 0 && groups.length === 0) {
    return (
      <p className="text-text-secondary px-1 text-sm">
        {localize('com_social_no_contacts_to_invite')}
      </p>
    );
  }

  return (
    <ul className="flex max-h-48 flex-col overflow-y-auto">
      {candidates.map((c) => (
        <li key={c.userId} className="flex items-center gap-2 py-1">
          <MemberAvatar name={partyName(c)} />
          <span className="min-w-0 flex-1 truncate text-sm">{partyName(c)}</span>
          <Button
            size="compact"
            variant="outline"
            disabled={add.isLoading}
            aria-label={localize('com_social_invite_name', { name: partyName(c) })}
            onClick={() => add.mutate({ conversationId, userId: c.userId })}
          >
            {localize('com_social_invite')}
          </Button>
        </li>
      ))}
      {groups.map((g) => (
        <li key={g.groupId} className="flex items-center gap-2 py-1">
          <MemberAvatar name={g.name} />
          <span className="min-w-0 flex-1 truncate text-sm">{g.name}</span>
          <span className="text-text-secondary text-xs">
            {localize('com_social_group_size', { count: g.members.length })}
          </span>
          <Button
            size="compact"
            variant="outline"
            disabled={add.isLoading}
            aria-label={localize('com_social_invite_name', { name: g.name })}
            onClick={() => add.mutate({ conversationId, groupId: g.groupId })}
          >
            {localize('com_social_invite')}
          </Button>
        </li>
      ))}
      {add.isError && (
        <li role="alert" className="text-text-destructive px-1 text-sm">
          {localize('com_social_invite_error')}
        </li>
      )}
    </ul>
  );
}

/** "Add to chat": people of the social graph and the personas of this conversation. */
export default function AddToChat({ conversationId }: { conversationId: string }) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const popover = Ariakit.usePopoverStore({ placement: 'bottom-start' });
  const label = localize('com_ui_add_to_chat');
  const { data: members = [] } = useConversationMembersQuery(conversationId);
  /* A member of someone else's chat adds nobody; the persona floor is the owner's too. */
  const owner = members.find((m) => m.role === 'owner');
  const isOwner = owner == null || owner.userId === user?.id;

  return (
    <>
      <TooltipAnchor
        description={label}
        render={
          <Ariakit.PopoverDisclosure
            store={popover}
            aria-label={label}
            data-testid="add-to-chat-button"
            className="border-border-light bg-presentation text-text-primary hover:bg-surface-active-alt aria-expanded:bg-surface-active-alt rounded-theme-control relative inline-flex size-9 flex-shrink-0 items-center justify-center border transition-all ease-in-out"
          >
            <PlusCircle className="icon-sm" aria-hidden="true" />
          </Ariakit.PopoverDisclosure>
        }
      />
      <Ariakit.Popover
        store={popover}
        gutter={8}
        portal
        unmountOnHide
        aria-label={label}
        className="border-border-medium bg-surface-secondary text-text-primary rounded-theme-menu-panel z-[200] flex max-h-[min(36rem,calc(100dvh-5rem))] w-80 max-w-[calc(100vw-2rem)] flex-col border shadow-lg focus:outline-none"
      >
        <div className="flex items-center gap-1 px-3 pt-3 pb-2">
          <Ariakit.PopoverHeading className="flex-1 text-sm font-semibold">
            {label}
          </Ariakit.PopoverHeading>
          <Ariakit.PopoverDismiss
            aria-label={localize('com_ui_close')}
            className="text-text-secondary hover:bg-surface-hover focus-visible:ring-focus-control rounded-lg p-1 focus-visible:ring-2"
          >
            <span aria-hidden="true">×</span>
          </Ariakit.PopoverDismiss>
        </div>
        <div className="flex flex-col gap-4 overflow-y-auto px-3 pb-3">
          {isOwner && (
            <Section title={localize('com_social_people')} testId="add-to-chat-people">
              <PeoplePicker conversationId={conversationId} />
            </Section>
          )}
          <Section title={localize('com_ui_personas')} testId="add-to-chat-personas">
            <ConversationPersonas conversationId={conversationId} canManage={isOwner} />
          </Section>
        </div>
      </Ariakit.Popover>
    </>
  );
}
