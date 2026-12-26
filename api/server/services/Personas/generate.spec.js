const mockCreate = jest.fn();
const mockProcessStream = jest.fn();
jest.mock('@librechat/agents', () => ({
  Run: { create: (...args) => mockCreate(...args) },
}));
jest.mock('@librechat/agents/langchain/messages', () => ({
  HumanMessage: class {
    constructor(content) {
      this.type = 'human';
      this.content = content;
    }
  },
  AIMessage: class {
    constructor(content) {
      this.type = 'ai';
      this.content = content;
    }
  },
}));

const mockGetAgent = jest.fn();
const mockCheckPermission = jest.fn();
const mockGetOptions = jest.fn();
jest.mock('~/models', () => ({
  getAgent: (...args) => mockGetAgent(...args),
  getUserKey: jest.fn(),
  getUserKeyValues: jest.fn(),
}));
jest.mock('~/server/services/PermissionService', () => ({
  checkPermission: (...args) => mockCheckPermission(...args),
}));
jest.mock('~/server/services/Config', () => ({ getAppConfig: async () => ({}) }));
jest.mock('@librechat/api', () => ({
  getProviderConfig: () => ({ getOptions: mockGetOptions, overrideProvider: 'openAI' }),
}));

const { runGeneration, resolveLlm, createGenerator } = require('./generate');

describe('persona generation', () => {
  beforeEach(() => {
    mockProcessStream.mockResolvedValue([
      { type: 'tool_call', tool_call: {} },
      { type: 'text', text: 'There is no spoon.' },
    ]);
    mockCreate.mockResolvedValue({ processStream: mockProcessStream });
  });

  test('runs one standard graph with the tools, instructions and messages', async () => {
    const tool = { name: 'memory_recall' };
    const text = await runGeneration({
      llm: {
        llmConfig: { provider: 'openAI', model: 'gpt-4.1' },
        agentInstructions: 'Agent base.',
      },
      instructions: 'Persona part.',
      messages: [
        { role: 'user', content: 'Morpheus: hi' },
        { role: 'assistant', content: 'yo' },
      ],
      tools: [tool],
      runId: 'r1',
      user: { id: 'owner-1' },
      conversationId: 'c1',
    });
    expect(text).toBe('There is no spoon.');
    const { graphConfig, runId } = mockCreate.mock.calls[0][0];
    expect(runId).toBe('r1');
    expect(graphConfig).toMatchObject({
      type: 'standard',
      tools: [tool],
      instructions: 'Agent base.\n\nPersona part.',
      toolEnd: false,
      llmConfig: { provider: 'openAI', model: 'gpt-4.1', streaming: false, disableStreaming: true },
    });
    const [inputs, config] = mockProcessStream.mock.calls[0];
    expect(inputs.messages.map((m) => [m.type, m.content])).toEqual([
      ['human', 'Morpheus: hi'],
      ['ai', 'yo'],
    ]);
    expect(config.configurable).toEqual({ user_id: 'owner-1', thread_id: 'c1' });
  });

  test('an agent persona runs only on an agent the paying user can view', async () => {
    mockGetAgent.mockResolvedValue({
      _id: 'oid',
      id: 'agent_1',
      author: 'someone-else',
      provider: 'anthropic',
      model: 'claude',
      model_parameters: { temperature: 0.2 },
      instructions: 'Agent base.',
    });
    mockCheckPermission.mockResolvedValue(false);
    await expect(
      resolveLlm({ user: { id: 'owner-1', role: 'USER' }, agentId: 'agent_1' }),
    ).rejects.toThrow('not found');
    expect(mockGetOptions).not.toHaveBeenCalled();

    mockCheckPermission.mockResolvedValue(true);
    mockGetOptions.mockResolvedValue({ llmConfig: { model: 'claude' }, provider: 'anthropic' });
    const llm = await resolveLlm({ user: { id: 'owner-1', role: 'USER' }, agentId: 'agent_1' });
    expect(llm).toEqual({
      llmConfig: { model: 'claude', provider: 'anthropic' },
      agentInstructions: 'Agent base.',
    });
    expect(mockGetOptions.mock.calls[0][0]).toMatchObject({
      endpoint: 'anthropic',
      model_parameters: { temperature: 0.2, model: 'claude' },
    });
  });

  test('with onToken the model streams and each text delta is passed on', async () => {
    const seen = [];
    mockProcessStream.mockImplementationOnce(async () => {
      const handler = mockCreate.mock.calls[0][0].customHandlers.on_message_delta;
      await handler.handle('on_message_delta', {
        delta: { content: [{ type: 'text', text: 'Hi' }] },
      });
      await handler.handle('on_message_delta', { delta: { content: [{ type: 'tool_call' }] } });
      await handler.handle('on_message_delta', {
        delta: { content: [{ type: 'text', text: '!' }] },
      });
      return [{ type: 'text', text: 'Hi!' }];
    });
    const text = await runGeneration({
      llm: { llmConfig: { provider: 'openAI', model: 'm' } },
      instructions: '',
      messages: [{ role: 'user', content: 'hi' }],
      onToken: (delta) => seen.push(delta),
    });
    expect(text).toBe('Hi!');
    expect(seen).toEqual(['Hi', '!']);
    const { graphConfig } = mockCreate.mock.calls[0][0];
    expect(graphConfig.llmConfig.streaming).toBe(true);
    expect(graphConfig.llmConfig.disableStreaming).toBeUndefined();
  });

  test('an addressed reply runs on the persona fast model, others on its own', async () => {
    mockGetOptions.mockClear();
    mockGetOptions.mockResolvedValue({ llmConfig: { model: 'x' } });
    const persona = {
      name: 'Vega',
      endpoint: 'Big',
      model: 'slow-1',
      agentId: null,
      fast: { endpoint: 'Local', model: 'quick-1' },
    };
    const prompt = { instructions: '', messages: [{ role: 'user', content: 'hi' }] };
    const generator = createGenerator();
    await generator.reply({ persona, user: { id: 'u' }, prompt, addressed: true });
    await generator.reply({ persona, user: { id: 'u' }, prompt, addressed: false });
    expect(mockGetOptions.mock.calls.map(([a]) => [a.endpoint, a.model_parameters.model])).toEqual([
      ['Local', 'quick-1'],
      ['Big', 'slow-1'],
    ]);
  });
});
