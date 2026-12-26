/* Personas: named identities with a home chat that take part in group conversations. */
import type * as so from './types/social';
import { social, socialConversationMessages } from './api-endpoints';
import request from './request';

/** Voice names per language, or one voice for every language under `all`. */
export type TPersonaVoices = Partial<Record<'ru' | 'en' | 'de' | 'all', string>>;

export type TPersona = {
  personaId: string;
  owner: string;
  /** Display name, as people see it: may have spaces ("Mister Darwin Strix"). */
  name: string;
  /** One token used for @mentions and the @ popup ("Darwin"); derived from `name` when absent. */
  handle?: string;
  /** Names it answers to in text and voice, any script; derived from `handle` when absent. */
  aliases?: string[];
  avatar: string | null;
  homeConversationId: string;
  endpoint: string;
  endpointType?: string | null;
  model: string | null;
  agentId: string | null;
  /** Model for replies when the persona is addressed directly; null uses its own */
  fast?: TPersonaFastModel | null;
  voices?: TPersonaVoices | null;
  /** Only returned to the owner */
  instructions?: string;
  createdAt?: string;
  updatedAt?: string;
  addedBy?: string;
  addedAt?: string;
};

export type TPersonaFastModel = { endpoint: string; model: string; endpointType?: string | null };

export type TPersonaSpec = {
  name: string;
  handle?: string;
  aliases?: string[];
  avatar?: string | null;
  endpoint?: string;
  endpointType?: string | null;
  model?: string;
  agentId?: string | null;
  fast?: TPersonaFastModel | null;
  instructions?: string;
  voices?: TPersonaVoices | null;
};

