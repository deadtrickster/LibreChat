import { createRequire } from 'node:module';

/** A GLM (Z.ai) endpoint, as the model name or the configured base URL says. */
export type GlmEndpointTarget = {
  model?: string | null;
  baseURL?: string | null;
};

const GLM_MODEL_NAME = /^glm(?:[.-]|$)/i;
const GLM_HOST = /(?:^|\.)(?:z\.ai|bigmodel\.cn)$/i;

/**
 * Whether the model name is a GLM one. A routing prefix (`zhipu/glm-5.4`,
 * `vllm/release/glm-5-2`) is stripped so gateways count too.
 */
export function isGlmModel(model?: string | null): boolean {
  if (typeof model !== 'string') {
    return false;
  }
  const name = model
    .trim()
    .replace(/^~/, '')
    .split('/')
    .pop()
    ?.trim();
  return name != null && GLM_MODEL_NAME.test(name);
}

/** Whether the base URL points at Zhipu's own API (`api.z.ai`, `open.bigmodel.cn`). */
export function isGlmBaseURL(baseURL?: string | null): boolean {
  if (typeof baseURL !== 'string' || baseURL.length === 0) {
    return false;
  }
  try {
    return GLM_HOST.test(new URL(baseURL).hostname);
  } catch {
    return false;
  }
}

export function isGlmEndpoint(target: GlmEndpointTarget): boolean {
  return isGlmModel(target.model) || isGlmBaseURL(target.baseURL);
}

type Delta = Record<string, unknown> & { role?: unknown };

type CompletionsProto = {
  _convertCompletionsDeltaToBaseMessageChunk: (
    this: { model?: unknown; clientConfig?: { baseURL?: unknown } },
    delta: Delta,
    rawResponse: unknown,
    defaultRole?: string,
  ) => unknown;
};

/** The @langchain/openai `ChatOpenAICompletions` prototype @librechat/agents extends. */
function resolveCompletionsProto(): CompletionsProto | null {
  const fromApp = () => createRequire(__filename);
  try {
    const appRequire = fromApp();
    const agentsEntry = appRequire.resolve('@librechat/agents/llm/openai');
    const agentsRequire = createRequire(agentsEntry);
    const mod = agentsRequire('@langchain/openai') as {
      ChatOpenAICompletions?: { prototype?: CompletionsProto };
    };
    const proto = mod.ChatOpenAICompletions?.prototype;
    if (proto != null && typeof proto._convertCompletionsDeltaToBaseMessageChunk === 'function') {
      return proto;
    }
  } catch {
    // Resolution is best effort: a tree without node_modules keeps upstream behaviour.
  }
  return null;
}

let installed = false;

/**
 * GLM 5.4 streams a tool call made with no preamble as a FIRST delta that carries no
 * `role`. @langchain/openai builds a `ChatMessageChunk` for it, and `ChatMessageChunk.concat`
 * drops `tool_call_chunks`, so the aggregated message has no `tool_calls`: the agent loop
 * never runs the tool and the turn ends silently empty. Defaulting the role to `assistant`
 * for GLM doors restores the call (letibot's accumulator, crates/provider/src/openai.rs,
 * reads `delta.tool_calls` without looking at `role` at all). Every other door is untouched:
 * the check runs per chunk against the model the endpoint configured.
 */
export function installGlmStreamCompat(): void {
  if (installed) {
    return;
  }
  const proto = resolveCompletionsProto();
  if (proto == null) {
    return;
  }
  installed = true;
  const original = proto._convertCompletionsDeltaToBaseMessageChunk;
  proto._convertCompletionsDeltaToBaseMessageChunk = function (delta, rawResponse, defaultRole) {
    const isGlmDoor = isGlmEndpoint({
      model: typeof this.model === 'string' ? this.model : undefined,
      baseURL: typeof this.clientConfig?.baseURL === 'string' ? this.clientConfig.baseURL : undefined,
    });
    if (isGlmDoor && defaultRole == null && delta != null && delta.role == null) {
      return original.call(this, { ...delta, role: 'assistant' }, rawResponse, defaultRole);
    }
    return original.call(this, delta, rawResponse, defaultRole);
  };
}
