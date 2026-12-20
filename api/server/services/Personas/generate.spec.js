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

const { runGeneration, resolveLlm } = require('./generate');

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
});
