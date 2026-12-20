const cookie = require('cookie');
const {
  createImageAuthorizationMiddleware,
  getAppConfigOptionsFromUser,
  getAzureContainerClient,
  createAzureImageResolver,
  getBasePath,
  canReadFile,
  isEnabled,
} = require('@librechat/api');
const {
  isTrashedImagePath,
  findSession,
  getAzureFiles,
  getAgent,
  getAgents,
  getUserById,
  getUserPrincipals,
  hasCapabilityForPrincipals,
  hasPermission,
} = require('~/models');
const { getResourcePermissionsMap } = require('~/server/services/PermissionService');
const { getAppConfig } = require('~/server/services/Config');
const Collab = require('~/server/services/Collab');

/**
 * Thin Express adapter for the typed image-authorization service in `@librechat/api`.
 * @param {{secureImageLinks?: boolean}} [config]
 */
function createValidateImageRequest(config = {}) {
  const options = {
    secureImageLinks: config.secureImageLinks,
  };

  const deps = {
    parseCookies: cookie.parse,
    isTrashedImagePath,
    getAzureImages: createAzureImageResolver({
      env: process.env,
      getContainer: getAzureContainerClient,
    }),
    canReadFile: (viewer, file) =>
      canReadFile(viewer, file, { getAgents, getResourcePermissionsMap }),
    getAzureFiles,
    isOpenIdReuseEnabled: () => isEnabled(process.env.OPENID_REUSE_TOKENS),
    getBasePath,
    findSession,
    getAgent,
    getUserById,
    getUserPrincipals,
    hasCapabilityForPrincipals,
    hasPermission,
    getImageConfig: async ({ userId, user }) => {
      const appConfig = await getAppConfig(
        getAppConfigOptionsFromUser({ ...user, id: userId }, user.tenantId),
      );
      return {
        secureImageLinks: appConfig.secureImageLinks,
      };
    },
    /** An image a message of a shared conversation carries, for every participant of it. */
    canReadSharedFile: async ({ viewerId, ownerId, filename, canonicalPath }) => {
      const shared = await Collab.sharedFileAccess({
        userId: viewerId,
        ownerId,
        filepaths: [...new Set([canonicalPath, `/images/${ownerId}/${filename}`])],
      });
      return shared != null;
    },
  };

  return createImageAuthorizationMiddleware(options, deps);
}

module.exports = createValidateImageRequest;
