/**
 * The model a chat moves to when the one it was on is out. One config key decides it —
 * `letibot.fallbackModelSpec` in librechat.yaml — and unset means the chat offers no switch.
 */
const { EModelEndpoint } = require('librechat-data-provider');

/** The app config carries the yaml both derived and raw; either place answers. */
function section(appConfig, name) {
  return appConfig?.[name] ?? appConfig?.config?.[name] ?? {};
}

/** A conversation's `endpointType`: `custom` for a custom endpoint, nothing for a built-in one. */
function endpointTypeOf(appConfig, endpoint) {
  const custom = section(appConfig, 'endpoints')?.custom;
  const isCustom = Array.isArray(custom) && custom.some((entry) => entry?.name === endpoint);
  return isCustom ? EModelEndpoint.custom : null;
}

/**
 * The key names a deployment model spec, which is what the picker shows the person; where the
 * deployment runs no specs, it names the endpoint and model itself, `Endpoint::model`.
 * @returns {{endpoint: string, endpointType: string | null, model: string, spec?: string | null, label: string} | null}
 */
function resolveFallbackModel(appConfig) {
  const configured = String(section(appConfig, 'letibot')?.fallbackModelSpec ?? '').trim();
  if (!configured) {
    return null;
  }

  const specs = section(appConfig, 'modelSpecs')?.list ?? [];
  const named = specs.find((entry) => entry?.name === configured);
  if (named?.preset?.endpoint && named?.preset?.model) {
    return {
      endpoint: named.preset.endpoint,
      endpointType: named.preset.endpointType ?? endpointTypeOf(appConfig, named.preset.endpoint),
      model: named.preset.model,
      spec: named.preset.spec ?? named.name,
      label: named.label ?? named.name,
    };
  }

  const separator = configured.indexOf('::');
  if (separator > 0) {
    const endpoint = configured.slice(0, separator);
    const model = configured.slice(separator + 2);
    if (endpoint && model) {
      return { endpoint, endpointType: endpointTypeOf(appConfig, endpoint), model, label: model };
    }
  }

  return null;
}

module.exports = { resolveFallbackModel };
