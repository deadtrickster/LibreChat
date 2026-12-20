import type { TSocialMember, TSocialRelation, TSocialUser } from 'librechat-data-provider';

export const RELATIONS: TSocialRelation[] = ['family', 'friend', 'colleague', 'other'];

export const relationKey = (relation: TSocialRelation) =>
  `com_social_relation_${relation}` as const;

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
