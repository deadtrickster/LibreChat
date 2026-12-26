const { v4: uuidv4 } = require('uuid');
const { EModelEndpoint, personaNameForms } = require('librechat-data-provider');
const Social = require('~/server/services/Social');

const PERSONAS = 'personas';
const MEMBER_OF = 'member_of';
const CONVERSATIONS = 'conversations';
const FLOORS = 'persona_floors';

const NAME_MAX = 60;
const INSTRUCTIONS_MAX = 20000;
const VOICE_KEYS = ['ru', 'en', 'de', 'all'];
const VOICE_PATTERN = /^[\w.-]{1,100}$/;
/** Display name: may have spaces ("Mister Darwin Strix"), letters in any script. */
const NAME_PATTERN = /^[\p{L}\p{N}_.-](?:[\p{L}\p{N}_. -]*[\p{L}\p{N}_.-])?$/u;
/** Handle: one token for @mentions and the @ popup ("Darwin"). */
const HANDLE_PATTERN = /^[\p{L}\p{N}_.-]{1,40}$/u;
const ALIASES_MAX = 20;
const ALIAS_MAX = 60;

/** The handle a persona without one gets: the first word of its display name. */
function defaultHandle(name) {
  const first = String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)[0];
  return (first ?? '').replace(/[^\p{L}\p{N}_.-]/gu, '').slice(0, 40);
}

function cleanAliases(aliases) {
  if (aliases == null) {
    return null;
  }
  if (!Array.isArray(aliases)) {
    throw new PersonaError(400, 'aliases must be a list of names');
  }
  const out = [];
  const seen = new Set();
  for (const raw of aliases) {
    if (typeof raw !== 'string') {
      throw new PersonaError(400, 'aliases must be a list of names');
    }
    const alias = raw.trim().replace(/\s+/g, ' ');
    if (!alias) {
      continue;
    }
    if (alias.length > ALIAS_MAX) {
      throw new PersonaError(400, `an alias must be at most ${ALIAS_MAX} characters`);
    }
    const key = alias.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(alias);
    }
  }
  if (out.length > ALIASES_MAX) {
    throw new PersonaError(400, `a persona has at most ${ALIASES_MAX} aliases`);
  }
  return out.length > 0 ? out : null;
}

/**
 * Every alias also answers in its other script: a Latin name gets its Cyrillic form and the
 * other way round, so "Darwin" answers to "Дарвин" without anyone typing it twice.
 */
function withTransliterations(aliases) {
  const out = [];
  const seen = new Set();
  const add = (alias) => {
    const key = alias.toLowerCase();
    if (alias && !seen.has(key)) {
      seen.add(key);
      out.push(alias);
    }
  };
  for (const alias of aliases) {
    add(alias);
  }
  for (const alias of aliases) {
    for (const form of personaNameForms(alias)) {
      add(form);
    }
  }
  return out.slice(0, ALIASES_MAX);
}

class PersonaError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Keeps the known languages with a plausible voice name; anything else is dropped. */
function cleanVoices(voices) {
  if (voices == null || typeof voices !== 'object' || Array.isArray(voices)) {
    return null;
  }
  const out = {};
  for (const key of VOICE_KEYS) {
    const voice = voices[key];
    if (voice == null || voice === '') {
      continue;
    }
    if (typeof voice !== 'string' || !VOICE_PATTERN.test(voice)) {
      throw new PersonaError(400, `voices.${key} is not a voice name`);
    }
    out[key] = voice;
  }
  return Object.keys(out).length ? out : null;
}

const notFound = () => new PersonaError(404, 'Persona not found');

