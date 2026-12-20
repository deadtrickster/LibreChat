const { logger } = require('@librechat/data-schemas');
const { isEnabled, getService } = require('./index');
const { createFloor } = require('./floor');
const { createGenerator } = require('./generate');
const { createMemoryBridge } = require('./memory');
const { createCardBridge } = require('./cards');

let floor = null;

function getFloor() {
  if (!floor) {
    floor = createFloor({
      service: getService(),
      generator: createGenerator(),
      memory: createMemoryBridge(),
      cards: createCardBridge(),
    });
  }
  return floor;
}

/** Feeds every saved message to the floor scheduler, off the save path. */
function installPersonaHooks(methods) {
  if (!methods || typeof methods.saveMessage !== 'function' || methods.saveMessage.__personaHook) {
    return methods;
  }
  const saveMessage = methods.saveMessage;
  const wrapped = async function (ctx, params, metadata) {
    const saved = await saveMessage.call(this, ctx, params, metadata);
    if (isEnabled() && saved) {
      const message = {
        ...params,
        ...(typeof saved.toObject === 'function' ? saved.toObject() : saved),
      };
      setImmediate(() => {
        getFloor()
          .onMessage(message)
          .catch((error) => logger.warn('[Personas] floor update failed', error?.message));
      });
    }
    return saved;
  };
  wrapped.__personaHook = true;
  methods.saveMessage = wrapped;
  return methods;
}

module.exports = { getFloor, installPersonaHooks };
