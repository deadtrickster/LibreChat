const { logger } = require('@librechat/data-schemas');
const { attachAgentOwnerContacts } = require('@librechat/api');
const { ResourceType, RoleCapability, roleCan } = require('librechat-data-provider');
const db = require('~/models');

/**
 * A child's role sees an agent's contact only when the agent's owner is one of its guardians;
 * every other contact, support or owner, is dropped before the response leaves the server.
 */
async function keepGuardianContacts(agents, user) {
  if (!user || roleCan(user.role, RoleCapability.contacts) || !Array.isArray(agents)) {
    return agents;
  }
  const userId = String(user.id ?? user._id ?? '');
  let guardians = [];
  try {
    guardians = (await require('~/server/services/Assistant/family').guardiansOf(userId)).map(
      String,
    );
  } catch (error) {
    logger.warn('[/Agents] guardian lookup failed; contacts withheld', error?.message);
  }
  const ids = agents.map((agent) => String(agent?._id ?? '')).filter(Boolean);
  let owners = new Map();
  if (guardians.length > 0 && ids.length > 0) {
    owners = await db.getFirstOwnerIdsByResource(ResourceType.AGENT, ids).catch(() => new Map());
  }
  for (const agent of agents) {
    const owner = owners.get(String(agent?._id ?? '')) ?? agent?.author?.toString?.();
    if (!owner || !guardians.includes(String(owner))) {
      delete agent.owner_contact;
      delete agent.support_contact;
    }
  }
  return agents;
}

const attachOwnerContacts = async (agents, user) =>
  keepGuardianContacts(
    await attachAgentOwnerContacts(agents, {
      getFirstOwnerIdsByResource: (resourceType, resourceIds) =>
        db.getFirstOwnerIdsByResource(resourceType, resourceIds),
      findOwnerContactUsers: db.findOwnerContactUsers,
      logger,
    }),
    user,
  );

module.exports = {
  attachOwnerContacts,
  keepGuardianContacts,
};