function cleanSpec(spec = {}, { partial = false } = {}) {
  const out = {};
  if (!partial || spec.name !== undefined) {
    const name = typeof spec.name === 'string' ? spec.name.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > NAME_MAX || !NAME_PATTERN.test(name)) {
      throw new PersonaError(400, `name must be 1-${NAME_MAX} letters, digits, _ . or -`);
    }
    out.name = name;
  }
  if (!partial || spec.handle !== undefined) {
    const raw = typeof spec.handle === 'string' ? spec.handle.trim() : '';
    const handle = raw || (partial ? undefined : defaultHandle(out.name));
    if (handle !== undefined) {
      if (!handle || !HANDLE_PATTERN.test(handle)) {
        throw new PersonaError(400, 'handle must be 1-40 letters, digits, _ . or -');
      }
      out.handle = handle;
    }
  }
  if (!partial || spec.aliases !== undefined) {
    const aliases = cleanAliases(spec.aliases);
    if (aliases) {
      out.aliases = withTransliterations(aliases);
    } else if (!partial) {
      /* A persona without aliases answers to its handle, and to its Latin or Cyrillic form. */
      out.aliases = withTransliterations([out.handle ?? defaultHandle(out.name)]);
    }
  }
  if (!partial || spec.instructions !== undefined) {
    const instructions = typeof spec.instructions === 'string' ? spec.instructions : '';
    if (instructions.length > INSTRUCTIONS_MAX) {
      throw new PersonaError(400, 'instructions are too long');
    }
    out.instructions = instructions;
  }
  if (spec.voices !== undefined) {
    out.voices = cleanVoices(spec.voices);
  }
  if (spec.avatar !== undefined) {
    out.avatar = typeof spec.avatar === 'string' && spec.avatar ? spec.avatar : null;
  }
  const hasTarget =
    spec.agentId !== undefined || spec.endpoint !== undefined || spec.model !== undefined;
  if (!partial || hasTarget) {
    if (typeof spec.agentId === 'string' && spec.agentId) {
      out.agentId = spec.agentId;
      out.endpoint = EModelEndpoint.agents;
      out.model = null;
    } else {
      if (typeof spec.endpoint !== 'string' || !spec.endpoint || !spec.model) {
        throw new PersonaError(400, 'endpoint and model, or agentId, are required');
      }
      out.agentId = null;
      out.endpoint = spec.endpoint;
      out.model = String(spec.model);
    }
    out.endpointType = typeof spec.endpointType === 'string' ? spec.endpointType : null;
  }
  if (spec.fast !== undefined) {
    const fast = spec.fast;
    out.fast =
      fast && typeof fast.endpoint === 'string' && fast.endpoint && fast.model
        ? {
            endpoint: fast.endpoint,
            model: String(fast.model),
            endpointType: typeof fast.endpointType === 'string' ? fast.endpointType : null,
          }
        : null;
  }
  return out;
}

function toPersona(doc) {
  if (!doc) {
    return null;
  }
  const handle = doc.handle || defaultHandle(doc.name);
  const aliases =
    Array.isArray(doc.aliases) && doc.aliases.length > 0
      ? doc.aliases
      : withTransliterations([handle].filter(Boolean));
  return {
    personaId: doc._key,
    owner: doc.owner,
    name: doc.name,
    handle,
    aliases,
    avatar: doc.avatar ?? null,
    homeConversationId: doc.homeConversationId,
    endpoint: doc.endpoint,
    endpointType: doc.endpointType ?? null,
    model: doc.model ?? null,
    agentId: doc.agentId ?? null,
    fast: doc.fast ?? null,
    voices: doc.voices ?? null,
    instructions: doc.instructions ?? '',
    assistant: doc.assistant === true,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** Fields of a persona that members of a shared conversation may see. */
function publicPersona(persona) {
  const { instructions: _instructions, ...rest } = persona;
  return rest;
}

/** The home chat is always direct address: it runs on the fast model when there is one. */
function homeConversationFields(persona) {
  const { LANGUAGE_RULE } = require('./context');
  const base = {
    title: persona.name,
    iconURL: persona.avatar ?? undefined,
    modelLabel: persona.name,
    promptPrefix: [persona.instructions, LANGUAGE_RULE].filter(Boolean).join('\n\n'),
  };
  const fast = persona.fast?.endpoint && persona.fast?.model ? persona.fast : null;
  if (fast) {
    return {
      ...base,
      endpoint: fast.endpoint,
      endpointType: fast.endpointType ?? undefined,
      model: fast.model,
    };
  }
  if (persona.agentId) {
    return { ...base, endpoint: EModelEndpoint.agents, agent_id: persona.agentId };
  }
  return {
    ...base,
    endpoint: persona.endpoint,
    endpointType: persona.endpointType ?? undefined,
    model: persona.model,
  };
}

const getMongo = () => require('~/models');

function loadMemory() {
  try {
    return require('~/server/services/PersonaMemory');
  } catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND') {
      return null;
    }
    throw error;
  }
}

