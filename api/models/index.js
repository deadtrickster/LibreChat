const mongoose = require('mongoose');
const {
  createMethods,
  createToolFavoriteMethods,
  createPostgresFavoriteBackend,
} = require('@librechat/data-schemas');
const {
  matchModelName,
  findMatchingPattern,
  isDeploymentSkillId,
  createMessageBudgetReader,
  createFavoriteRuntime,
  getPersistenceConfig,
  createChannelStorageConfigReader,
} = require('@librechat/api');
const getLogStores = require('~/cache/getLogStores');
const { installShareUpdates } = require('~/server/services/Artifacts/shareUpdates');
const { installPersonaHooks } = require('~/server/services/Personas/runtime');
const { installCollabHooks } = require('~/server/services/Collab');
const { installPushHooks } = require('~/server/services/Push');

const messageBudget = createMessageBudgetReader();
const channelStorageConfig = createChannelStorageConfigReader();

const favorites = createFavoriteRuntime(
  createToolFavoriteMethods(mongoose),
  process.env,
  createPostgresFavoriteBackend,
);

const methods = createMethods(mongoose, {
  toolFavorites: favorites.methods,
  matchModelName,
  findMatchingPattern,
  isExternalSkillId: isDeploymentSkillId,
  getCache: getLogStores,
  getChannelStorageConfig: channelStorageConfig.getConfig,
  getMCPAppMessageBudget: messageBudget.getBudget,
});

/* A saved message may edit an artifact that was shared to artifactd; the hook
 * republishes changed shared artifacts off the save path (R623). */
installShareUpdates(methods, methods);
/* Every saved message lets the personas of its conversation decide whether to speak. */
installPersonaHooks(methods);
/* And reaches the other participants of a shared conversation as a live event. */
installCollabHooks(methods);
/* A mention or a message in a shared conversation reaches the reader's phone and desktop too. */
installPushHooks(methods);

const seedDatabase = async () => {
  await methods.initializeRoles();
  await methods.seedDefaultRoles();
  await methods.ensureDefaultCategories();
  await methods.seedSystemGrants();
};

module.exports = {
  ...methods,
  initializeFavorites: (config) => favorites.initialize(getPersistenceConfig(config)),
  closeFavorites: favorites.close,
  initializeMessageBudget: messageBudget.initialize,
  initializeChannelStorageConfig: channelStorageConfig.initialize,
  seedDatabase,
};
