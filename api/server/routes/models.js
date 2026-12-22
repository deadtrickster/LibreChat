const express = require('express');
const { SystemCapabilities } = require('@librechat/data-schemas');
const { modelController } = require('~/server/controllers/ModelController');
const requireJwtAuth = require('~/server/middleware/requireJwtAuth');
const { hasCapability } = require('~/server/middleware/roles/capabilities');
const { getEndpointsConfig } = require('~/server/services/Config');
const {
  anyUnavailable,
  reprobeForAdmin,
  rememberServedConfig,
} = require('~/server/services/Endpoints/availability');

const router = express.Router();

/**
 * An administrator's models request re-probes the endpoints a failed turn marked dead: they are
 * the person who can top the account up or replace the key, so theirs is the view that must show
 * the provider back. Nobody else's request pays for a probe, and nothing is probed at all while
 * no endpoint is marked.
 */
async function probeMarkedEndpointsForAdmin(req, _res, next) {
  if (!anyUnavailable()) {
    return next();
  }
  try {
    const endpointsConfig = await getEndpointsConfig(req);
    rememberServedConfig(endpointsConfig);
    await reprobeForAdmin({
      isAdmin: await hasCapability(req.user, SystemCapabilities.ACCESS_ADMIN),
      endpointsConfig,
    });
  } catch {
    /* A probe that could not run leaves the marks as they were; the models list is still served. */
  }
  return next();
}

router.get('/', requireJwtAuth, probeMarkedEndpointsForAdmin, modelController);

module.exports = router;
