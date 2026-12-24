/**
 * The one model call tier 1 makes: an OpenAI-compatible chat completion on the custom endpoint
 * named by ASSISTANT_ENDPOINT, with tools. Called directly rather than through the agents
 * runtime, so one request is one round trip and its latency is measured as such.
 */
const { logger } = require('@librechat/data-schemas');

const TIMEOUT_MS = Number(process.env.ASSISTANT_LLM_TIMEOUT_MS) || 20_000;
/** LangChain-only keys an endpoint's addParams may carry; they mean nothing on the wire. */
const CLIENT_ONLY = new Set(['maxRetries', 'streaming', 'timeout']);

async function endpointConfig(user) {
  const { getCustomEndpointConfig } = require('@librechat/api');
  const { getAppConfig } = require('~/server/services/Config');
  const name = process.env.ASSISTANT_ENDPOINT;
  const appConfig = await getAppConfig({ role: user?.role, tenantId: user?.tenantId });
  const cfg = getCustomEndpointConfig({ endpoint: name, appConfig });
  if (!cfg?.baseURL) {
    throw new Error(`assistant endpoint ${name} is not a custom endpoint with a baseURL`);
  }
  const apiKey = cfg.apiKey && cfg.apiKey !== 'user_provided' ? cfg.apiKey : null;
  const extra = {};
  for (const [key, value] of Object.entries(cfg.addParams ?? {})) {
    if (!CLIENT_ONLY.has(key)) {
      extra[key] = value;
    }
  }
  return { baseURL: String(cfg.baseURL).replace(/\/+$/, ''), apiKey, extra };
}

/**
 * One completion. Returns `{message, ms, usage}`; `message` is the assistant message with any
 * `tool_calls`. `fetchImpl` is for tests.
 */
async function complete({ user, messages, tools, maxTokens = 400, fetchImpl = fetch, config }) {
  const { baseURL, apiKey, extra } = config ?? (await endpointConfig(user));
  const body = {
    model: process.env.ASSISTANT_MODEL,
    messages,
    temperature: 0.2,
    max_tokens: maxTokens,
    stream: false,
    ...extra,
    ...(tools?.length && { tools, tool_choice: 'auto' }),
  };
  const started = Date.now();
  const response = await fetchImpl(`${baseURL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    logger.warn('[assistant] model call failed', { status: response.status });
    throw Object.assign(new Error(`model answered ${response.status}`), {
      status: response.status,
      detail: text.slice(0, 200),
    });
  }
  const json = await response.json();
  const message = json?.choices?.[0]?.message ?? { role: 'assistant', content: '' };
  return { message, ms: Date.now() - started, usage: json?.usage ?? null };
}

module.exports = { complete, endpointConfig };
