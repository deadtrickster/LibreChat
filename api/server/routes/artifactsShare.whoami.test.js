const express = require('express');
const request = require('supertest');

jest.mock('~/models', () => ({
  getConvo: jest.fn(),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (_req, _res, next) => next(),
}));

jest.mock('~/server/middleware/optionalShareFileAuth', () => (req, _res, next) => {
  const id = req.headers['x-test-user'];
  if (id) {
    req.user = { id };
  }
  next();
});

jest.mock('~/server/services/Artifacts/shareStore', () => ({
  recordShare: jest.fn(async (doc) => doc),
}));

const artifactsShare = require('./artifactsShare');

const app = express();
app.use(express.json());
app.use('/api/artifacts', artifactsShare);

describe('artifactd viewer identity', () => {
  const old = process.env.LETIBOT_NOTIFY_USERS;
  beforeEach(() => {
    process.env.LETIBOT_NOTIFY_USERS = 'librechat:dead:op-1,operator:op-1,other:user-2';
  });
  afterAll(() => {
    if (old === undefined) delete process.env.LETIBOT_NOTIFY_USERS;
    else process.env.LETIBOT_NOTIFY_USERS = old;
  });

  it('names the operator from the letichat session', async () => {
    const res = await request(app).get('/api/artifacts/whoami').set('x-test-user', 'op-1');
    expect(res.status).toBe(200);
    expect(res.headers['x-artifactd-viewer']).toBe('operator');
    expect(res.body).toEqual({ who: 'operator' });
  });

  it('names no one for another signed-in account', async () => {
    const res = await request(app).get('/api/artifacts/whoami').set('x-test-user', 'user-2');
    expect(res.status).toBe(200);
    expect(res.headers['x-artifactd-viewer']).toBe('-');
    expect(res.body).toEqual({ who: null });
  });

  it('names no one without a session', async () => {
    const res = await request(app).get('/api/artifacts/whoami');
    expect(res.status).toBe(200);
    expect(res.headers['x-artifactd-viewer']).toBe('-');
  });

  it('names no one when the operator mapping is absent', async () => {
    process.env.LETIBOT_NOTIFY_USERS = 'other:user-2';
    const res = await request(app).get('/api/artifacts/whoami').set('x-test-user', 'op-1');
    expect(res.status).toBe(200);
    expect(res.headers['x-artifactd-viewer']).toBe('-');
  });
});
