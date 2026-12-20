/**
 * Runs against a throwaway ArangoDB named by PERSONA_MEMORY_TEST_ARANGO_URL (no auth);
 * skipped when unset.
 */
const { Database } = require('arangojs');
const PersonaMemory = require('./index');
const { resetSchemaCache } = require('./store');

const url = process.env.PERSONA_MEMORY_TEST_ARANGO_URL;
const describeArango = url ? describe : describe.skip;

describeArango('PersonaMemory on ArangoDB', () => {
  const dbName = `persona_memory_test_${Date.now()}`;
  let system;
  let db;

  beforeAll(async () => {
    system = new Database({ url });
    db = await system.createDatabase(dbName);
    PersonaMemory.setDb(db);
    resetSchemaCache();
    await PersonaMemory.ensureSchema();
    await db.collection('users').saveAll([
      { _key: 'u1', name: 'Ilya' },
      { _key: 'u2', name: 'Mark' },
    ]);
    await db.collection('personas').saveAll([
      { _key: 'p1', owner: 'u1', name: 'Neon' },
      { _key: 'p2', owner: 'u1', name: 'Static' },
    ]);
  });

  afterAll(async () => {
    PersonaMemory.setDb(null);
    resetSchemaCache();
    await system.dropDatabase(dbName);
  });

  test('remember links the persona, the fact and its people', async () => {
    const { factId, deduped } = await PersonaMemory.remember('p1', {
      text: 'Mark plays the bass guitar.',
      kind: 'fact',
      about: ['u2'],
      saidBy: 'users/u2',
      source: { conversationId: 'c1', messageId: 'm1' },
    });
    expect(deduped).toBe(false);
    const fid = `facts/${factId}`;
    const knows = await (
      await db.query('FOR e IN knows FILTER e._to == @f RETURN e._from', { f: fid })
    ).all();
    expect(knows).toEqual(['personas/p1']);
    const about = await (
      await db.query('FOR e IN about FILTER e._from == @f RETURN e._to', { f: fid })
    ).all();
    expect(about).toEqual(['users/u2']);
    const saidBy = await (
      await db.query('FOR e IN said_by FILTER e._from == @f RETURN e._to', { f: fid })
    ).all();
    expect(saidBy).toEqual(['users/u2']);
    const episode = await (
      await db.query('FOR e IN from_episode FILTER e._from == @f RETURN DOCUMENT(e._to)', {
        f: fid,
      })
    ).all();
    expect(episode[0]).toMatchObject({ _key: 'm1', conversationId: 'c1' });
    const fact = await db.collection('facts').document(factId);
    expect(fact).toMatchObject({ persona: 'p1', validTo: null, sourceMessageId: 'm1' });
  });

  test('near-identical text is deduplicated and people are merged', async () => {
    const first = await PersonaMemory.remember('p1', { text: 'Ilya likes  jazz!', about: ['u1'] });
    const second = await PersonaMemory.remember('p1', {
      text: 'ILYA likes jazz.',
      about: ['u2'],
      confidence: 0.95,
    });
    expect(second).toEqual({ factId: first.factId, deduped: true });
    const [fact] = await PersonaMemory.recall('p1', { query: 'jazz' });
    expect(fact.id).toBe(first.factId);
    expect(fact.confidence).toBe(0.95);
    expect(fact.about.map((p) => p.name).sort()).toEqual(['Ilya', 'Mark']);
    const other = await PersonaMemory.remember('p2', { text: 'Ilya likes jazz' });
    expect(other.deduped).toBe(false);
  });

  test('recall by text and by person, scoped to the persona', async () => {
    await PersonaMemory.remember('p1', {
      text: 'Ilya is building a cyberpunk chat',
      about: ['u1'],
    });
    const byText = await PersonaMemory.recall('p1', { query: 'bass' });
    expect(byText.map((f) => f.text)).toEqual(['Mark plays the bass guitar.']);
    expect(byText[0].about).toEqual([{ id: 'u2', kind: 'user', name: 'Mark' }]);
    expect(byText[0].saidBy).toEqual([{ id: 'u2', kind: 'user', name: 'Mark' }]);

    const byPerson = await PersonaMemory.aboutPerson('p1', 'u1');
    expect(byPerson.map((f) => f.text).sort()).toEqual([
      'Ilya is building a cyberpunk chat',
      'Ilya likes  jazz!',
    ]);
    const both = await PersonaMemory.recall('p1', { query: 'jazz', about: ['u2'] });
    expect(both.map((f) => f.text)).toEqual(['Ilya likes  jazz!']);
    expect(await PersonaMemory.recall('p2', { query: 'bass' })).toEqual([]);
  });

  test('forget invalidates by default and hard-deletes with its edges', async () => {
    const { factId } = await PersonaMemory.remember('p1', { text: 'Mark is 12', about: ['u2'] });
    expect(await PersonaMemory.forget('p2', factId)).toBe(false);
    expect(await PersonaMemory.forget('p1', factId)).toBe(true);
    expect((await PersonaMemory.aboutPerson('p1', 'u2')).map((f) => f.id)).not.toContain(factId);
    const history = await PersonaMemory.recall('p1', { about: ['u2'], includeInvalid: true });
    expect(history.find((f) => f.id === factId).validTo).toEqual(expect.any(String));

    expect(await PersonaMemory.forget('p1', factId, { hard: true })).toBe(true);
    const edges = await (
      await db.query(
        `FOR e IN UNION(
           (FOR x IN knows FILTER x._to == @f RETURN 1),
           (FOR x IN about FILTER x._from == @f RETURN 1),
           (FOR x IN said_by FILTER x._from == @f RETURN 1))
         RETURN e`,
        { f: `facts/${factId}` },
      )
    ).all();
    expect(edges).toEqual([]);
    expect(await db.collection('facts').documentExists(factId)).toBe(false);
  });

  test('supersedes invalidates the replaced fact', async () => {
    const old = await PersonaMemory.remember('p1', { text: 'Mark is 12 years old', about: ['u2'] });
    const next = await PersonaMemory.remember('p1', {
      text: 'Mark is 13 years old',
      about: ['u2'],
      supersedes: old.factId,
    });
    const doc = await db.collection('facts').document(old.factId);
    expect(doc.validTo).toEqual(expect.any(String));
    expect(doc.invalidatedBy).toBe(next.factId);
  });

  test('relate links a fact to another person or fact', async () => {
    const a = await PersonaMemory.remember('p1', { text: 'Mark and Ilya jam on Sundays' });
    await PersonaMemory.relate('p1', a.factId, 'users/u1');
    await PersonaMemory.relate('p1', a.factId, { id: 'p2', kind: 'persona' });
    const [fact] = await PersonaMemory.recall('p1', { query: 'sundays' });
    expect(fact.about.map((p) => `${p.kind}:${p.name}`).sort()).toEqual([
      'persona:Static',
      'user:Ilya',
    ]);
    await expect(PersonaMemory.relate('p2', a.factId, 'u1')).rejects.toMatchObject({
      status: 404,
    });
  });

  test('listMemory groups facts by person, unlinked facts last', async () => {
    await PersonaMemory.remember('p1', { text: 'The city never sleeps' });
    const groups = await PersonaMemory.listMemory('p1');
    const names = groups.map((g) => g.person?.name ?? null);
    expect(names[names.length - 1]).toBeNull();
    expect(names).toEqual(expect.arrayContaining(['Ilya', 'Mark', null]));
    expect(await PersonaMemory.personaOwner('p1')).toBe('u1');
    expect(await PersonaMemory.personaOwner('nope')).toBeNull();
  });

  test('tool executors run against the graph', async () => {
    const ctx = {
      participants: [
        { id: 'u1', kind: 'user', name: 'Ilya' },
        { id: 'u2', kind: 'user', name: 'Mark' },
      ],
      speaker: { id: 'u1', kind: 'user' },
      conversationId: 'c2',
      messageId: 'm2',
    };
    const saved = JSON.parse(
      await PersonaMemory.executeMemoryTool(
        'memory_remember',
        { text: 'Mark wants a neon skateboard', about: ['mark'], kind: 'preference' },
        'p2',
        ctx,
      ),
    );
    expect(saved.remembered).toEqual(expect.any(String));
    const about = JSON.parse(
      await PersonaMemory.executeMemoryTool('memory_about', { person: '@Mark' }, 'p2', ctx),
    );
    expect(about.facts).toEqual([
      {
        id: saved.remembered,
        text: 'Mark wants a neon skateboard',
        kind: 'preference',
        about: ['Mark'],
        said_by: 'Ilya',
      },
    ]);
    const context = await PersonaMemory.buildMemoryContext('p2', ctx.participants);
    expect(context).toContain(`- Mark: Mark wants a neon skateboard [${saved.remembered}]`);
  });
});