export type TPersonaPost = {
  text: string;
  messageId?: string;
  parentMessageId?: string;
  /** The persona this message answers, e.g. a card it posted */
  addressedPersonaId?: string;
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
export const conversationPersonaMessagesUrl = (conversationId: string) =>
  `${personasUrl()}/conversations/${encodeURIComponent(conversationId)}/messages`;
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
/** A human message for the personas of a conversation: saved, no model turn of its own. */
export const postPersonaMessage = (
  conversationId: string,
  post: TPersonaPost,
): Promise<{ message: Record<string, unknown> }> =>
  request.post(conversationPersonaMessagesUrl(conversationId), post);
export const getPersonaFloor = (conversationId: string): Promise<TPersonaFloorSettings> =>
  request.get(personaFloorUrl(conversationId));
export const updatePersonaFloor = (
  conversationId: string,
  patch: Partial<TPersonaFloorSettings>,
): Promise<TPersonaFloorSettings> => request.patch(personaFloorUrl(conversationId), patch);

/** A human message for the people of a shared conversation: saved and published, no AI turn. */
export const postConversationMessage = (
  conversationId: string,
  post: so.TSocialConversationMessageBody,
): Promise<so.TSocialConversationMessageResponse> =>
  request.post(socialConversationMessages(conversationId), post);

/* Direct address: who a human message speaks to. Shared by the server floor and the composer. */

export type TPersonaAddressReason = 'mention' | 'name' | 'home' | 'only';
type AddressablePersona = {
  personaId: string;
  name: string;
  handle?: string;
  aliases?: string[];
  homeConversationId?: string;
};

const LAT_TO_CYR: Array<[string, string]> = [
  ['shch', 'щ'],
  ['sch', 'ш'],
  ['zh', 'ж'],
  ['kh', 'х'],
  ['ts', 'ц'],
  ['ch', 'ч'],
  ['sh', 'ш'],
  ['ya', 'я'],
  ['yu', 'ю'],
  ['yo', 'ё'],
  ['ph', 'ф'],
  ['th', 'т'],
  ['a', 'а'],
  ['b', 'б'],
  ['c', 'к'],
  ['d', 'д'],
  ['e', 'е'],
  ['f', 'ф'],
  ['g', 'г'],
  ['h', 'х'],
  ['i', 'и'],
  ['j', 'дж'],
  ['k', 'к'],
  ['l', 'л'],
  ['m', 'м'],
  ['n', 'н'],
  ['o', 'о'],
  ['p', 'п'],
  ['q', 'к'],
  ['r', 'р'],
  ['s', 'с'],
  ['t', 'т'],
  ['u', 'у'],
  ['v', 'в'],
  ['w', 'в'],
  ['x', 'кс'],
  ['y', 'и'],
  ['z', 'з'],
];

const CYR_TO_LAT: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'yo',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

const isCyrillic = (s: string) => /\p{Script=Cyrillic}/u.test(s);

function latinToCyrillic(name: string): string {
  let out = '';
  let i = 0;
  while (i < name.length) {
    const hit = LAT_TO_CYR.find(([lat]) => name.startsWith(lat, i));
    if (hit) {
      out += hit[1];
      i += hit[0].length;
    } else {
      out += name[i];
      i += 1;
    }
  }
  return out;
}

/** The persona's name as people write or dictate it: itself and its Latin or Cyrillic form. */
export function personaNameForms(name: string): string[] {
  const base = name.trim().toLowerCase();
  let other = '';
  if (isCyrillic(base)) {
    other = [...base].map((ch) => CYR_TO_LAT[ch] ?? ch).join('');
  } else if (/^[a-z]+$/.test(base)) {
    other = latinToCyrillic(base);
  }
  return [...new Set([base, other].filter(Boolean))];
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A Cyrillic name with its case endings and the short vocative ("Вег"). */
function cyrillicPattern(name: string): string {
  const e = (s: string) => escapeRegExp(s).replace(/е/g, '[её]');
  const last = name[name.length - 1];
  if (last === 'а' || last === 'я') {
    return `${e(name.slice(0, -1))}(?:а|я|ы|и|е|у|ю|ой|ей|ою|ею)?`;
  }
  if (last === 'й' || last === 'ь') {
    return `${e(name.slice(0, -1))}(?:${last}|я|ю|ем|е|и)`;
  }
  return `${e(name)}(?:а|у|ом|е|ы|и|ой)?`;
}

function namePattern(name: string): string {
  return personaNameForms(name)
    .map((form) => (isCyrillic(form) ? cyrillicPattern(form) : escapeRegExp(form)))
    .join('|');
}

const GREETING =
  '(?:hey|hi|hello|ok|okay|yo|hallo|hej|na|servus|эй|привет|слушай|скажи|ну|алло|а|ой|доброе утро|добрый день|спокойной ночи)';
const END = '(?=[\\s,!:.?;\\-—]|$)';

function nameMatchIndex(text: string, persona: AddressablePersona): number {
  const name = namePattern(persona.name);
  const start = new RegExp(`^\\s*(?:${GREETING}[\\s,!]+)?(?:${name})${END}`, 'iu');
  if (start.test(text)) {
    return text.search(new RegExp(`(?:${name})`, 'iu'));
  }
  const closing = new RegExp(`,\\s*(?:${name})\\s*[?!.…]*\\s*$`, 'iu');
  const m = closing.exec(text);
  return m ? m.index : -1;
}

function mentionIndex(text: string, persona: AddressablePersona): number {
  const re = new RegExp(
    `(^|[^\\p{L}\\p{N}_])@${escapeRegExp(persona.name)}(?![\\p{L}\\p{N}_])`,
    'iu',
  );
  const m = re.exec(text);
  return m ? m.index + m[1].length : -1;
}

const QUESTION_WORDS =
  /^(?:what|how|where|when|why|who|whom|which|whose|can|could|would|will|is|are|do|does|did|should|may|tell me|что|чего|как|где|куда|откуда|когда|почему|зачем|кто|какой|какая|какое|какие|сколько|можно|расскажи|скажи|ли|was|wie|wo|wohin|woher|wann|warum|wieso|weshalb|wer|wen|wem|welche|welcher|welches|kannst|kann|ist|sind|hast|gibt|erzähl)(?![\p{L}])/iu;

export function isQuestion(text: string): boolean {
  const t = (text ?? '').trim();
  return t.endsWith('?') || QUESTION_WORDS.test(t);
}

/** The labels a persona answers to: its handle and aliases, or just its name without them. */
export function personaAddressLabels(persona: {
  name?: string | null;
  handle?: string | null;
  aliases?: string[] | null;
}): string[] {
  const name = typeof persona.name === 'string' ? persona.name.trim() : '';
  const explicit = [
    typeof persona.handle === 'string' ? persona.handle.trim() : '',
    ...(Array.isArray(persona.aliases) ? persona.aliases : []).map((alias) =>
      typeof alias === 'string' ? alias.trim() : '',
    ),
  ].filter(Boolean);
  if (explicit.length === 0) {
    return name ? [name] : [];
  }
  return [...new Set([...explicit, name].filter(Boolean))];
}

/**
 * The persona a human message speaks to, or null: an @mention, a handle or alias at the start or
 * closing the message (Latin or Cyrillic, Russian cases), its home chat, or a question when it is
 * the only persona present. The earliest named persona wins.
 */
export function addressedPersona<P extends AddressablePersona>(
  text: string,
  personas: P[],
  { conversationId }: { conversationId?: string | null } = {},
): { persona: P; reason: TPersonaAddressReason } | null {
  const body = typeof text === 'string' ? text : '';
  let best: { persona: P; reason: TPersonaAddressReason; at: number } | null = null;
  for (const persona of personas) {
    const labels = personaAddressLabels(persona).map((label) => ({ ...persona, name: label }));
    for (const label of labels) {
      for (const [reason, at] of [
        ['mention', mentionIndex(body, label)],
        ['name', nameMatchIndex(body, label)],
      ] as Array<[TPersonaAddressReason, number]>) {
        if (at >= 0 && (best == null || at < best.at)) {
          best = { persona, reason, at };
        }
      }
    }
  }
  if (best) {
    return { persona: best.persona, reason: best.reason };
  }
  const home = conversationId
    ? personas.find((p) => p.homeConversationId === conversationId)
    : undefined;
  if (home) {
    return { persona: home, reason: 'home' };
  }
  if (personas.length === 1 && isQuestion(body)) {
    return { persona: personas[0], reason: 'only' };
  }
  return null;
}

/* Typed @mentions: who a message names, shared by the social route and the composer. */

export type TMentionCandidate = {
  name?: string | null;
  username?: string | null;
  handle?: string | null;
  aliases?: string[] | null;
};

export type TResolvedMentions<P, S> = {
  /** People named by an `@` mention, in the order they appear */
  people: P[];
  /** Personas named by an `@` mention, in the order they appear */
  personas: S[];
  /** `@` fragments in the text that named nobody offered */
  unresolved: string[];
};

const MENTION_TOKEN = /@[\p{L}\p{N}][\p{L}\p{N}_.-]*/gu;

/** Where `@label` appears as a whole mention, as [start, end) over the `@name` itself. */
function mentionSpans(text: string, label: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  if (!label) {
    return spans;
  }
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_])@${escapeRegExp(label)}(?![\\p{L}\\p{N}_])`, 'giu');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index + m[1].length;
    spans.push([start, start + label.length + 1]);
  }
  return spans;
}

/**
 * Splits a message's `@name` mentions into the people and personas they name and the `@`
 * fragments that name nobody. Names match on `name` or `username`, case-insensitively
 * (Cyrillic included); the longest name wins, so `@Ann` inside `@Anna` resolves to nobody.
 */
export function resolveMentions<P extends TMentionCandidate, S extends TMentionCandidate>(
  text: string,
  { people = [], personas = [] }: { people?: P[]; personas?: S[] } = {},
): TResolvedMentions<P, S> {
  const body = typeof text === 'string' ? text : '';
  const labels: Array<{ kind: 'person' | 'persona'; index: number; label: string }> = [];
  people.forEach((person, index) => {
    for (const label of [person.name, person.username]) {
      if (typeof label === 'string' && label.trim() !== '') {
        labels.push({ kind: 'person', index, label: label.trim() });
      }
    }
  });
  personas.forEach((persona, index) => {
    for (const label of [
      persona.name,
      persona.username,
      persona.handle,
      ...(Array.isArray(persona.aliases) ? persona.aliases : []),
    ]) {
      if (typeof label === 'string' && label.trim() !== '') {
        labels.push({ kind: 'persona', index, label: label.trim() });
      }
    }
  });
  labels.sort(
    (a, b) =>
      b.label.length - a.label.length ||
      Number(b.kind === 'persona') - Number(a.kind === 'persona'),
  );
  const taken: Array<[number, number]> = [];
  const claimed: Array<{ kind: 'person' | 'persona'; index: number; at: number }> = [];
  for (const { kind, index, label } of labels) {
    for (const [start, end] of mentionSpans(body, label)) {
      if (taken.some(([s, e]) => start < e && end > s)) {
        continue;
      }
      taken.push([start, end]);
      claimed.push({ kind, index, at: start });
    }
  }
  claimed.sort((a, b) => a.at - b.at);
  const resolved: TResolvedMentions<P, S> = { people: [], personas: [], unresolved: [] };
  const seenPeople = new Set<number>();
  const seenPersonas = new Set<number>();
  for (const { kind, index } of claimed) {
    if (kind === 'person' && !seenPeople.has(index)) {
      seenPeople.add(index);
      resolved.people.push(people[index]);
    } else if (kind === 'persona' && !seenPersonas.has(index)) {
      seenPersonas.add(index);
      resolved.personas.push(personas[index]);
    }
  }
  MENTION_TOKEN.lastIndex = 0;
  let token: RegExpExecArray | null;
  while ((token = MENTION_TOKEN.exec(body)) !== null) {
    const at = token.index;
    /** An `@` inside a word or an address (`x@host`) names nobody. */
    if (at > 0 && /[\p{L}\p{N}_]/u.test(body[at - 1])) {
      continue;
    }
    if (!taken.some(([s, e]) => at >= s && at < e)) {
      resolved.unresolved.push(token[0]);
    }
  }
  return resolved;
}

/* The chat's own model as an addressee: @bot, @ai, @бот, @<model label>, or "Bot, ..." spoken. */

export type TBotAddress = { reason: 'mention' | 'name' };

/** Spoken or typed names the chat's model answers to. */
export const BOT_ADDRESS_NAMES = ['Bot', 'AI'] as const;

/**
 * Whether the message addresses the chat's own model (not a persona): an explicit @bot, @ai,
 * @бот or @<model label> anywhere, or a spoken name at the start or closing the text.
 */
export function addressedBot(
  text: string,
  { modelLabel }: { modelLabel?: string | null } = {},
): TBotAddress | null {
  const body = typeof text === 'string' ? text : '';
  if (!body.trim()) {
    return null;
  }
  const label = typeof modelLabel === 'string' ? modelLabel.trim() : '';
  for (const name of [...BOT_ADDRESS_NAMES, 'бот', label]) {
    if (!name) {
      continue;
    }
    const re = new RegExp(`(^|[^\\p{L}\\p{N}_])@${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'iu');
    if (re.test(body)) {
      return { reason: 'mention' };
    }
  }
  const names = [...BOT_ADDRESS_NAMES, ...(label ? [label] : [])];
  const hit = addressedPersona(
    body,
    names.map((name) => ({ personaId: 'bot', name })),
    {},
  );
  return hit && (hit.reason === 'mention' || hit.reason === 'name') ? { reason: hit.reason } : null;
}

