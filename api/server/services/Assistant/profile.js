/**
 * One assistant per person: its name, its pinned chat and the person's current zone, in Mongo
 * `assistant_profiles`. With the social graph on, the assistant is also a persona whose home chat
 * is the pinned chat, so persona voices and memory tools apply to it.
 */
const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');
const { logger } = require('@librechat/data-schemas');
const { isValidTimeZone } = require('./zoned');

const COLLECTION = 'assistant_profiles';
const DEFAULT_NAME = 'Assistant';
const NAME_PATTERN = /^[\p{L}\p{N}_.-](?:[\p{L}\p{N}_. -]{0,38}[\p{L}\p{N}_.-])?$/u;

const schema = new mongoose.Schema(
  {
    user: { type: String, required: true, unique: true },
    name: { type: String, default: DEFAULT_NAME },
    namedBy: { type: String, default: null },
    conversationId: { type: String, required: true },
    personaId: { type: String, default: null },
    tz: { type: String, default: 'UTC' },
    lang: { type: String, default: null },
    /* A turn continues the current topic when it is younger than this; shown on the sheet. */
    contextMinutes: { type: Number, default: 10 },
  },
  { collection: COLLECTION, timestamps: true },
);

const model = () => mongoose.models.AssistantProfile ?? mongoose.model('AssistantProfile', schema);

class ProfileError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The model the assistant answers on: a custom endpoint and model from the environment. */
function modelConfig() {
  const endpoint = process.env.ASSISTANT_ENDPOINT;
  const model = process.env.ASSISTANT_MODEL;
  return endpoint && model ? { endpoint, model } : null;
}

const isEnabled = () => modelConfig() != null;

const INSTRUCTIONS =
  'You are the personal assistant of one person. You set reminders and timers, remember what ' +
  'they ask you to, look things up, and answer briefly.';

function cleanName(name) {
  const value = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  if (!value || !NAME_PATTERN.test(value)) {
    throw new ProfileError(400, 'A name is 1-40 letters, digits, spaces, _ . or -');
  }
  return value;
}

async function getProfile(userId) {
  return model()
    .findOne({ user: String(userId) })
    .lean();
}

async function userTz(userId) {
  return (await getProfile(userId))?.tz ?? 'UTC';
}

function loadPersonas() {
  try {
    const Personas = require('~/server/services/Personas');
    return Personas.isEnabled?.() ? Personas : null;
  } catch {
    return null;
  }
}

async function createChat(userId, name) {
  const cfg = modelConfig();
  const Personas = loadPersonas();
  if (Personas) {
    try {
      const { personaId, homeConversationId } = await Personas.getService().createPersona(
        userId,
        { name, endpoint: cfg.endpoint, model: cfg.model, instructions: INSTRUCTIONS },
        { assistant: true },
      );
      return { conversationId: homeConversationId, personaId };
    } catch (error) {
      logger.warn('[assistant] persona create failed, plain chat instead', error?.message);
    }
  }
  const conversationId = uuidv4();
  await require('~/models').saveConvo(
    { userId: String(userId) },
    {
      conversationId,
      title: name,
      endpoint: cfg.endpoint,
      model: cfg.model,
      modelLabel: name,
      promptPrefix: INSTRUCTIONS,
    },
    { context: 'Assistant.createChat' },
  );
  return { conversationId, personaId: null };
}

/** The persona keeps its home chat id, so its memory and voices stay attached. */
async function recreateChat(userId, profile) {
  const Personas = loadPersonas();
  const persona =
    profile.personaId && Personas
      ? await Personas.getService().getPersona(profile.personaId)
      : null;
  if (!persona) {
    return createChat(userId, profile.name || DEFAULT_NAME);
  }
  await require('~/models').saveConvo(
    { userId: String(userId) },
    { conversationId: persona.homeConversationId, ...Personas.homeConversationFields(persona) },
    { context: 'Assistant.recreateChat' },
  );
  return { conversationId: persona.homeConversationId, personaId: persona.personaId };
}

