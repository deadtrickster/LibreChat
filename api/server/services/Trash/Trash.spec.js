const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, tenantStorage } = require('@librechat/data-schemas');

createModels(mongoose);
const Trash = require('./index');

const DAY = 24 * 60 * 60 * 1000;

describe('Trash settings', () => {
  const prior = process.env.TRASH_RETENTION_DAYS;
  afterEach(() => {
    if (prior == null) delete process.env.TRASH_RETENTION_DAYS;
    else process.env.TRASH_RETENTION_DAYS = prior;
  });

  it('reads TRASH_RETENTION_DAYS, defaulting to 30 and turning off at 0', () => {
    expect(Trash.retentionDays(undefined)).toBe(30);
    expect(Trash.retentionDays('')).toBe(30);
    expect(Trash.retentionDays('7')).toBe(7);
    expect(Trash.retentionDays('0')).toBe(0);
    expect(Trash.retentionDays('-3')).toBe(30);
    expect(Trash.retentionDays('soon')).toBe(30);
    process.env.TRASH_RETENTION_DAYS = '0';
    expect(Trash.enabled()).toBe(false);
    process.env.TRASH_RETENTION_DAYS = '2';
    expect(Trash.enabled()).toBe(true);
    expect(Trash.purgeAt(new Date('2026-12-01T00:00:00Z')).toISOString()).toBe(
      '2026-12-03T00:00:00.000Z',
    );
  });
});

describe('purgeExpired', () => {
  const prior = process.env.TRASH_RETENTION_DAYS;
  beforeEach(() => {
    process.env.TRASH_RETENTION_DAYS = '30';
  });
  afterAll(() => {
    if (prior == null) delete process.env.TRASH_RETENTION_DAYS;
    else process.env.TRASH_RETENTION_DAYS = prior;
  });

  it('destroys each expired chat in its owner tenant and counts failures', async () => {
    const now = new Date('2026-12-24T00:00:00Z');
    const db = {
      getExpiredTrash: jest.fn().mockResolvedValue([
        { user: 'u1', tenantId: 't1', conversationId: 'c1' },
        { user: 'u2', conversationId: 'c2' },
        { user: 'u3', conversationId: 'c3' },
      ]),
    };
    const seen = [];
    const destroy = jest.fn(async (input) => {
      seen.push({ ...input, ctx: tenantStorage.getStore() });
      if (input.conversationId === 'c3') {
        throw new Error('boom');
      }
    });
    const loadConfig = jest.fn().mockResolvedValue({
      endpoints: { agents: { checkpointer: { kind: 'memory' } } },
    });

    const result = await Trash.purgeExpired({ destroy, loadConfig, db, now });

    expect(result).toEqual({ purged: 2, failed: 1 });
    expect(db.getExpiredTrash).toHaveBeenCalledWith(new Date(now.getTime() - 30 * DAY), 200);
    expect(seen[0]).toMatchObject({
      userId: 'u1',
      tenantId: 't1',
      conversationId: 'c1',
      checkpointer: { kind: 'memory' },
      ctx: { tenantId: 't1', userId: 'u1' },
    });
    expect(seen[1]).toMatchObject({ userId: 'u2', tenantId: undefined, conversationId: 'c2' });
  });

  it('does nothing with the trash turned off', async () => {
    process.env.TRASH_RETENTION_DAYS = '0';
    const db = { getExpiredTrash: jest.fn() };
    const destroy = jest.fn();
    expect(await Trash.purgeExpired({ destroy, db })).toEqual({ purged: 0, failed: 0 });
    expect(db.getExpiredTrash).not.toHaveBeenCalled();
  });
});

describe('releaseRemnants', () => {
  let server;
  let File;
  let Message;
  const selections = () => mongoose.connection.collection('selections');

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    File = mongoose.models.File;
    Message = mongoose.models.Message;
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  const file = (file_id, conversationId, context, user) =>
    File.create({
      user: new mongoose.Types.ObjectId(user),
      file_id,
      conversationId,
      context,
      filename: `${file_id}.png`,
      filepath: `/images/${file_id}.png`,
      type: 'image/png',
      bytes: 1,
      object: 'file',
      usage: 0,
    });

  it('expires files and drops the selection that belong to the chat alone', async () => {
    const user = new mongoose.Types.ObjectId().toString();
    await selections().insertMany([
      { user, conversationId: 'gone', rev: 1, entries: [] },
      { user, conversationId: 'kept', rev: 1, entries: [] },
    ]);
    await file('only-here', 'gone', 'message_attachment', user);
    await file('reused', 'gone', 'message_attachment', user);
    await file('agent-file', 'gone', 'agents', user);
    await file('other-chat', 'kept', 'message_attachment', user);
    await Message.create({
      messageId: 'm-kept',
      conversationId: 'kept',
      user,
      text: 'uses a file from the gone chat',
      files: [{ file_id: 'reused' }],
    });

    const result = await Trash.releaseRemnants(user, ['gone']);

    expect(result).toEqual({ files: 1 });
    const expired = await File.find({ expiredAt: { $ne: null } }).lean();
    expect(expired.map((f) => f.file_id)).toEqual(['only-here']);
    const left = await selections().find({ user }).toArray();
    expect(left.map((s) => s.conversationId)).toEqual(['kept']);
  });
});
