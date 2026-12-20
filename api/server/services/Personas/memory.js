const { logger } = require('@librechat/data-schemas');
const { authorOf, personaIdOf } = require('./context');

let memoryModule;
function loadMemory() {
  if (memoryModule === undefined) {
    try {
      memoryModule = require('~/server/services/PersonaMemory');
    } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND') {
        throw error;
      }
      memoryModule = null;
    }
  }
  return memoryModule;
}

/** People of a group conversation in PersonaMemory's participant shape. */
function participantsOf(groupMessages, personas) {
  const byKey = new Map();
  for (const m of groupMessages) {
    if (m.isCreatedByUser && m.user) {
      byKey.set(`user:${m.user}`, { id: String(m.user), kind: 'user', name: authorOf(m) });
    }
  }
  for (const p of personas) {
    byKey.set(`persona:${p.personaId}`, { id: p.personaId, kind: 'persona', name: p.name });
  }
  return [...byKey.values()];
}

function speakerOf(groupMessages) {
  const last = groupMessages[groupMessages.length - 1];
  if (!last) {
    return null;
  }
  const personaId = personaIdOf(last);
  if (personaId) {
    return { id: personaId, kind: 'persona' };
  }
  return last.isCreatedByUser && last.user ? { id: String(last.user), kind: 'user' } : null;
}

/**
 * Hooks persona turns into PersonaMemory: auto-recall about the people present goes into the
 * prompt and the memory tools ride along on every reply. No-ops when the module is absent.
 */
function createMemoryBridge(memory = loadMemory) {
  const get = typeof memory === 'function' ? memory : () => memory;
  return {
    async recallFor({ persona, groupMessages, personas = [] }) {
      const m = get();
      if (!m?.buildMemoryContext) {
        return '';
      }
      try {
        return await m.buildMemoryContext(
          persona.personaId,
          participantsOf(groupMessages, personas),
        );
      } catch (error) {
        logger.warn('[Personas] memory recall failed', error?.message);
        return '';
      }
    },
    async toolsFor({ persona, conversationId, messageId, groupMessages, personas = [] }) {
      const m = get();
      if (!m?.memoryTools) {
        return [];
      }
      return m.memoryTools(persona.personaId, {
        participants: participantsOf(groupMessages, personas),
        speaker: speakerOf(groupMessages),
        conversationId,
        messageId,
      });
    },
  };
}

module.exports = { createMemoryBridge, participantsOf, speakerOf };
