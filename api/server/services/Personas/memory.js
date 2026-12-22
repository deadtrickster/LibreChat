const { logger } = require('@librechat/data-schemas');
const { authorOf, personaIdOf, messageText } = require('./context');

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
    return { id: personaId, kind: 'persona', name: last.sender };
  }
  return last.isCreatedByUser && last.user
    ? { id: String(last.user), kind: 'user', name: authorOf(last) }
    : null;
}

/**
 * Hooks persona turns into PersonaMemory: auto-recall about the people present goes into the
 * prompt and the memory tools ride along on every reply. No-ops when the module is absent.
 */
function createMemoryBridge(memory = loadMemory) {
  const get = typeof memory === 'function' ? memory : () => memory;
  return {
    async recallFor({ persona, conversationId, groupMessages, personas = [] }) {
      const m = get();
      if (!m?.buildMemoryContext) {
        return '';
      }
      try {
        const last = groupMessages[groupMessages.length - 1];
        return await m.buildMemoryContext(
          persona.personaId,
          participantsOf(groupMessages, personas),
          {
            query: messageText(last).slice(0, 300),
            // Whose ears this turn speaks to; none named is the owner alone.
            ...(conversationId != null && { conversationId }),
          },
        );
      } catch (error) {
        logger.warn('[Personas] memory recall failed', error?.message);
        return '';
      }
    },
    /** False once someone outside the home chat's own audience is in the conversation. */
    async hearsHome({ persona, conversationId }) {
      const m = get();
      if (!m?.audienceOf || !m?.withinAudience) {
        return true;
      }
      try {
        const [here, home] = await Promise.all([
          m.audienceOf(persona.personaId, conversationId),
          m.audienceOf(persona.personaId, persona.homeConversationId),
        ]);
        return m.withinAudience(here, home);
      } catch (error) {
        logger.warn('[Personas] home audience unavailable', error?.message);
        return false;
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
    /** Queues a message the persona saw for background fact extraction. */
    observe({ persona, conversationId, message, groupMessages, personas = [], complete }) {
      const m = get();
      if (!m?.scheduleExtraction || !message?.messageId) {
        return Promise.resolve(null);
      }
      const toEntry = (msg) => ({
        messageId: msg.messageId,
        speaker: speakerOf([msg]),
        text: messageText(msg),
        at: msg.createdAt ?? new Date().toISOString(),
      });
      const recent = groupMessages
        .filter((msg) => msg.messageId !== message.messageId)
        .slice(-6)
        .map(toEntry);
      return m.scheduleExtraction(
        persona.personaId,
        {
          conversationId,
          personaName: persona.name,
          newMessages: [toEntry(message)],
          participants: participantsOf(groupMessages, personas),
          recent,
        },
        { complete },
      );
    },
  };
}

module.exports = { createMemoryBridge, participantsOf, speakerOf };
