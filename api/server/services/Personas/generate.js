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
 * LibreChat's title generation does, with the paying user's keys.
 */
async function resolveLlm({ user, endpoint, model, agentId }) {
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
  if (!provider || provider === EModelEndpoint.agents) {
    throw new Error('Persona has no provider');
  }

  const providerConfig = getProviderConfig({ provider, appConfig });
  const options = await providerConfig.getOptions({
    req: { user, config: appConfig, body: {} },
    endpoint: provider,
    model_parameters: modelParameters,
    db: { getUserKey: db.getUserKey, getUserKeyValues: db.getUserKeyValues },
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

/**
 * One persona generation through the agents SDK Run, as LibreChat's memory agent runs:
 * a standard graph with the given tools, non-streaming, text out.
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
}) {
  const { Run } = require('@librechat/agents');
  const run = await Run.create({
    runId,
    graphConfig: {
      type: 'standard',
      llmConfig: { ...llm.llmConfig, streaming: false, disableStreaming: true, maxRetries: 1 },
      tools,
      instructions: [llm.agentInstructions, instructions].filter(Boolean).join('\n\n'),
      toolEnd: true,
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
    async reply({ persona, user, prompt, tools, conversationId, runId, signal }) {
      const llm = await resolveLlm({ user, ...persona });
      return runGeneration({ llm, ...prompt, tools, runId, user, conversationId, signal });
    },
    /** Plain prompt in, text out; PersonaMemory's extractor runs on it. */
    async complete({ persona, user, prompt, target, runId, conversationId }) {
      const model = target?.endpoint && target?.model ? target : persona;
      const llm = await resolveLlm({ user, ...model, agentId: model.agentId });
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
      const llm = await resolveLlm({ user, ...target, agentId: target.agentId });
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
