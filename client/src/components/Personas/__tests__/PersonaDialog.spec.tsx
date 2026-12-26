import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '@testing-library/react';
import PersonaDialog from '../PersonaDialog';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } }),
}));

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
jest.mock('librechat-data-provider/react-query', () => ({
  useCreatePersonaMutation: () => ({ mutateAsync: mockCreate, isLoading: false }),
  useUpdatePersonaMutation: () => ({ mutateAsync: mockUpdate, isLoading: false }),
}));
jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({
    data: {
      openAI: { order: 0 },
      local: { type: 'custom', order: 1 },
      agents: { order: 2 },
      Mock: { type: 'custom', order: 3 },
    },
  }),
  useListAgentsQuery: () => ({ data: { data: [{ id: 'agent_1', name: 'Oracle agent' }] } }),
  useVoicesQuery: () => ({
    data: ['ru-silero-xenia', 'ru-male', 'en-heart', 'de-female', 'de-male'],
  }),
}));
jest.mock('~/data-provider/Endpoints/models', () => ({
  useModelCatalog: () => ({
    data: {
      openAI: ['gpt-4.1', 'gpt-4.1-mini'],
      local: ['qwen'],
      Mock: ['mock-chat'],
    },
  }),
}));
const mockSpeak = jest.fn();
jest.mock('~/hooks/Audio/personaSpeaker', () => ({
  personaSpeaker: { stop: jest.fn() },
  speakPersonaText: (...args: unknown[]) => mockSpeak(...args),
}));

