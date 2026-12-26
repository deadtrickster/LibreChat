import type { TSocialMember, TSocialRelation, TSocialUser } from 'librechat-data-provider';

export const RELATIONS: TSocialRelation[] = ['family', 'friend', 'colleague', 'other'];

const RELATION_KEYS = {
  family: 'com_social_relation_family',
  friend: 'com_social_relation_friend',
  colleague: 'com_social_relation_colleague',
  // A key ending in `_other` reads as a plural form to locize, so the last relation is spelled out.
  other: 'com_social_relation_other_choice',
} as const satisfies Record<TSocialRelation, string>;

export const relationKey = (relation: TSocialRelation) => RELATION_KEYS[relation];

export const partyName = (party: TSocialUser | string | undefined): string => {
  if (party == null) {
    return '';
  }
  if (typeof party === 'string') {
    return party;
  }
  return party.name || party.username || party.userId;
};

/** People carry `userId`, personas `personaId`; the two never share a key. */
export const memberKey = (m: TSocialMember) => `${m.role}:${m.userId ?? m.personaId ?? ''}`;

export const memberName = (m: TSocialMember) =>
  m.name || m.username || m.userId || m.personaId || '';
