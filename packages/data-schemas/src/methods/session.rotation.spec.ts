import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Mongoose } from 'mongoose';
import type { ISession } from '~/types/session';
import { createSessionModel } from '~/models/session';
import { createSessionMethods, REFRESH_ROTATION_GRACE_MS } from './session';

jest.mock('~/config/winston', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  info: jest.fn(),
}));

let server: MongoMemoryServer;
let database: Mongoose;
let methods: ReturnType<typeof createSessionMethods>;
const userId = new mongoose.Types.ObjectId().toString();

beforeAll(async () => {
  process.env.JWT_REFRESH_SECRET = 'rotation-spec-secret';
  server = await MongoMemoryServer.create();
  database = new mongoose.Mongoose();
  await database.connect(server.getUri(), { dbName: 'session_rotation' });
  createSessionModel(database);
  methods = createSessionMethods(database);
}, 60_000);

afterEach(async () => {
  jest.useRealTimers();
  await database.models.Session.deleteMany({});
});

afterAll(async () => {
  await database?.disconnect();
  await server?.stop();
});

const refresh = (refreshToken: string) =>
  methods.findSession({ userId, refreshToken }, { lean: false, previousWithinGrace: true });

async function rotateFrom(refreshToken: string): Promise<string> {
  const session = await refresh(refreshToken);
  if (!session) {
    throw new Error('no session');
  }
  return methods.generateRefreshToken(session);
}

describe('refresh token rotation', () => {
  it('a refresh aborted by a reload leaves the old cookie good for the grace window', async () => {
    const { refreshToken: first } = await methods.createSession(userId);
    /* The aborted request: the server rotated, the browser never stored the new cookie. */
    const lost = await rotateFrom(first);
    expect(lost).not.toBe(first);

    const next = await rotateFrom(first);
    expect(await refresh(next)).not.toBeNull();
    /* The rotated-out token is honoured once: the grace moved on to the token it replaced. */
    expect(await refresh(first)).toBeNull();
    expect(await refresh(lost)).not.toBeNull();
  });

  it('only the immediately previous token, and not after the grace window', async () => {
    const { refreshToken: a } = await methods.createSession(userId);
    const b = await rotateFrom(a);
    const c = await rotateFrom(b);
    expect(await refresh(a)).toBeNull();
    expect(await refresh(b)).not.toBeNull();

    await database.models.Session.updateOne(
      {},
      { $set: { rotatedAt: new Date(Date.now() - REFRESH_ROTATION_GRACE_MS - 1) } },
    );
    expect(await refresh(b)).toBeNull();
    expect(await refresh(c)).not.toBeNull();
  });

  it('other lookups never take the previous token', async () => {
    const { refreshToken: a } = await methods.createSession(userId);
    await rotateFrom(a);
    expect(await methods.findSession({ userId, refreshToken: a })).toBeNull();
  });

  it('two refreshes racing on one token both answer a token that still refreshes', async () => {
    const { refreshToken: a } = await methods.createSession(userId);
    const [one, two] = await Promise.all([refresh(a), refresh(a)]);
    const [b, c] = await Promise.all([
      methods.generateRefreshToken(one as ISession),
      methods.generateRefreshToken(two as ISession),
    ]);
    /* Whichever response the browser keeps last still refreshes. */
    expect(await refresh(b)).not.toBeNull();
    expect(await refresh(c)).not.toBeNull();
    expect(await refresh(a)).toBeNull();
  });

  it('does not extend the session', async () => {
    const { refreshToken: a, session } = await methods.createSession(userId);
    await rotateFrom(a);
    const stored = await database.models.Session.findById(session._id).lean<ISession>();
    expect(stored?.expiration.getTime()).toBe(session.expiration?.getTime());
  });
});
