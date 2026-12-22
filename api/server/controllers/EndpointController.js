const { getEndpointsConfig } = require('~/server/services/Config');
const {
  decorateEndpoints,
  rememberServedConfig,
} = require('~/server/services/Endpoints/availability');

async function endpointController(req, res) {
  const endpointsConfig = await getEndpointsConfig(req);
  /** The probe asks the address in this config, so the server keeps the copy it just resolved. */
  rememberServedConfig(endpointsConfig);
  res.send(JSON.stringify(decorateEndpoints(endpointsConfig)));
}

module.exports = endpointController;
