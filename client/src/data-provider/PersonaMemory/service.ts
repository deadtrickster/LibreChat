import { request } from 'librechat-data-provider';

export type MemoryPerson = {
  id: string;
  kind: 'user' | 'persona' | 'third_party' | 'fact';
  name: string | null;
};

export type MemoryFact = {
  type: 'fact';
  id: string;
  text: string;
  kind: 'fact' | 'preference' | 'event' | 'relation' | 'belief';
  confidence: number;
  importance: number;
  createdAt: string;
  updatedAt: string;
  validFrom: string;
  validTo: string | null;
  expiredAt: string | null;
  /** The user whose message produced the fact; null when a persona's did. */
  owner?: string | null;
  /** `private:<user ids>` or `conv:<conversationId>`; null on facts written before scopes. */
  scope?: string | null;
  about: MemoryPerson[];
  saidBy: MemoryPerson[];
  source: { messageId: string; conversationId: string | null; at: string; snippet: string } | null;
};

export type MemoryGroup = { person: MemoryPerson | null; facts: MemoryFact[] };

const base = (personaId: string) => `/api/social/personas/${encodeURIComponent(personaId)}/memory`;

export const getPersonaMemory = (personaId: string): Promise<{ groups: MemoryGroup[] }> =>
  request.get(base(personaId));

export const deletePersonaMemoryFact = (
  personaId: string,
  factId: string,
): Promise<{ deleted: string }> =>
  request.delete(`${base(personaId)}/${encodeURIComponent(factId)}`);
