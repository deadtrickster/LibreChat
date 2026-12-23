const { logger } = require('@librechat/data-schemas');
const { EModelEndpoint } = require('librechat-data-provider');

/** The paying user must be able to view the agent a persona runs on. */
async function canUseAgent(user, agent) {
  if (String(agent.author) === String(user?.id)) {
    return true;
  }
  const { ResourceType, PermissionBits } = require('librechat-data-provider');
  const { checkPermission } = require('~/server/services/PermissionService');
  return checkPermission({
    userId: user?.id,
    role: user?.role,
    resourceType: ResourceType.AGENT,
    resourceId: agent._id,
    requiredPermission: PermissionBits.VIEW,
  });
}

/**
 * Resolves an endpoint/model (or a saved agent) to a provider LLM config the same way
 * LibreChat's title generation does, with the paying user's keys. `background` marks a
 * call no person is waiting on (the memory extractor, the speak decision).
 */
async function resolveLlm({ user, endpoint, model, agentId, override, background = false }) {
  const { getProviderConfig } = require('@librechat/api');
  const { getAppConfig } = require('~/server/services/Config');
  const db = require('~/models');
  const appConfig = await getAppConfig({ role: user?.role, tenantId: user?.tenantId });

  let provider = endpoint;
  let modelParameters = { model };
  let agentInstructions = '';
  if (agentId) {
    const agent = await db.getAgent({ id: agentId });
    if (!agent || !(await canUseAgent(user, agent))) {
      throw new Error(`Agent ${agentId} not found`);
    }
    provider = agent.provider;
    modelParameters = { ...(agent.model_parameters ?? {}), model: agent.model };
    agentInstructions = agent.instructions ?? '';
  }
  if (override?.endpoint && override?.model) {
    provider = override.endpoint;
    modelParameters = { model: override.model };
  }
  if (!provider || provider === EModelEndpoint.agents) {
    throw new Error('Persona has no provider');
  }

  const providerConfig = getProviderConfig({ provider, appConfig });
  const options = await providerConfig.getOptions({
    req: { user, config: appConfig, body: {} },
    endpoint: provider,
    model_parameters: modelParameters,
    db: { getUserKey: db.getUserKey, getUserKeyValues: db.getUserKeyValues },
    background,
  });
  const llmConfig = {
    ...options.llmConfig,
    provider: options.provider ?? providerConfig.overrideProvider ?? provider,
  };
  if (options.configOptions) {
    llmConfig.configuration = options.configOptions;
  }
  return { llmConfig, agentInstructions };
}

function toLangChain(messages) {
  const { HumanMessage, AIMessage } = require('@librechat/agents/langchain/messages');
  return messages.map((m) =>
    m.role === 'assistant' ? new AIMessage(m.content) : new HumanMessage(m.content),
  );
}

function contentText(content) {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .filter((part) => part?.type === 'text')
    .map((part) => (typeof part.text === 'string' ? part.text : (part.text?.value ?? '')))
    .join('')
    .trim();
}

/** Text parts of a message delta, for live streaming. */
function deltaText(data) {
  const parts = data?.delta?.content;
  if (!Array.isArray(parts)) {
    return '';
  }
  return parts
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('');
}

/**
 * One persona generation through the agents SDK Run, as LibreChat's memory agent runs:
 * a standard graph with the given tools, text out. With `onToken` the model streams and
 * each text delta is handed on as it arrives.
 */
async function runGeneration({
  llm,
  instructions,
  messages,
  tools = [],
  runId,
  user,
  conversationId,
  signal,
  onToken,
}) {
  const { Run } = require('@librechat/agents');
  const streaming = typeof onToken === 'function';
  const llmConfig = streaming
    ? { ...llm.llmConfig, streaming: true, maxRetries: 1 }
    : { ...llm.llmConfig, streaming: false, disableStreaming: true, maxRetries: 1 };
  if (streaming) {
    delete llmConfig.disableStreaming;
  }
  const run = await Run.create({
    runId,
    ...(streaming && {
      customHandlers: {
        on_message_delta: {
          handle: (_event, data) => {
            const text = deltaText(data);
            if (text) {
              onToken(text);
            }
          },
        },
      },
    }),
    graphConfig: {
      type: 'standard',
      llmConfig,
      tools,
      instructions: [llm.agentInstructions, instructions].filter(Boolean).join('\n\n'),
      /* After a memory tool the model goes on to answer; ending there left half a reply. */
      toolEnd: false,
    },
    returnContent: true,
  });
  const content = await run.processStream(
    { messages: toLangChain(messages) },
    {
      ...(signal && { signal }),
      runName: 'PersonaRun',
      configurable: { user_id: String(user?.id ?? ''), thread_id: conversationId },
      streamMode: 'values',
      recursionLimit: tools.length > 0 ? 12 : 3,
      version: 'v2',
    },
  );
  return contentText(content);
}

/** Default generation layer; tests replace it. */
function createGenerator() {
  return {
    /** Addressed directly, the persona answers on its fast model when it has one. */
    async reply({
      persona,
      user,
      prompt,
      tools,
      conversationId,
      runId,
      signal,
      addressed,
      onToken,
    }) {
      const fast = addressed && persona.fast?.endpoint && persona.fast?.model ? persona.fast : null;
      const llm = await resolveLlm({ user, ...persona, override: fast });
      return runGeneration({
        llm,
        ...prompt,
        tools,
        runId,
        user,
        conversationId,
        signal,
        onToken,
      });
    },
    /** Plain prompt in, text out; PersonaMemory's extractor runs on it. */
    async complete({ persona, user, prompt, target, runId, conversationId }) {
      const model = target?.endpoint && target?.model ? target : persona;
      const llm = await resolveLlm({ user, ...model, agentId: model.agentId, background: true });
      llm.agentInstructions = '';
      return runGeneration({
        llm,
        instructions: '',
        messages: [{ role: 'user', content: prompt }],
        tools: [],
        runId,
        user,
        conversationId,
      });
    },
    async decide({ persona, user, prompt, decider, conversationId, runId, signal }) {
      const target = decider?.endpoint && decider?.model ? decider : persona;
      const llm = await resolveLlm({ user, ...target, agentId: target.agentId, background: true });
      llm.agentInstructions = '';
      try {
        return await runGeneration({
          llm,
          ...prompt,
          tools: [],
          runId,
          user,
          conversationId,
          signal,
        });
      } catch (error) {
        logger.warn('[Personas] speak decision failed', error?.message);
        return '';
      }
    },
  };
}

module.exports = { resolveLlm, runGeneration, createGenerator, contentText };