async function chatExists(userId, conversationId) {
  const Conversation = mongoose.models.Conversation;
  if (!Conversation) {
    return true;
  }
  return (await Conversation.exists({ conversationId, user: String(userId) })) != null;
}

/**
 * The person's profile, created with its pinned chat on first call. `tz` from the request
 * updates the stored zone; the caller re-plans floating reminders when it changed.
 */
async function ensureProfile(userId, { tz, lang } = {}) {
  const id = String(userId);
  let profile = await getProfile(id);
  if (!profile) {
    const { conversationId, personaId } = await createChat(id, DEFAULT_NAME);
    try {
      await model().create({
        user: id,
        name: DEFAULT_NAME,
        conversationId,
        personaId,
        tz: isValidTimeZone(tz) ? tz : 'UTC',
        lang: lang ?? null,
      });
    } catch (error) {
      /* Two first requests at once: the other one's profile wins, this chat is left unused. */
      if (error?.code !== 11000) {
        throw error;
      }
    }
    profile = await getProfile(id);
    return { profile, tzChanged: false };
  }
  const set = {};
  /* "Delete all chats" took the pinned chat too: it comes back empty, which is a clear. */
  if (!(await chatExists(id, profile.conversationId))) {
    const fresh = await recreateChat(id, profile);
    if (fresh.conversationId !== profile.conversationId) {
      set.conversationId = fresh.conversationId;
      set.personaId = fresh.personaId;
    }
  }
  if (isValidTimeZone(tz) && tz !== profile.tz) {
    set.tz = tz;
  }
  if (lang && lang !== profile.lang) {
    set.lang = lang;
  }
  if (Object.keys(set).length === 0) {
    return { profile, tzChanged: false };
  }
  profile = await model().findOneAndUpdate({ user: id }, { $set: set }, { new: true }).lean();
  return { profile, tzChanged: Boolean(set.tz) };
}

/** Renames an assistant; its persona and its chat title follow. */
async function rename(targetId, name, actorId) {
  const clean = cleanName(name);
  const { profile } = await ensureProfile(targetId);
  await model().updateOne(
    { user: String(targetId) },
    { $set: { name: clean, namedBy: String(actorId) } },
  );
  const Personas = loadPersonas();
  if (Personas && profile.personaId) {
    try {
      const handle = clean
        .split(' ')[0]
        .replace(/[^\p{L}\p{N}_.-]/gu, '')
        .slice(0, 40);
      await Personas.getService().updatePersona(targetId, profile.personaId, {
        name: clean,
        ...(handle && { handle, aliases: [handle] }),
      });
    } catch (error) {
      logger.warn('[assistant] persona rename failed', error?.message);
    }
  } else {
    await require('~/models')
      .saveConvo(
        { userId: String(targetId) },
        { conversationId: profile.conversationId, title: clean, modelLabel: clean },
        { context: 'Assistant.rename', noUpsert: true },
      )
      .catch(() => {});
  }
  return { ...profile, name: clean, namedBy: String(actorId) };
}

async function setContextMinutes(userId, minutes) {
  const { clampMinutes } = require('./context');
  await ensureProfile(userId);
  return model()
    .findOneAndUpdate(
      { user: String(userId) },
      { $set: { contextMinutes: clampMinutes(minutes) } },
      { new: true },
    )
    .lean();
}

async function isAssistantChat(userId, conversationId) {
  const profile = await getProfile(userId);
  return Boolean(profile && profile.conversationId === conversationId);
}

module.exports = {
  COLLECTION,
  DEFAULT_NAME,
  ProfileError,
  model,
  modelConfig,
  isEnabled,
  cleanName,
  getProfile,
  ensureProfile,
  userTz,
  rename,
  setContextMinutes,
  isAssistantChat,
};
