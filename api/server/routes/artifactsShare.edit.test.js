const express = require('express');
const request = require('supertest');

jest.mock('~/models', () => ({
  getConvo: jest.fn(),
  getMessages: jest.fn(),
  getUserKeyValues: jest.fn(),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (_req, _res, next) => next(),
}));

jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = { endpoints: { custom: [] } };
  next();
});

jest.mock('~/server/services/Artifacts/shareUpdates', () => ({
  recordShare: jest.fn(async (doc) => doc),
}));

const mockEdited = jest.fn(async () => ({ notified: true }));
const mockCheck = jest.fn(async () => ({ bound: true, remote_control: true, session: 's-1' }));
jest.mock('~/server/services/Artifacts/editNotify', () => ({
  handleArtifactEdited: (...args) => mockEdited(...args),
  handleArtifactEditCheck: (...args) => mockCheck(...args),
  equalSecret: (a, b) => String(a) === String(b),
}));

const artifactsShare = require('./artifactsShare');

const app = express();
app.use(express.json());
app.use('/api/artifacts', artifactsShare);

describe('artifactd edit callback routes', () => {
  const old = process.env.ARTIFACTD_NOTIFY_TOKEN;
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.ARTIFACTD_NOTIFY_TOKEN = 'notify-secret';
  });
  afterAll(() => {
    if (old === undefined) delete process.env.ARTIFACTD_NOTIFY_TOKEN;
    else process.env.ARTIFACTD_NOTIFY_TOKEN = old;
  });

  it('refuses a missing or wrong bearer', async () => {
    const missing = await request(app).post('/api/artifacts/edited').send({});
    expect(missing.status).toBe(401);
    const wrong = await request(app)
      .post('/api/artifacts/edited')
      .set('Authorization', 'Bearer wrong')
      .send({});
    expect(wrong.status).toBe(401);
    expect(mockEdited).not.toHaveBeenCalled();
  });

  it('refuses when ARTIFACTD_NOTIFY_TOKEN is not configured', async () => {
    delete process.env.ARTIFACTD_NOTIFY_TOKEN;
    const res = await request(app)
      .post('/api/artifacts/edited')
      .set('Authorization', 'Bearer notify-secret')
      .send({});
    expect(res.status).toBe(503);
  });

  it('passes an authenticated edit to the handler', async () => {
    const body = { artifact_id: 'a', origin: { kind: 'letibot', seat: 'box/s-1' } };
    const res = await request(app)
      .post('/api/artifacts/edited')
      .set('Authorization', 'Bearer notify-secret')
      .send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ notified: true });
    expect(mockEdited).toHaveBeenCalledWith(body, {
      appConfig: { endpoints: { custom: [] } },
    });
  });

  it('answers the edit check with the same bearer', async () => {
    const body = { origin: { kind: 'letibot', seat: 'box/s-1' } };
    const res = await request(app)
      .post('/api/artifacts/edit-check')
      .set('Authorization', 'Bearer notify-secret')
      .send(body);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ bound: true, remote_control: true, session: 's-1' });
    expect(mockCheck).toHaveBeenCalledWith(body, {
      appConfig: { endpoints: { custom: [] } },
    });
  });
});
