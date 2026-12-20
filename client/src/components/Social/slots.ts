import type { ReactNode } from 'react';

/** Extra pickers in the invite dialog, such as personas, registered by the feature that owns them. */
export type InviteTab = {
  id: string;
  labelKey: string;
  render: (props: { conversationId: string; isOwner: boolean }) => ReactNode;
};

const inviteTabs: InviteTab[] = [];

export function registerInviteTab(tab: InviteTab) {
  const index = inviteTabs.findIndex((t) => t.id === tab.id);
  if (index >= 0) {
    inviteTabs[index] = tab;
    return;
  }
  inviteTabs.push(tab);
}

export const getInviteTabs = (): readonly InviteTab[] => inviteTabs;
