/* Social graph: contacts, contact groups and conversation membership (`/api/social`). */

import type { TFile } from './files';

export type TSocialRelation = 'family' | 'friend' | 'colleague' | 'other';

/** Who the AI answers in a shared chat: only when mentioned, or every message. */
export type TCollabReplies = 'mentions' | 'always';

/** The model selection shared by every participant of a shared chat. */
export type TCollabSelection = {
  endpoint?: string | null;
  endpointType?: string | null;
  model?: string | null;
  modelLabel?: string | null;
  agent_id?: string | null;
  assistant_id?: string | null;
  spec?: string | null;
  iconURL?: string | null;
  promptPrefix?: string | null;
};

export type TCollabSettings = {
  replies: TCollabReplies;
  selection: TCollabSelection;
};

export type TCollabSettingsPatch = Partial<TCollabSelection> & {
  replies?: TCollabReplies;
  /** Display name of the model, for the system line (falls back to `model`). */
  modelName?: string;
};

export type TCollabSettingsResponse = {
  settings: TCollabSettings;
  message?: Record<string, unknown> | null;
};

/** The chat after it moved onto the deployment's fallback: the selection it landed on, the row it
 *  wrote, and whether it was already there (nothing is written twice). */
export type TFallbackSwitchResponse = {
  selection: TCollabSelection;
  message?: Record<string, unknown> | null;
  unchanged: boolean;
};

export type TSocialUser = {
  userId: string;
  name?: string;
  username?: string;
};

export type TSocialContact = TSocialUser & {
  relation: TSocialRelation;
  /** ISO time the request was accepted */
  since: string;
};

export type TSocialIncomingRequest = {
  requestId: string;
  from: TSocialUser;
  relation: TSocialRelation;
  createdAt: string;
  /** Set when the request is to the guardian's child: the guardian answers it for the child. */
  forKid?: string;
};

export type TSocialOutgoingRequest = {
  requestId: string;
  to: TSocialUser;
  relation: TSocialRelation;
  createdAt: string;
};

export type TSocialContactRequests = {
  incoming: TSocialIncomingRequest[];
  outgoing: TSocialOutgoingRequest[];
};

/** `to` is an email address or a username */
export type TSocialContactRequestBody = {
  to: string;
  relation?: TSocialRelation;
};

export type TSocialContactRequestResponse = {
  requestId: string;
};

export type TSocialRespondRequestBody = {
  accept: boolean;
};

export type TSocialGroup = {
  groupId: string;
  name: string;
  members: string[];
};

export type TSocialCreateGroupResponse = {
  groupId: string;
};

export type TSocialMemberRole = 'owner' | 'member' | 'persona';

/** A person (`userId`) or a persona (`personaId`, role `persona`) in a conversation */
export type TSocialMember = {
  userId?: string;
  personaId?: string;
  name?: string;
  username?: string;
  role: TSocialMemberRole;
};

export type TSocialAddMemberBody = { userId: string } | { groupId: string };

export type TSocialAddMemberResponse = {
  added: string[];
};

export type TSocialSharedConversation = {
  conversationId: string;
  title?: string | null;
  owner: string;
  updatedAt?: string | null;
};

export type TSocialEnabled = {
  enabled: boolean;
};

export type TSocialOk = {
  ok: true;
};

/** A `@name` resolved to a contact who could not be invited, or a failed invite. */
export type TSocialInviteNotice = {
  code: 'only_owner_can_invite' | 'invite_failed';
  userId?: string;
  name?: string;
};

export type TSocialConversationMessageBody = {
  text: string;
  /** Uploaded first through the files API; the server attaches only the sender's own. */
  files?: Partial<TFile>[];
  messageId?: string;
  parentMessageId?: string;
};

/** The saved human message, who a typed mention brought in, and what it could not do. */
export type TSocialConversationMessageResponse = {
  message: Record<string, unknown>;
  invited: string[];
  notices: TSocialInviteNotice[];
};
