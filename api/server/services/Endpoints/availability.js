const { extractEnvVariable, ContentTypes } = require('librechat-data-provider');
const { logger } = require('@librechat/data-schemas');
const {
  getCustomEndpointConfig,
  getSafeErrorMetadata,
  getUpstreamFailureReason,
} = require('@librechat/api');

/**
 * Which endpoints a failed turn proved dead, and the probe that un-greys them.
 * In-process on purpose: a restart forgets the marks and the next failure re-learns them,
 * so nothing here has to agree with another process or outlive the deployment.
 */

/** The classes that mean the provider itself is out, not the conversation. */
const DEAD_REASONS = new Set(['out_of_balance', 'invalid_key']);

/** Staging shortens it (`LETIBOT_REPROBE_INTERVAL_MS`) so a spec can watch a provider come back. */
const DEFAULT_REPROBE_INTERVAL_MS = 10 * 60 * 1000;
const PROBE_TIMEOUT_MS = 5000;

/** @type {Map<string, {unavailable: true, reason: string, since: number, model?: string}>} */
const marks = new Map();
/** @type {Map<string, Promise<string>>} One probe per endpoint, whoever asks. */
const inFlight = new Map();
/** The endpoint config the server last served: the addresses and keys a probe can use. */
let servedConfig = {};
let autoTimer = null;

function statusToReason(status) {
  if (status === 401 || status === 403) {
    return 'invalid_key';
  }
  if (status === 402) {
    return 'out_of_balance';
  }
  return null;
}

/**
 * A turn failed on `endpoint`. Grey it only when the class says the provider is out:
 * a rate limit or a bad minute leaves the endpoint selectable. `model` is the one that
 * failed, so a probe later asks for it and not for whatever the endpoint lists first.
 * @returns {boolean} whether the endpoint is now marked
 */
function noteTurnFailure({ endpoint, reason, model } = {}) {
  if (!endpoint || !DEAD_REASONS.has(reason)) {
    return false;
  }
  const existing = marks.get(endpoint);
  if (existing) {
    existing.reason = reason;
    if (model) {
      existing.model = model;
    }
  } else {
    marks.set(endpoint, {
      unavailable: true,
      reason,
      since: Date.now(),
      ...(model ? { model } : {}),
    });
  }
  logger.warn(`[endpoints] ${endpoint} marked unavailable: ${reason}`);
  return true;
}

/**
 * A turn failed with `error`: grey the endpoint only when the failure class names the provider
 * itself. The class is the same one the error copy on screen is written from, so a greyed picker
 * and the sentence under it can never disagree.
 * @returns {boolean} whether the endpoint is now marked
 */
function noteTurnError({ endpoint, model, error } = {}) {
  if (!endpoint) {
    return false;
  }
  return noteTurnFailure({
    endpoint,
    model,
    reason: getUpstreamFailureReason(error, getSafeErrorMetadata(error).status),
  });
}

/**
 * A turn the provider answered, with no error part and not stopped: a chat that stayed on a
 * marked endpoint just proved the mark stale, the way the probe would have.
 * @returns {boolean} whether a mark was lifted
 */
function noteTurnSucceeded({ endpoint, contentParts = [], aborted = false } = {}) {
  if (aborted || !endpoint || !marks.has(endpoint)) {
    return false;
  }
  if (contentParts.some((part) => part?.type === ContentTypes.ERROR)) {
    return false;
  }
  clearUnavailable(endpoint);
  return true;
}

function clearUnavailable(endpoint) {
  if (marks.delete(endpoint)) {
    logger.info(`[endpoints] ${endpoint} is selectable again`);
  }
}

function getAvailabilityState(endpoint) {
  const state = marks.get(endpoint);
  return state ? { ...state } : undefined;
}

function getAvailabilityMap() {
  const map = {};
  for (const [endpoint, state] of marks) {
    map[endpoint] = { ...state };
  }
  return map;
}

/** Whether anything at all is marked: the only reason a request would spend a probe. */
function anyUnavailable() {
  return marks.size > 0;
}

/** One field per endpoint: the picker greys what this carries and shows its reason. */
function decorateEndpoints(config) {
  if (marks.size === 0) {
    return config ?? {};
  }
  const decorated = {};
  for (const [endpoint, endpointConfig] of Object.entries(config ?? {})) {
    const state = marks.get(endpoint);
    decorated[endpoint] = state
      ? {
          ...endpointConfig,
          availability: {
            unavailable: true,
            reason: state.reason,
            since: state.since,
          },
        }
      : endpointConfig;
  }
  return decorated;
}

/** @param {Object} config the endpoints config being served, kept so a probe has an address. */
function rememberServedConfig(config) {
  if (config && Object.keys(config).length > 0) {
    servedConfig = config;
  }
}

/** The first model an endpoint lists: where the failed model is unknown, a probe asks for it. */
function firstListedModel(config) {
  const models = config?.models;
  if (Array.isArray(models)) {
    return models[0];
  }
  if (Array.isArray(models?.default)) {
    return models.default[0];
  }
  return undefined;
}

