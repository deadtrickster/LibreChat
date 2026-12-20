/**
 * Runs against a throwaway ArangoDB named by PERSONA_MEMORY_TEST_ARANGO_URL (no auth);
 * skipped when unset.
 */
const { Database } = require('arangojs');
const PersonaMemory = require('./index');
const store = require('./store');

const url = process.env.PERSONA_MEMORY_TEST_ARANGO_URL;
const describeArango = url ? describe : describe.skip;

describeArango('PersonaMemory on ArangoDB', () => {
  const dbName = `persona_memory_test_${Date.now()}`;
  let system;
  let db;
  const all = async (query, bindVars) => (await db.query(query, bindVars)).all();
  const texts = (entries) => entries.map((e) => e.text);

  beforeAll(async () => {
    system = new Database({ url });
    db = await system.createDatabase(dbName);
    PersonaMemory.setDb(db);
    store.resetSchemaCache();
    await PersonaMemory.ensureSchema();
    await db.collection('users').saveAll([
      { _key: 'u1', name: 'Ilya' },
      { _key: 'u2', name: 'Mark' },
      { _key: 'u3', name: 'Anna' },
    ]);
    await db.collection('personas').saveAll([
      { _key: 'p1', owner: 'u1', name: 'Neon' },
      { _key: 'p2', owner: 'u1', name: 'Static' },
      { _key: 'p3', owner: 'u1', name: 'Hub' },
    ]);
  });

  afterAll(async () => {
    PersonaMemory.setDb(null);
    store.resetSchemaCache();
    await system.dropDatabase(dbName);
  });

  describe('graph layout', () => {
    test('remember links persona, fact, people and the source message', async () => {
      const { factId, deduped } = await PersonaMemory.remember('p1', {
        text: 'Mark plays the bass guitar.',
        about: ['u2'],
        saidBy: 'users/u2',
        importance: 7,
        source: { conversationId: 'c1', messageId: 'm1', text: 'I play bass', at: '2026-12-01' },
      });
      expect(deduped).toBe(false);
      const f = `facts/${factId}`;
      expect(await all('FOR e IN knows FILTER e._to == @f RETURN e._from', { f })).toEqual([
        'personas/p1',
      ]);
      expect(await all('FOR e IN about FILTER e._from == @f RETURN e._to', { f })).toEqual([
        'people/user:u2',
      ]);
      expect(await all('FOR e IN said_by FILTER e._from == @f RETURN e._to', { f })).toEqual([
        'people/user:u2',
      ]);
      const [message] = await all(
        'FOR e IN derived_from FILTER e._from == @f RETURN DOCUMENT(e._to)',
        { f },
      );
      expect(message).toMatchObject({
        _key: 'm1',
        conversationId: 'c1',
        text: 'I play bass',
        seenBy: ['p1'],
      });
      expect(await db.collection('facts').document(factId)).toMatchObject({
        persona: 'p1',
        importance: 7,
        accessCount: 0,
        expiredAt: null,
        validTo: null,
        validFrom: '2026-12-01T00:00:00.000Z',
        sourceMessageId: 'm1',
      });
      expect(await db.collection('people').document('user:u2')).toMatchObject({
        kind: 'human',
        refId: 'u2',
        name: 'Mark',
      });
    });

    test('a person is one vertex across conversations and personas', async () => {
      await PersonaMemory.remember('p1', {
        text: 'Mark likes skating',
        about: [{ id: 'u2', kind: 'user' }],
        source: { conversationId: 'c2', messageId: 'm2' },
      });
      await PersonaMemory.remember('p2', { text: 'Mark has a cat', about: ['u2'] });
      expect(await all("FOR p IN people FILTER p.refId == 'u2' RETURN p._key")).toEqual([
        'user:u2',
      ]);
    });

    test('near-identical text is deduplicated per persona and people are merged', async () => {
      const first = await PersonaMemory.remember('p1', {
        text: 'Ilya likes  jazz!',
        about: ['u1'],
      });
      const second = await PersonaMemory.remember('p1', {
        text: 'ILYA likes jazz.',
        about: ['u2'],
        confidence: 0.95,
      });
      expect(second).toMatchObject({ factId: first.factId, deduped: true });
      const [fact] = await PersonaMemory.recall('p1', { query: 'jazz', messages: false });
      expect(fact.id).toBe(first.factId);
      expect(fact.confidence).toBe(0.95);
      expect(fact.about.map((p) => p.name).sort()).toEqual(['Ilya', 'Mark']);
      expect((await PersonaMemory.remember('p2', { text: 'Ilya likes jazz' })).deduped).toBe(false);
    });
  });

  describe('recall', () => {
    test('by text, by person, scoped to the persona, with structured entries', async () => {
      await PersonaMemory.remember('p1', {
        text: 'Ilya is building a cyberpunk chat',
        about: ['u1'],
        saidBy: 'u1',
      });
      const byText = await PersonaMemory.recall('p1', { query: 'bass guitar', messages: false });
      expect(byText[0]).toMatchObject({
        type: 'fact',
        text: 'Mark plays the bass guitar.',
        about: [{ id: 'u2', kind: 'user', name: 'Mark' }],
        saidBy: [{ id: 'u2', kind: 'user', name: 'Mark' }],
        validFrom: '2026-12-01T00:00:00.000Z',
        source: { messageId: 'm1', conversationId: 'c1', snippet: 'I play bass' },
      });
      expect(texts(await PersonaMemory.aboutPerson('p1', 'u1')).sort()).toEqual([
        'Ilya is building a cyberpunk chat',
        'Ilya likes  jazz!',
      ]);
      const jazzAboutMark = await PersonaMemory.recall('p1', { query: 'jazz', about: ['u2'] });
      expect(jazzAboutMark[0].text).toBe('Ilya likes  jazz!');
      expect(jazzAboutMark.every((e) => e.about.some((p) => p.id === 'u2'))).toBe(true);
      expect(await PersonaMemory.recall('p2', { query: 'bass' })).toEqual([]);
    });

    test('raw messages are searched alongside facts', async () => {
      await PersonaMemory.observeMessage('p1', {
        messageId: 'm9',
        conversationId: 'c9',
        speaker: { id: 'u3', kind: 'user' },
        text: 'The neon rain over the harbour looks unreal tonight',
        at: '2026-12-05T21:00:00Z',
      });
      const [hit] = await PersonaMemory.recall('p1', { query: 'harbour rain' });
      expect(hit).toMatchObject({
        type: 'message',
        id: 'm9',
        conversationId: 'c9',
        speaker: { id: 'u3', kind: 'user', name: 'Anna' },
      });
      expect(await PersonaMemory.recall('p2', { query: 'harbour rain' })).toEqual([]);
      expect(await PersonaMemory.recall('p1', { query: 'harbour', messages: false })).toEqual([]);
    });

    test('graph walk: facts about present people and two hops from text hits', async () => {
      const berlin = await PersonaMemory.remember('p1', {
        text: 'Mark lives in Berlin',
        about: ['u2'],
      });
      const seeded = await PersonaMemory.recall('p1', { present: ['u2'], limit: 20 });
      expect(seeded.map((e) => e.id)).toContain(berlin.factId);

      const hopped = await PersonaMemory.recall('p1', {
        query: 'bass',
        limit: 20,
        messages: false,
      });
      expect(hopped[0].text).toBe('Mark plays the bass guitar.');
      expect(texts(hopped)).toContain('Mark lives in Berlin');
      expect(texts(hopped)).not.toContain('Ilya is building a cyberpunk chat');

      const byName = await PersonaMemory.recall('p1', {
        query: 'mark',
        limit: 20,
        messages: false,
      });
      expect(texts(byName)).toContain('Mark lives in Berlin');
    });

    test('hub people are not walked through', async () => {
      await PersonaMemory.remember('p3', { text: 'Anna repairs synthesizers', about: ['u3'] });
      await PersonaMemory.remember('p3', { text: 'Anna drinks oolong', about: ['u3'] });
      await PersonaMemory.remember('p3', { text: 'Anna hates mornings', about: ['u3'] });
      const saved = store.RANK.hubCap;
      store.RANK.hubCap = 2;
      try {
        const hits = await PersonaMemory.recall('p3', { query: 'synthesizers', messages: false });
        expect(texts(hits)).toEqual(['Anna repairs synthesizers']);
      } finally {
        store.RANK.hubCap = saved;
      }
      const hits = await PersonaMemory.recall('p3', { query: 'synthesizers', messages: false });
      expect(hits).toHaveLength(3);
    });

    test('importance ranks graph hits and recall counts accesses', async () => {
      await PersonaMemory.remember('p2', {
        text: 'Anna once lost a glove',
        about: ['u3'],
        importance: 1,
      });
      const big = await PersonaMemory.remember('p2', {
        text: 'Anna is getting married in May',
        about: ['u3'],
        importance: 10,
      });
      const [top] = await PersonaMemory.aboutPerson('p2', 'u3');
      expect(top.id).toBe(big.factId);
      const before = (await db.collection('facts').document(big.factId)).accessCount;
      await PersonaMemory.aboutPerson('p2', 'u3', { touch: false });
      expect((await db.collection('facts').document(big.factId)).accessCount).toBe(before);
      await PersonaMemory.aboutPerson('p2', 'u3');
      const after = await db.collection('facts').document(big.factId);
      expect(after.accessCount).toBe(before + 1);
      expect(after.lastAccessed).toEqual(expect.any(String));
    });
  });

  describe('time and conflicts', () => {
    test('supersedes expires the old fact and links it, never overwrites', async () => {
      const old = await PersonaMemory.remember('p1', {
        text: 'Mark is 12 years old',
        about: ['u2'],
        saidBy: 'u2',
      });
      const next = await PersonaMemory.remember('p1', {
        text: 'Mark is 13 years old',
        about: ['u2'],
        saidBy: 'u2',
        supersedes: old.factId,
      });
      expect(next.superseded).toBe(true);
      const doc = await db.collection('facts').document(old.factId);
      expect(doc.text).toBe('Mark is 12 years old');
      expect(doc.expiredAt).toEqual(expect.any(String));
      expect(doc.validTo).toEqual(expect.any(String));
      expect(
        await all('FOR e IN supersedes FILTER e._from == @f RETURN e._to', {
          f: `facts/${next.factId}`,
        }),
      ).toEqual([`facts/${old.factId}`]);
      const current = await PersonaMemory.recall('p1', { query: 'years old', messages: false });
      expect(current[0].text).toBe('Mark is 13 years old');
      expect(texts(current)).not.toContain('Mark is 12 years old');
      const history = await PersonaMemory.recall('p1', {
        query: 'years old',
        history: true,
        messages: false,
      });
      expect(texts(history).slice(0, 2).sort()).toEqual([
        'Mark is 12 years old',
        'Mark is 13 years old',
      ]);
      expect(history.find((e) => e.id === next.factId).supersedes).toEqual([old.factId]);
    });

    test('another speaker does not supersede; the subject about themselves does', async () => {
      const claim = await PersonaMemory.remember('p2', {
        text: 'Mark wants to be a pilot',
        kind: 'belief',
        about: ['u2'],
        saidBy: 'u1',
      });
      const rival = await PersonaMemory.remember('p2', {
        text: 'Mark wants to be a chef',
        kind: 'belief',
        about: ['u2'],
        saidBy: 'u3',
        supersedes: claim.factId,
      });
      expect(rival.superseded).toBe(false);
      const both = await PersonaMemory.recall('p2', { query: 'wants', messages: false });
      expect(texts(both).slice(0, 2).sort()).toEqual([
        'Mark wants to be a chef',
        'Mark wants to be a pilot',
      ]);
      expect(both.find((e) => e.id === claim.factId).kind).toBe('belief');

      const own = await PersonaMemory.remember('p2', {
        text: 'Mark wants to be a game designer',
        about: ['u2'],
        saidBy: 'u2',
        supersedes: claim.factId,
      });
      expect(own.superseded).toBe(true);
    });

    test('forget: outdated keeps history, delete removes the fact and its edges', async () => {
      const { factId } = await PersonaMemory.remember('p1', {
        text: 'Mark has a broken arm',
        about: ['u2'],
        source: { conversationId: 'c1', messageId: 'm7', text: 'my arm is broken' },
      });
      expect(await PersonaMemory.forget('p2', factId)).toBe(false);
      expect(await PersonaMemory.forget('p1', factId, { mode: 'outdated' })).toBe(true);
      const current = await PersonaMemory.aboutPerson('p1', 'u2', { limit: 20 });
      expect(current.map((f) => f.id)).not.toContain(factId);
      const history = await PersonaMemory.recall('p1', {
        about: ['u2'],
        history: true,
        limit: 20,
      });
      expect(history.find((f) => f.id === factId).validTo).toEqual(expect.any(String));

      expect(await PersonaMemory.forget('p1', factId, { mode: 'delete' })).toBe(true);
      const [edges] = await all(
        `RETURN LENGTH(UNION(
           (FOR x IN knows FILTER x._to == @f RETURN 1),
           (FOR x IN about FILTER x._from == @f RETURN 1),
           (FOR x IN derived_from FILTER x._from == @f RETURN 1)))`,
        { f: `facts/${factId}` },
      );
      expect(edges).toBe(0);
      expect(await db.collection('facts').documentExists(factId)).toBe(false);
      expect((await db.collection('messages').document('m7')).text).toBe('my arm is broken');
    });
  });

  describe('people', () => {
    test('third parties resolve by name and alias; confirmed candidates gain an alias', async () => {
      const lee = await PersonaMemory.resolveThirdParty('p1', 'Ms. Lee');
      expect(lee.created).toBe(true);
      expect((await PersonaMemory.resolveThirdParty('p1', 'ms. lee')).handle).toBe(lee.handle);
      expect(await PersonaMemory.resolveThirdParty('p1', 'Lee', { create: false })).toBeNull();

      const confirm = jest.fn(async (candidate) => candidate.name === 'Ms. Lee');
      const teacher = await PersonaMemory.resolveThirdParty('p1', 'teacher Lee', { confirm });
      expect(teacher.handle).toBe(lee.handle);
      expect(confirm).toHaveBeenCalledWith({ name: 'Ms. Lee', aliases: [] }, 'teacher Lee');
      expect((await PersonaMemory.resolveThirdParty('p1', 'Teacher lee')).handle).toBe(lee.handle);

      const other = await PersonaMemory.resolveThirdParty('p2', 'Ms. Lee');
      expect(other.handle).not.toBe(lee.handle);
    });

    test('person profile carries the per-persona summary and top facts', async () => {
      await PersonaMemory.setPersonSummary('p1', { id: 'u2', kind: 'user' }, 'Mark, 13, bassist.');
      const profile = await PersonaMemory.personProfile('p1', 'u2');
      expect(profile.person).toEqual({ id: 'u2', kind: 'user', name: 'Mark' });
      expect(profile.summary).toBe('Mark, 13, bassist.');
      expect(texts(profile.facts)).toContain('Mark is 13 years old');
      expect((await PersonaMemory.personProfile('p2', 'u2')).summary).toBeNull();
    });

    test('relate links a fact to another person or fact', async () => {
      const a = await PersonaMemory.remember('p1', { text: 'Mark and Ilya jam on Sundays' });
      await PersonaMemory.relate('p1', a.factId, 'users/u1');
      await PersonaMemory.relate('p1', a.factId, { id: 'p2', kind: 'persona' });
      const [fact] = await PersonaMemory.recall('p1', { query: 'sundays', messages: false });
      expect(fact.about.map((p) => `${p.kind}:${p.name}`).sort()).toEqual([
        'persona:Static',
        'user:Ilya',
      ]);
      await expect(PersonaMemory.relate('p2', a.factId, 'u1')).rejects.toMatchObject({
        status: 404,
      });
    });

    test('listMemory groups by person, unlinked facts last; personaOwner', async () => {
      await PersonaMemory.remember('p1', { text: 'The city never sleeps' });
      const groups = await PersonaMemory.listMemory('p1');
      const names = groups.map((g) => g.person?.name ?? null);
      expect(names[names.length - 1]).toBeNull();
      expect(names).toEqual(expect.arrayContaining(['Ilya', 'Mark', null]));
      expect(await PersonaMemory.personaOwner('p1')).toBe('u1');
      expect(await PersonaMemory.personaOwner('nope')).toBeNull();
    });
  });

  test('forgetPersona drops a deleted persona memory and nothing else', async () => {
    await db.collection('personas').save({ _key: 'gone', owner: 'u1', name: 'Gone' });
    await PersonaMemory.remember('gone', {
      text: 'Gone knew Anna sings',
      about: ['u3'],
      source: { conversationId: 'c8', messageId: 'm80', text: 'Anna sings' },
    });
    await PersonaMemory.observeMessage('p1', { messageId: 'm80', conversationId: 'c8' });
    await PersonaMemory.resolveThirdParty('gone', 'Uncle Bob');
    expect(await PersonaMemory.forgetPersona('gone')).toBe(1);
    const [left] = await all(
      `RETURN {
         facts: LENGTH(FOR f IN facts FILTER f.persona == 'gone' RETURN 1),
         knows: LENGTH(FOR e IN knows FILTER e._from == 'personas/gone' RETURN 1),
         people: LENGTH(FOR x IN people FILTER x.persona == 'gone' RETURN 1),
         seen: DOCUMENT('messages', 'm80').seenBy }`,
    );
    expect(left).toEqual({ facts: 0, knows: 0, people: 0, seen: ['p1'] });
    expect((await PersonaMemory.aboutPerson('p2', 'u3', { limit: 20 })).length).toBeGreaterThan(0);
  });

  describe('tools, auto-recall and extraction', () => {
    const ctx = {
      participants: [
        { id: 'u1', kind: 'user', name: 'Ilya' },
        { id: 'u2', kind: 'user', name: 'Mark' },
        { id: 'p2', kind: 'persona', name: 'Static' },
      ],
      speaker: { id: 'u1', kind: 'user' },
      conversationId: 'c2',
      messageId: 'm20',
    };
    const mark = { id: 'u2', kind: 'user', name: 'Mark' };

    test('tool executors run against the graph with structured output', async () => {
      const saved = JSON.parse(
        await PersonaMemory.executeMemoryTool(
          'memory_remember',
          { text: 'Mark wants a neon skateboard', about: ['mark', 'Ms. Lee'], kind: 'preference' },
          'p2',
          ctx,
        ),
      );
      expect(saved).toEqual({ remembered: expect.any(String) });
      const about = JSON.parse(
        await PersonaMemory.executeMemoryTool('memory_about', { person: '@Mark' }, 'p2', ctx),
      );
      expect(about.person).toBe('Mark');
      expect(about.facts.find((f) => f.id === saved.remembered)).toEqual({
        id: saved.remembered,
        text: 'Mark wants a neon skateboard',
        kind: 'preference',
        about: expect.arrayContaining(['Mark', 'Ms. Lee']),
        said_by: 'Ilya',
        since: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      });
      const lee = JSON.parse(
        await PersonaMemory.executeMemoryTool('memory_about', { person: 'Ms. Lee' }, 'p2', ctx),
      );
      expect(lee.facts.map((f) => f.text)).toEqual(['Mark wants a neon skateboard']);
    });

    test('auto-recall lists summaries and facts about the people present', async () => {
      await PersonaMemory.setPersonSummary('p2', { id: 'u2', kind: 'user' }, 'Ilya’s son.');
      const text = await PersonaMemory.buildMemoryContext('p2', ctx.participants);
      expect(text).toContain('- Mark: Ilya’s son.');
      expect(text).toMatch(/Mark wants a neon skateboard \(said by Ilya, since \d{4}-/);
      expect(text).not.toContain('married');
      expect(text).not.toContain('glove');
    });

    test('extraction applies ADD, UPDATE, INVALIDATE and NOOP from the model', async () => {
      const known = await PersonaMemory.remember('p2', {
        text: 'Mark plays football on Fridays',
        about: ['u2'],
        saidBy: 'u2',
      });
      const stale = await PersonaMemory.remember('p2', {
        text: 'Ilya is in Lisbon',
        about: ['u1'],
      });
      const ops = [
        {
          op: 'UPDATE',
          id: known.factId,
          text: 'Mark plays basketball on Fridays',
          about: ['Mark'],
        },
        {
          op: 'ADD',
          text: 'Mark has a game on 2026-12-12',
          kind: 'event',
          about: ['Mark'],
          importance: 8,
          valid_from: '2026-12-12',
          message_id: 'm32',
        },
        { op: 'INVALIDATE', id: stale.factId },
        { op: 'NOOP' },
        { op: 'DROP_TABLES' },
      ];
      const complete = jest.fn(async () => `Sure:\n\`\`\`json\n${JSON.stringify({ ops })}\n\`\`\``);
      const counts = await PersonaMemory.extractMemories(
        'p2',
        {
          conversationId: 'c3',
          personaName: 'Static',
          participants: ctx.participants,
          newMessages: [
            {
              messageId: 'm31',
              speaker: mark,
              text: 'I switched to basketball',
              at: '2026-12-10T18:00:00Z',
            },
            {
              messageId: 'm32',
              speaker: mark,
              text: 'game on saturday!',
              at: '2026-12-10T18:01:00Z',
            },
          ],
        },
        { complete },
      );
      const prompt = complete.mock.calls[0][0];
      expect(prompt).toContain(`[${known.factId}] Mark plays football on Fridays`);
      expect(prompt).toContain('[m31] 2026-12-10T18:00 Mark: I switched to basketball');
      expect(counts).toEqual({ added: 1, updated: 1, invalidated: 1, noop: 1, skipped: 0 });
      expect((await db.collection('facts').document(known.factId)).expiredAt).toEqual(
        expect.any(String),
      );
      const current = texts(await PersonaMemory.aboutPerson('p2', 'u2', { limit: 20 }));
      expect(current).toEqual(
        expect.arrayContaining([
          'Mark plays basketball on Fridays',
          'Mark has a game on 2026-12-12',
        ]),
      );
      expect(current).not.toContain('Mark plays football on Fridays');
      const [game] = await PersonaMemory.recall('p2', { query: 'game', messages: false });
      expect(game).toMatchObject({
        validFrom: '2026-12-12T00:00:00.000Z',
        importance: 8,
        saidBy: [{ id: 'u2', kind: 'user', name: 'Mark' }],
        source: { messageId: 'm32' },
      });
      expect((await db.collection('messages').document('m31')).seenBy).toEqual(['p2']);
    });

    test('scheduled extraction runs every N messages, failures are swallowed', async () => {
      const complete = jest.fn(async () => '{"ops":[{"op":"NOOP"}]}');
      const msg = (id) => ({ messageId: id, speaker: ctx.speaker, text: `hello ${id}` });
      const input = { conversationId: 'c4', participants: ctx.participants };
      const first = await PersonaMemory.scheduleExtraction(
        'p3',
        { ...input, newMessages: [msg('s1')] },
        { complete, every: 2 },
      );
      expect(first).toBeNull();
      expect(complete).not.toHaveBeenCalled();
      const pass = await PersonaMemory.scheduleExtraction(
        'p3',
        { ...input, newMessages: [msg('s2')] },
        { complete, every: 2 },
      );
      expect(pass).toMatchObject({ noop: 1 });
      expect(complete).toHaveBeenCalledTimes(1);
      expect(complete.mock.calls[0][0]).toContain('[s1]');
      const failing = jest.fn(async () => {
        throw new Error('model down');
      });
      const failed = await PersonaMemory.scheduleExtraction(
        'p3',
        { ...input, newMessages: [msg('s3')] },
        { complete: failing, every: 1 },
      );
      expect(failed).toBeNull();
      expect(failing).toHaveBeenCalled();
    });
  });
});
