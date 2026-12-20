/* Social graph: contacts, contact groups and conversation membership (`/api/social`). */

export type TSocialRelation = 'family' | 'friend' | 'colleague' | 'other';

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