/**
 * Ask one endpoint whether it is back: one token on the model that failed. The model list is
 * no answer to the question a mark asks: it says 200 to a key that is out of balance and, on
 * some providers, to no key at all. A completion is the call that spends the balance.
 * @returns {Promise<'cleared'|'kept'|'unreachable'|'skipped'>}
 */
async function probeEndpoint({ endpoint, config, model, fetchImpl, timeoutMs = PROBE_TIMEOUT_MS }) {
  const baseURL = (extractEnvVariable(config?.baseURL) || '').replace(/\/+$/, '');
  const apiKey = extractEnvVariable(config?.apiKey);
  const askedModel = model ?? firstListedModel(config);
  if (!baseURL || !apiKey || apiKey === 'user_provided' || !askedModel) {
    return 'skipped';
  }

  let response;
  try {
    response = await fetchImpl(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: askedModel,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return 'unreachable';
  }
  if (response.status >= 200 && response.status < 300) {
    clearUnavailable(endpoint);
    return 'cleared';
  }
  /* Still out, or out for another reason than before: the mark carries the latest one. */
  const reason = statusToReason(response.status);
  if (reason) {
    noteTurnFailure({ endpoint, reason, model: askedModel });
  }
  return 'kept';
}

/**
 * Where a probe finds an endpoint's address and key. A built-in provider's are in the served
 * config, returned at once; a custom endpoint's are not in the config served to browsers (client
 * fields only), so they come from the app config, resolved the way a turn resolves them.
 */
function probeConfigOf(endpoint, config) {
  const served = config?.[endpoint];
  if (served?.baseURL && served?.apiKey) {
    return served;
  }
  return (async () => {
    try {
      const { getAppConfig } = require('~/server/services/Config/app');
      return getCustomEndpointConfig({ endpoint, appConfig: await getAppConfig() }) ?? served;
    } catch {
      return served;
    }
  })();
}

/**
 * Probe every marked endpoint. Concurrent callers share one probe per endpoint.
 * @returns {Promise<Object.<string, string>>} the outcome per marked endpoint
 */
async function reprobe({ endpointsConfig, fetchImpl = globalThis.fetch, timeoutMs } = {}) {
  const config = endpointsConfig ?? servedConfig;
  const outcomes = {};
  await Promise.all(
    [...marks.keys()].map(async (endpoint) => {
      const already = inFlight.get(endpoint);
      if (already) {
        outcomes[endpoint] = await already;
        return;
      }
      const ask = (resolved) =>
        probeEndpoint({
          endpoint,
          config: resolved,
          model: marks.get(endpoint)?.model,
          fetchImpl,
          timeoutMs,
        });
      const resolved = probeConfigOf(endpoint, config);
      const probe = (resolved instanceof Promise ? resolved.then(ask) : ask(resolved))
        .catch((err) => {
          logger.warn(`[endpoints] probe of ${endpoint} failed: ${err?.message ?? err}`);
          return 'unreachable';
        })
        .finally(() => inFlight.delete(endpoint));
      inFlight.set(endpoint, probe);
      outcomes[endpoint] = await probe;
    }),
  );
  return outcomes;
}

/** An administrator's request re-probes now, so the view that reports the state is the freshest. */
async function reprobeForAdmin({ isAdmin, endpointsConfig, fetchImpl } = {}) {
  if (!isAdmin || marks.size === 0) {
    return {};
  }
  return reprobe({ endpointsConfig, fetchImpl });
}

function reprobeIntervalMs() {
  const override = Number(process.env.LETIBOT_REPROBE_INTERVAL_MS);
  return Number.isFinite(override) && override > 0 ? override : DEFAULT_REPROBE_INTERVAL_MS;
}

/**
 * Re-probe on the interval, without anyone asking. The probe uses the config the server last
 * served, which is where a marked endpoint's address and key come from.
 */
function startAutoReprobe({ probe, intervalMs } = {}) {
  stopAutoReprobe();
  const run = probe ?? (() => reprobe({ endpointsConfig: servedConfig }));
  autoTimer = setInterval(() => {
    Promise.resolve(run()).catch((err) =>
      logger.warn(`[endpoints] scheduled probe failed: ${err?.message ?? err}`),
    );
  }, intervalMs ?? reprobeIntervalMs());
  autoTimer.unref?.();
}

function stopAutoReprobe() {
  if (autoTimer) {
    clearInterval(autoTimer);
    autoTimer = null;
  }
}

/** Tests only: forget every mark and the config snapshot. */
function resetAvailability() {
  marks.clear();
  inFlight.clear();
  servedConfig = {};
  stopAutoReprobe();
}

module.exports = {
  DEAD_REASONS,
  DEFAULT_REPROBE_INTERVAL_MS,
  PROBE_TIMEOUT_MS,
  noteTurnFailure,
  noteTurnError,
  noteTurnSucceeded,
  clearUnavailable,
  getAvailabilityState,
  getAvailabilityMap,
  anyUnavailable,
  decorateEndpoints,
  rememberServedConfig,
  probeEndpoint,
  reprobe,
  reprobeForAdmin,
  startAutoReprobe,
  stopAutoReprobe,
  resetAvailability,
};
