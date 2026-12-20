const fixtures = require('~/server/services/Social/testUtils');

const mockSaveConvo = jest.fn(async () => ({}));
jest.mock('~/models', () => {
  const f = jest.requireActual('~/server/services/Social/testUtils');
  return {
    findUser: f.findUser,
    getUserById: f.getUserById,
    getConvo: f.getConvo,
    saveConvo: (...args) => mockSaveConvo(...args),
  };
});

const mockForgetPersona = jest.fn(async () => ({}));

const Social = require('~/server/services/Social');
const { createPersonasService } = require('./index');

const { users, conversations } = fixtures;
const A = users.alice._id;
const B = users.bob._id;
const GROUP = '44444444-4444-4444-8444-444444444444';

const describeArango = fixtures.testUrl ? describe : describe.skip;

const neoSpec = {
  name: 'Neo',
  avatar: '/images/neo.png',
  endpoint: 'openAI',
  model: 'gpt-4.1',
  instructions: 'You doubt everything.',
};

describeArango('Personas', () => {
  let dropDatabase;
  let service;

  beforeEach(() => {
    Social.resetConnection();
    dropDatabase = fixtures.useScratchDatabase();
    conversations.clear();
    conversations.set(GROUP, A);
    mockSaveConvo.mockClear();
    service = createPersonasService({ memory: () => ({ forgetPersona: mockForgetPersona }) });
  });

  afterEach(async () => {
    Social.resetConnection();
    await dropDatabase();
  });

  test('create makes the persona and its home conversation', async () => {
    const { personaId, homeConversationId, persona } = await service.createPersona(A, neoSpec);
    expect(personaId).toBeTruthy();
    expect(homeConversationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(persona).toMatchObject({ owner: A, name: 'Neo', model: 'gpt-4.1', agentId: null });
    expect(mockSaveConvo).toHaveBeenCalledWith(
      { userId: A },
      expect.objectContaining({
        conversationId: homeConversationId,
        title: 'Neo',
        endpoint: 'openAI',
        model: 'gpt-4.1',
        modelLabel: 'Neo',
        promptPrefix: expect.stringMatching(
          /^You doubt everything\.\n\nYou speak Russian, English and German\./,
        ),
        iconURL: '/images/neo.png',
      }),
      expect.anything(),
    );
    expect(await service.getPersona(personaId)).toMatchObject({ homeConversationId });
  });

  test('a fast model is kept, and the home chat runs on it', async () => {
    const fast = { endpoint: 'Local', model: 'quick-1', endpointType: 'custom' };
    const { personaId, homeConversationId } = await service.createPersona(A, {
      ...neoSpec,
      fast,
    });
    expect(await service.getPersona(personaId)).toMatchObject({ fast, model: 'gpt-4.1' });
    expect(mockSaveConvo.mock.calls[0][1]).toMatchObject({
      conversationId: homeConversationId,
      endpoint: 'Local',
      model: 'quick-1',
    });
    const cleared = await service.updatePersona(A, personaId, { fast: null });
    expect(cleared.fast).toBeNull();
    expect(mockSaveConvo.mock.calls[1][1]).toMatchObject({ endpoint: 'openAI', model: 'gpt-4.1' });
  });

  test('an agent persona gets an agents home conversation', async () => {
    const { homeConversationId } = await service.createPersona(A, {
      name: 'Oracle',
      agentId: 'agent_abc',
      instructions: '',
    });
    expect(mockSaveConvo.mock.calls[0][1]).toMatchObject({
      conversationId: homeConversationId,
      endpoint: 'agents',
      agent_id: 'agent_abc',
    });
  });

  test('create validates name and target', async () => {
    /* A display name may have spaces; punctuation it cannot hold is still refused. */
    await expect(service.createPersona(A, { ...neoSpec, name: 'Bad!' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(service.createPersona(A, { name: 'X', instructions: '' })).rejects.toMatchObject({
      status: 400,
    });
  });

  test('update, list and delete are owner-only', async () => {
    const { personaId, homeConversationId } = await service.createPersona(A, neoSpec);
    await expect(service.updatePersona(B, personaId, { name: 'Smith' })).rejects.toMatchObject({
      status: 404,
    });
    const updated = await service.updatePersona(A, personaId, { instructions: 'Calmer now.' });
    expect(updated.instructions).toBe('Calmer now.');
    expect(mockSaveConvo).toHaveBeenLastCalledWith(
      { userId: A },
      expect.objectContaining({
        conversationId: homeConversationId,
        promptPrefix: expect.stringMatching(/^Calmer now\./),
      }),
      expect.objectContaining({ noUpsert: true }),
    );
    expect((await service.listPersonas(A)).map((p) => p.name)).toEqual(['Neo']);
    expect(await service.listPersonas(B)).toEqual([]);
    await expect(service.deletePersona(B, personaId)).rejects.toMatchObject({ status: 404 });
    await service.deletePersona(A, personaId);
    expect(await service.getPersona(personaId)).toBeNull();
    expect(mockForgetPersona).toHaveBeenCalledWith(personaId);
  });

  test('voices are kept per language, replaced whole, and validated', async () => {
    const { personaId } = await service.createPersona(A, {
      ...neoSpec,
      voices: { ru: 'ru-silero-xenia', en: 'en-heart', fr: 'fr-x' },
    });
    expect((await service.getPersona(personaId)).voices).toEqual({
      ru: 'ru-silero-xenia',
      en: 'en-heart',
    });
    await service.updatePersona(A, personaId, { voices: { de: 'de-female' } });
    expect((await service.getPersona(personaId)).voices).toEqual({ de: 'de-female' });
    await service.updatePersona(A, personaId, { voices: null });
    expect((await service.getPersona(personaId)).voices).toBeNull();
    await expect(
      service.updatePersona(A, personaId, { voices: { ru: 'no spaces allowed' } }),
    ).rejects.toMatchObject({ status: 400 });
  });

  test('only the owner of both the conversation and the persona adds it', async () => {
    const { personaId } = await service.createPersona(A, neoSpec);
    const bobs = await service.createPersona(B, { ...neoSpec, name: 'Smith' });

    await expect(service.addPersona(GROUP, B, bobs.personaId)).rejects.toMatchObject({
      status: 404,
    });
    await expect(service.addPersona(GROUP, A, bobs.personaId)).rejects.toMatchObject({
      status: 404,
    });
    conversations.set('55555555-5555-4555-8555-555555555555', B);
    await expect(
      service.addPersona('55555555-5555-4555-8555-555555555555', A, personaId),
    ).rejects.toMatchObject({ status: 404 });

    const added = await service.addPersona(GROUP, A, personaId);
    expect(added).toMatchObject({ personaId, name: 'Neo' });
    expect(added.instructions).toBeUndefined();
    await expect(service.addPersona(GROUP, A, personaId)).rejects.toMatchObject({ status: 409 });
    await expect(service.removePersona(GROUP, B, personaId)).rejects.toMatchObject({ status: 403 });
  });

  test('personasIn lists the personas of a conversation; members see them as non-human', async () => {
    const neo = await service.createPersona(A, neoSpec);
    const trinity = await service.createPersona(A, { ...neoSpec, name: 'Trinity' });
    await service.addPersona(GROUP, A, neo.personaId);
    await service.addPersona(GROUP, A, trinity.personaId);

    const present = await service.personasIn(GROUP);
    expect(present.map((p) => p.name)).toEqual(['Neo', 'Trinity']);
    expect(present[0]).toMatchObject({ addedBy: A, homeConversationId: neo.homeConversationId });

    const members = await Social.listMembers(GROUP);
    expect(members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ personaId: neo.personaId, role: 'persona' }),
        expect.objectContaining({ userId: A, role: 'owner' }),
      ]),
    );
    expect(await service.conversationOwner(GROUP)).toBe(A);

    await service.removePersona(GROUP, A, neo.personaId);
    expect((await service.personasIn(GROUP)).map((p) => p.name)).toEqual(['Trinity']);
    await service.deletePersona(A, trinity.personaId);
    expect(await service.personasIn(GROUP)).toEqual([]);
  });

  test('a persona cannot join its own home conversation', async () => {
    const { personaId, homeConversationId } = await service.createPersona(A, neoSpec);
    conversations.set(homeConversationId, A);
    await expect(service.addPersona(homeConversationId, A, personaId)).rejects.toMatchObject({
      status: 409,
    });
  });

  test('floor settings persist and merge', async () => {
    await service.setFloor(GROUP, { settings: { paused: true }, lastSpokeAt: { neo: 1 } });
    await service.setFloor(GROUP, { settings: { budget: 2 }, lastSpokeAt: { trinity: 2 } });
    expect(await service.getFloor(GROUP)).toMatchObject({
      settings: { paused: true, budget: 2 },
      lastSpokeAt: { neo: 1, trinity: 2 },
    });
  });

  test('a persona has a display name, a handle and aliases, and defaults derive them', async () => {
    const darwin = await service.createPersona(A, {
      ...neoSpec,
      name: 'Mister Darwin Strix',
      handle: 'Darwin',
      aliases: ['Darwin', 'Дарвин', 'Strix', 'Стрикс', 'Mister Darwin', 'Мистер Дарвин'],
    });
    expect(darwin.persona).toMatchObject({
      name: 'Mister Darwin Strix',
      handle: 'Darwin',
    });
    expect(darwin.persona.aliases.map((alias) => alias.toLowerCase())).toEqual(
      expect.arrayContaining([
        'darwin',
        'дарвин',
        'strix',
        'стрикс',
        'mister darwin',
        'мистер дарвин',
      ]),
    );
    expect(await service.getPersona(darwin.personaId)).toMatchObject({ handle: 'Darwin' });

    const plain = await service.createPersona(A, { ...neoSpec, name: 'Vega' });
    expect(plain.persona).toMatchObject({ handle: 'Vega', aliases: ['Vega', 'вега'] });

    const edited = await service.updatePersona(A, darwin.personaId, {
      handle: 'Strix',
      aliases: ['Strix', 'Стрикс'],
    });
    expect(edited).toMatchObject({ handle: 'Strix' });
    expect(edited.aliases).toEqual(expect.arrayContaining(['Strix', 'Стрикс']));
  });

  test('a bad handle or alias is refused', async () => {
    await expect(
      service.createPersona(A, { ...neoSpec, name: 'Two Words', handle: 'two words' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.createPersona(A, { ...neoSpec, name: 'Neo', aliases: 'Darwin' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  test('a persona without handle or aliases answers to the name it was stored with', async () => {
    const { personaId } = await service.createPersona(A, { ...neoSpec, name: 'Vega' });
    const db = await Social.getDb();
    await db
      .collection('personas')
      .update(personaId, { handle: null, aliases: null }, { keepNull: false });
    expect(await service.getPersona(personaId)).toMatchObject({
      handle: 'Vega',
      aliases: ['Vega', 'вега'],
    });
  });
});
