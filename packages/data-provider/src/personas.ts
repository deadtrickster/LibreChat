/* Personas: named identities with a home chat that take part in group conversations. */
import request from './request';
import { social } from './api-endpoints';

/** Voice names per language, or one voice for every language under `all`. */
export type TPersonaVoices = Partial<Record<'ru' | 'en' | 'de' | 'all', string>>;

export type TPersona = {
  personaId: string;
  owner: string;
  name: string;
  avatar: string | null;
  homeConversationId: string;
  endpoint: string;
  endpointType?: string | null;
  model: string | null;
  agentId: string | null;
  voices?: TPersonaVoices | null;
  /** Only returned to the owner */
  instructions?: string;
  createdAt?: string;
  updatedAt?: string;
  addedBy?: string;
  addedAt?: string;
};

export type TPersonaSpec = {
  name: string;
  avatar?: string | null;
  endpoint?: string;
  endpointType?: string | null;
  model?: string;
  agentId?: string | null;
  instructions?: string;
  voices?: TPersonaVoices | null;
};

export type TPersonaCreated = {
  personaId: string;
  homeConversationId: string;
  persona: TPersona;
};

export type TPersonaFloorSettings = {
  paused: boolean;
  /** Minimum urgency (0-1) a speak decision needs to take the floor */
  threshold: number;
  /** Persona turns allowed since the last human message */
  budget: number;
  cooldownMs: number;
  minDelayMs: number;
  maxDelayMs: number;
  decider: { endpoint: string; model: string } | null;
};

export const PersonaQueryKeys = {
  enabled: 'personasEnabled',
  personas: 'personas',
  persona: 'persona',
  conversationPersonas: 'conversationPersonas',
  floor: 'personaFloor',
} as const;

export const personasUrl = () => `${social()}/personas`;
export const personaUrl = (personaId: string) =>
  `${personasUrl()}/${encodeURIComponent(personaId)}`;
export const conversationPersonasUrl = (conversationId: string) =>
  `${personasUrl()}/conversations/${encodeURIComponent(conversationId)}/personas`;
export const conversationPersonaUrl = (conversationId: string, personaId: string) =>
  `${conversationPersonasUrl(conversationId)}/${encodeURIComponent(personaId)}`;
export const personaFloorUrl = (conversationId: string) =>
  `${personasUrl()}/conversations/${encodeURIComponent(conversationId)}/floor`;

export const getPersonasEnabled = (): Promise<{ enabled: boolean }> =>
  request.get(`${personasUrl()}/enabled`);
export const listPersonas = (): Promise<TPersona[]> => request.get(personasUrl());
export const getPersona = (personaId: string): Promise<TPersona> =>
  request.get(personaUrl(personaId));
export const createPersona = (spec: TPersonaSpec): Promise<TPersonaCreated> =>
  request.post(personasUrl(), spec);
export const updatePersona = (personaId: string, spec: Partial<TPersonaSpec>): Promise<TPersona> =>
  request.patch(personaUrl(personaId), spec);
export const deletePersona = (personaId: string): Promise<{ personaId: string }> =>
  request.delete(personaUrl(personaId));
export const getConversationPersonas = (conversationId: string): Promise<TPersona[]> =>
  request.get(conversationPersonasUrl(conversationId));
export const addConversationPersona = (
  conversationId: string,
  personaId: string,
): Promise<TPersona> => request.post(conversationPersonasUrl(conversationId), { personaId });
export const removeConversationPersona = (
  conversationId: string,
  personaId: string,
): Promise<{ personaId: string }> =>
  request.delete(conversationPersonaUrl(conversationId, personaId));
export const getPersonaFloor = (conversationId: string): Promise<TPersonaFloorSettings> =>
  request.get(personaFloorUrl(conversationId));
export const updatePersonaFloor = (
  conversationId: string,
  patch: Partial<TPersonaFloorSettings>,
): Promise<TPersonaFloorSettings> => request.patch(personaFloorUrl(conversationId), patch);
