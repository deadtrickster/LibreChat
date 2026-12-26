const { RoleCapability, roleCan, isLetibotEndpoint } = require('librechat-data-provider');
const { getEndpointsConfig } = require('~/server/services/Config');
const {
  decorateEndpoints,
  rememberServedConfig,
} = require('~/server/services/Endpoints/availability');

/** The letibot endpoint is the operator's: a role without the capability is not offered it. */
function withoutLetibot(endpointsConfig, role) {
  if (roleCan(role, RoleCapability.letibot) || endpointsConfig == null) {
    return endpointsConfig;
  }
  return Object.fromEntries(
    Object.entries(endpointsConfig).filter(
      ([name, value]) =>
        !isLetibotEndpoint({ name, letibotPairing: value?.letibotPairing === true }),
    ),
  );
}

async function endpointController(req, res) {
  const endpointsConfig = withoutLetibot(await getEndpointsConfig(req), req.user?.role);
  /** The probe asks the address in this config, so the server keeps the copy it just resolved. */
  rememberServedConfig(endpointsConfig);
  res.send(JSON.stringify(decorateEndpoints(endpointsConfig)));
}

module.exports = endpointController;
module.exports.withoutLetibot = withoutLetibot;