function createPersonasService({ memory = loadMemory } = {}) {
  /** A deleted persona's memory graph goes with it. */
  const forgetMemory = async (personaId) => {
    await memory()?.forgetPersona?.(personaId);
  };

  async function db() {
    await Social.ensureSchema();
    await Social.ensureCollection(PERSONAS, {
      indexes: [{ fields: ['owner'] }, { fields: ['homeConversationId'] }],
    });
    await Social.ensureCollection(FLOORS);
    return Social.getDb();
  }

  async function getPersona(personaId) {
    if (typeof personaId !== 'string' || !/^[\w-]+$/.test(personaId)) {
      return null;
    }
    const database = await db();
    const doc = await database.collection(PERSONAS).document(personaId, { graceful: true });
    return toPersona(doc);
  }

  async function getOwnedPersona(ownerId, personaId) {
    const persona = await getPersona(personaId);
    if (!persona || persona.owner !== String(ownerId)) {
      throw notFound();
    }
    return persona;
  }

  /** `assistant` marks a person's own assistant: one per person, never deleted here. */
  async function createPersona(ownerId, spec, { assistant = false } = {}) {
    const fields = cleanSpec(spec);
    const database = await db();
    const now = new Date().toISOString();
    const homeConversationId = uuidv4();
    const doc = {
      owner: String(ownerId),
      avatar: null,
      ...fields,
      ...(assistant && { assistant: true }),
      homeConversationId,
      createdAt: now,
      updatedAt: now,
    };
    const meta = await database.collection(PERSONAS).save(doc);
    const persona = toPersona({ ...doc, _key: meta._key });
    try {
      await getMongo().saveConvo(
        { userId: String(ownerId) },
        { conversationId: homeConversationId, ...homeConversationFields(persona) },
        { context: 'Personas.createPersona' },
      );
    } catch (error) {
      await database
        .collection(PERSONAS)
        .remove(meta._key)
        .catch(() => {});
      throw error;
    }
    return { personaId: persona.personaId, homeConversationId, persona };
  }

  async function updatePersona(ownerId, personaId, spec) {
    const current = await getOwnedPersona(ownerId, personaId);
    const fields = cleanSpec(spec, { partial: true });
    const database = await db();
    const updatedAt = new Date().toISOString();
    // A new voices object replaces the stored one instead of merging into it.
    await database
      .collection(PERSONAS)
      .update(personaId, { ...fields, updatedAt }, { mergeObjects: false });
    const persona = { ...current, ...fields, updatedAt };
    await getMongo()
      .saveConvo(
        { userId: String(ownerId) },
        { conversationId: persona.homeConversationId, ...homeConversationFields(persona) },
        { context: 'Personas.updatePersona', noUpsert: true },
      )
      .catch(() => {});
    await announceRename(personaId, persona);
    return persona;
  }

  /** Tells every chat the persona is in that its name, handle or aliases changed. */
  async function announceRename(personaId, persona) {
    try {
      const database = await db();
      const cursor = await database.query({
        query: `FOR e IN ${MEMBER_OF}
          FILTER e._from == @from AND e.role == 'persona'
          RETURN PARSE_IDENTIFIER(e._to).key`,
        bindVars: { from: `${PERSONAS}/${personaId}` },
      });
      const conversations = (await cursor.all()).filter(Boolean);
      if (conversations.length === 0) {
        return;
      }
      const Collab = require('~/server/services/Collab');
      const publicView = publicPersona(persona);
      for (const conversationId of conversations) {
        Collab.publish(conversationId, { type: 'persona', persona: publicView });
      }
    } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND') {
        require('@librechat/data-schemas').logger.warn(
          '[Personas] rename announcement failed',
          error?.message,
        );
      }
    }
  }

  /** Removes the persona and its memberships; its home chat stays as a normal conversation. */
  async function deletePersona(ownerId, personaId) {
    const persona = await getOwnedPersona(ownerId, personaId);
    if (persona.assistant) {
      throw new PersonaError(409, 'Your assistant can be renamed, not deleted');
    }
    const database = await db();
    await database.query({
      query: `FOR e IN ${MEMBER_OF} FILTER e._from == @from REMOVE e IN ${MEMBER_OF}`,
      bindVars: { from: `${PERSONAS}/${personaId}` },
    });
    await database.collection(PERSONAS).remove(personaId);
    await forgetMemory(personaId);
    return { personaId };
  }

  async function listPersonas(ownerId) {
    const database = await db();
    const cursor = await database.query({
      query: `FOR p IN ${PERSONAS} FILTER p.owner == @owner SORT p.name RETURN p`,
      bindVars: { owner: String(ownerId) },
    });
    return (await cursor.all()).map(toPersona);
  }

  /** Owner check shared with the social graph; it also creates the conversation vertex. */
  async function assertConversationOwner(conversationId, actorId) {
    try {
      return await Social.assertConversationOwner(conversationId, actorId);
    } catch (error) {
      if (error instanceof Social.SocialError) {
        throw new PersonaError(error.status, error.message);
      }
      throw error;
    }
  }

  async function personasIn(conversationId) {
    const database = await db();
    const cursor = await database.query({
      query: `FOR e IN ${MEMBER_OF}
        FILTER e._to == @to AND e.role == 'persona'
        LET p = DOCUMENT(e._from)
        FILTER p != null
        SORT e.at
        RETURN MERGE(p, { addedBy: e.addedBy, addedAt: e.at })`,
      bindVars: { to: `${CONVERSATIONS}/${conversationId}` },
    });
    return (await cursor.all()).map((doc) => ({
      ...toPersona(doc),
      addedBy: doc.addedBy,
      addedAt: doc.addedAt,
    }));
  }

  async function addPersona(conversationId, actorId, personaId) {
    const persona = await getOwnedPersona(actorId, personaId);
    await assertConversationOwner(conversationId, actorId);
    if (persona.homeConversationId === conversationId) {
      throw new PersonaError(409, 'A persona is already in its home conversation');
    }
    const present = await personasIn(conversationId);
    if (present.some((p) => p.personaId === personaId)) {
      throw new PersonaError(409, 'Persona is already in this conversation');
    }
    if (present.some((p) => p.name.toLowerCase() === persona.name.toLowerCase())) {
      throw new PersonaError(409, 'Another persona with this name is in this conversation');
    }
    const handle = (persona.handle ?? '').toLowerCase();
    if (handle && present.some((p) => (p.handle ?? '').toLowerCase() === handle)) {
      throw new PersonaError(409, 'Another persona with this handle is in this conversation');
    }
    const database = await db();
    await database.collection(MEMBER_OF).save({
      _from: `${PERSONAS}/${personaId}`,
      _to: `${CONVERSATIONS}/${conversationId}`,
      role: 'persona',
      addedBy: String(actorId),
      at: new Date().toISOString(),
    });
    return publicPersona(persona);
  }

  async function removePersona(conversationId, actorId, personaId) {
    await assertConversationOwner(conversationId, actorId);
    const database = await db();
    const cursor = await database.query({
      query: `FOR e IN ${MEMBER_OF}
        FILTER e._from == @from AND e._to == @to
        REMOVE e IN ${MEMBER_OF} RETURN OLD._key`,
      bindVars: { from: `${PERSONAS}/${personaId}`, to: `${CONVERSATIONS}/${conversationId}` },
    });
    if ((await cursor.all()).length === 0) {
      throw notFound();
    }
    return { personaId };
  }

  async function personaByHome(conversationId) {
    const database = await db();
    const cursor = await database.query({
      query: `FOR p IN ${PERSONAS} FILTER p.homeConversationId == @id LIMIT 1 RETURN p`,
      bindVars: { id: conversationId },
    });
    return toPersona((await cursor.all())[0]);
  }

  async function conversationOwner(conversationId) {
    const database = await db();
    const doc = await database
      .collection(CONVERSATIONS)
      .document(conversationId, { graceful: true });
    return doc?.owner ?? null;
  }

  async function getFloor(conversationId) {
    const database = await db();
    return (await database.collection(FLOORS).document(conversationId, { graceful: true })) ?? null;
  }

  async function setFloor(conversationId, patch) {
    const database = await db();
    const cursor = await database.query({
      query: `UPSERT { _key: @key } INSERT MERGE({ _key: @key }, @patch) UPDATE @patch IN ${FLOORS}
        OPTIONS { mergeObjects: true } RETURN NEW`,
      bindVars: { key: conversationId, patch },
    });
    return (await cursor.all())[0];
  }

  return {
    createPersona,
    updatePersona,
    deletePersona,
    listPersonas,
    getPersona,
    getOwnedPersona,
    addPersona,
    removePersona,
    personasIn,
    assertConversationOwner,
    conversationOwner,
    personaByHome,
    getFloor,
    setFloor,
  };
}

let defaultService = null;
function getService() {
  if (!defaultService) {
    defaultService = createPersonasService();
  }
  return defaultService;
}

module.exports = {
  PersonaError,
  isEnabled: Social.isEnabled,
  createPersonasService,
  getService,
  publicPersona,
  homeConversationFields,
};