describe('PersonaDialog', () => {
  beforeEach(() => {
    mockCreate.mockResolvedValue({ personaId: 'p1', homeConversationId: 'h1' });
  });

  test('creates a persona with a name, model and instructions', async () => {
    const user = userEvent.setup();
    const onOpenChange = jest.fn();
    const onSaved = jest.fn();
    render(<PersonaDialog open onOpenChange={onOpenChange} onSaved={onSaved} />);

    const submit = screen.getByRole('button', { name: 'com_ui_create' });
    expect(submit).toBeDisabled();

    await user.type(screen.getByLabelText('com_ui_name'), 'Neo');
    await user.type(screen.getByLabelText('com_ui_persona_avatar'), '/images/neo.png');
    expect(screen.queryByRole('option', { name: 'agents' })).toBeNull();
    await user.selectOptions(screen.getByLabelText('com_ui_persona_endpoint'), 'local');
    await user.selectOptions(screen.getByLabelText('com_ui_model'), 'qwen');
    await user.type(screen.getByLabelText('com_ui_persona_instructions'), 'You doubt everything.');
    await user.selectOptions(screen.getByLabelText('com_ui_persona_fast_endpoint'), 'local');
    await user.selectOptions(screen.getByLabelText('com_ui_persona_fast_model'), 'qwen');
    await user.click(submit);

    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith({
        name: 'Neo',
        handle: 'Neo',
        aliases: ['Neo'],
        avatar: '/images/neo.png',
        instructions: 'You doubt everything.',
        endpoint: 'local',
        endpointType: 'custom',
        model: 'qwen',
        agentId: null,
        fast: { endpoint: 'local', model: 'qwen', endpointType: 'custom' },
      }),
    );
    expect(onSaved).toHaveBeenCalledWith({ personaId: 'p1', homeConversationId: 'h1' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('a voice per language is saved with the persona and previewed in its language', async () => {
    const user = userEvent.setup();
    render(<PersonaDialog open onOpenChange={jest.fn()} />);
    await user.type(screen.getByLabelText('com_ui_name'), 'Vega');
    await user.selectOptions(screen.getByLabelText('com_ui_persona_endpoint'), 'local');
    await user.selectOptions(screen.getByLabelText('com_ui_model'), 'qwen');

    const ru = screen.getByLabelText('Русский');
    expect([...(ru as HTMLSelectElement).options].map((o) => o.value)).toEqual([
      '',
      'ru-silero-xenia',
      'ru-male',
    ]);
    await user.selectOptions(ru, 'ru-silero-xenia');
    await user.selectOptions(screen.getByLabelText('Deutsch'), 'de-female');
    await user.click(screen.getByRole('button', { name: 'com_ui_persona_voice_preview Deutsch' }));
    expect(mockSpeak).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hallo! Ich heiße Vega.', voices: { all: 'de-female' } }),
    );

    await user.click(screen.getByRole('button', { name: 'com_ui_create' }));
    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Vega',
          voices: { ru: 'ru-silero-xenia', de: 'de-female' },
        }),
      ),
    );
  });

  test('an agent persona sends only the agent', async () => {
    const user = userEvent.setup();
    render(<PersonaDialog open onOpenChange={jest.fn()} />);
    await user.type(screen.getByLabelText('com_ui_name'), 'Oracle');
    await user.click(screen.getByLabelText('com_ui_persona_agent'));
    // The first select is the agent's; the voice selects follow it.
    await user.selectOptions(screen.getAllByRole('combobox')[0], 'agent_1');
    await user.click(screen.getByRole('button', { name: 'com_ui_create' }));
    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith({
        name: 'Oracle',
        handle: 'Oracle',
        aliases: ['Oracle'],
        avatar: null,
        instructions: '',
        agentId: 'agent_1',
        fast: null,
      }),
    );
  });

  test('a display name with spaces is saved with a handle and aliases', async () => {
    const user = userEvent.setup();
    render(<PersonaDialog open onOpenChange={jest.fn()} />);
    await user.type(screen.getByLabelText('com_ui_name'), 'Mister Darwin Strix');
    await user.type(screen.getByLabelText('com_ui_persona_handle'), 'Darwin');
    await user.type(screen.getByLabelText('com_ui_persona_aliases'), 'Darwin, Дарвин, Strix');
    await user.selectOptions(screen.getByLabelText('com_ui_persona_endpoint'), 'openAI');
    await user.selectOptions(screen.getByLabelText('com_ui_model'), 'gpt-4.1');
    await user.click(screen.getByRole('button', { name: 'com_ui_create' }));
    await waitFor(() =>
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Mister Darwin Strix',
          handle: 'Darwin',
          aliases: ['Darwin', 'Дарвин', 'Strix'],
        }),
      ),
    );
  });

  test('a handle with a space cannot be saved', async () => {
    const user = userEvent.setup();
    render(<PersonaDialog open onOpenChange={jest.fn()} />);
    await user.type(screen.getByLabelText('com_ui_name'), 'Agent Smith');
    await user.type(screen.getByLabelText('com_ui_persona_handle'), 'two words');
    await user.selectOptions(screen.getByLabelText('com_ui_persona_endpoint'), 'openAI');
    await user.selectOptions(screen.getByLabelText('com_ui_model'), 'gpt-4.1');
    expect(screen.getByRole('button', { name: 'com_ui_create' })).toBeDisabled();
  });

  test("the model list is the chosen endpoint's, fetched when the dialog opens", async () => {
    const user = userEvent.setup();
    render(<PersonaDialog open onOpenChange={jest.fn()} />);
    await user.selectOptions(screen.getByLabelText('com_ui_persona_endpoint'), 'Mock');
    const model = screen.getByLabelText('com_ui_model') as HTMLSelectElement;
    expect([...model.options].map((option) => option.value)).toContain('mock-chat');
  });

  test('editing saves through update with the persona id', async () => {
    const user = userEvent.setup();
    mockUpdate.mockResolvedValue({ personaId: 'p1' });
    render(
      <PersonaDialog
        open
        onOpenChange={jest.fn()}
        persona={{
          personaId: 'p1',
          owner: 'u1',
          name: 'Neo',
          avatar: null,
          homeConversationId: 'h1',
          endpoint: 'openAI',
          model: 'gpt-4.1',
          agentId: null,
          instructions: 'old',
        }}
      />,
    );
    const instructions = screen.getByLabelText('com_ui_persona_instructions');
    await user.clear(instructions);
    await user.type(instructions, 'new');
    await user.click(screen.getByRole('button', { name: 'com_ui_save' }));
    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith({
        personaId: 'p1',
        spec: expect.objectContaining({ name: 'Neo', instructions: 'new', model: 'gpt-4.1' }),
      }),
    );
  });
});
