/**
 * The personal assistant: family roles, reminders and their scheduler, the router behind the
 * talk endpoint, and the pinned Assistant chat. See LETIBOT.md "Personal assistant".
 */
const { logger } = require('@librechat/data-schemas');
const family = require('./family');
const profiles = require('./profile');
const reminders = require('./reminders');
const logs = require('./logs');
const handoffs = require('./handoff');
const chat = require('./chat');
const topics = require('./context');
const { createReminderService } = require('./service');
const { createScheduler, registerMirror, enabled: schedulerEnabled } = require('./scheduler');
const { createRouter } = require('./router');
const { readActionToken } = require('./actionToken');

function loadMemory() {
  try {
    const memory = require('~/server/services/PersonaMemory');
    return memory.isEnabled?.() ? memory : null;
  } catch {
    return null;
  }
}

const participant = (user) => ({
  id: String(user.id ?? user._id),
  kind: 'user',
  name: user.name || user.username || 'me',
});

/** memory_remember and memory_recall on the assistant persona, owned by the person. */
function memoryFor(profile, user) {
  const memory = loadMemory();
  if (!memory || !profile.personaId) {
    return null;
  }
  const me = participant(user);
  const ctx = { participants: [me], speaker: me, conversationId: profile.conversationId };
  return (name, args) =>
    memory.executeMemoryTool(
      name,
      name === 'memory_remember' ? { ...args, about: [me.name] } : args,
      profile.personaId,
      ctx,
    );
}

async function recallFor(profile, user, text) {
  const memory = loadMemory();
  if (!memory?.buildMemoryContext || !profile.personaId) {
    return '';
  }
  return memory.buildMemoryContext(profile.personaId, [participant(user)], {
    query: String(text).slice(0, 300),
    conversationId: profile.conversationId,
  });
}

let state = null;

function notifier() {
  return async (reason, doc) => {
    if (reason === 'snooze_limit') {
      await get().scheduler.tellGuardians(doc, 'snooze_limit');
    }
  };
}

function get() {
  if (!state) {
    const service = createReminderService({ notify: notifier() });
    state = {
      service,
      scheduler: createScheduler({ service }),
      router: createRouter({ service, memoryFor, recallFor }),
    };
  }
  return state;
}

function startScheduler() {
  if (!profiles.isEnabled() || !schedulerEnabled()) {
    logger.info('[assistant] reminder scheduler is off on this process');
    return null;
  }
  get().scheduler.start();
  logger.info('[assistant] reminder scheduler started');
  return get().scheduler;
}

module.exports = {
  isEnabled: profiles.isEnabled,
  get,
  startScheduler,
  registerMirror,
  readActionToken,
  family,
  profiles,
  reminders,
  logs,
  handoffs,
  chat,
  topics,
};