export type TPersonaLanguage = 'ru' | 'en' | 'de';

const DE_WORDS = new Set(
  'ich du er sie wir ihr nicht ist sind und oder was wie warum wieso wo wer wann bitte kannst kann mir mich dich dir ein eine einen der die das den dem des hast habe gibt heute ja nein danke hallo viele hat auch noch mit für über erzähl spät'.split(
    ' ',
  ),
);
const EN_WORDS = new Set(
  'i you he she we they not is are and or what how why where who when please can me my a an the to of in on have has does do did yes no thanks hello many was that this it'.split(
    ' ',
  ),
);

/** Language of a message among the three a persona speaks; null when there is no text. */
export function detectLanguage(text: string): TPersonaLanguage | null {
  const t = (text ?? '').trim();
  if (!t) {
    return null;
  }
  const cyr = (t.match(/\p{Script=Cyrillic}/gu) ?? []).length;
  const lat = (t.match(/\p{Script=Latin}/gu) ?? []).length;
  if (cyr > lat) {
    return 'ru';
  }
  if (/[äöüß]/i.test(t)) {
    return 'de';
  }
  const words = t.toLowerCase().match(/\p{L}+/gu) ?? [];
  const de = words.filter((w) => DE_WORDS.has(w)).length;
  const en = words.filter((w) => EN_WORDS.has(w)).length;
  return de > en ? 'de' : 'en';
}
