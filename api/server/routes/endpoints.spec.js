/**
 * A dead provider hides itself: a 402 greys its endpoint on the route the picker reads, an
 * administrator's models request re-probes it at once, and a provider that answers again is
 * selectable once more — all without a restart.
 */
const express = require('express');
const request = require('supertest');

jest.mock('~/server/middleware/requireJwtAuth', () => (req, res, next) => {
  const id = req.headers['x-test-user'];
  if (!id) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  req.user = { id, _id: id, role: req.headers['x-test-role'] ?? 'USER', name: 'Test' };
  next();
});
jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = {};
  next();
});
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: jest.fn((req, res, next) => next()),
}));
jest.mock('~/server/middleware/roles/capabilities', () => ({
  hasCapability: jest.fn(),
}));
jest.mock('~/server/services/Config', () => ({
  getEndpointsConfig: jest.fn(),
}));
jest.mock('~/server/controllers/ModelController', () => ({
  modelController: (_req, res) => res.json({ models: 'served' }),
}));

const { hasCapability } = require('~/server/middleware/roles/capabilities');
const { getEndpointsConfig } = require('~/server/services/Config');
const { noteTurnError, resetAvailability } = require('~/server/services/Endpoints/availability');

const endpoints = require('./endpoints');
const models = require('./models');

const endpointsConfig = {
  Healthy: { baseURL: 'http://mock:8000/healthy/v1', apiKey: 'mock-key', models: ['ok'] },
  Broke: { baseURL: 'http://mock:8000/broke/v1', apiKey: 'mock-key', models: ['broke-402'] },
};

/** The provider's answer, as a fetch response. */
const answer = (status) => ({ status, json: async () => ({}), text: async () => '' });

let app;
let fetchMock;

beforeAll(() => {
  app = express();
  app.use('/api/endpoints', endpoints);
  app.use('/api/models', models);
  fetchMock = jest.spyOn(globalThis, 'fetch');
});

afterAll(async () => {
  fetchMock.mockRestore();
});

beforeEach(() => {
  resetAvailability();
  fetchMock.mockReset();
  hasCapability.mockReset();
  getEndpointsConfig.mockReset().mockResolvedValue(endpointsConfig);
});

const failOnBroke = (status) =>
  noteTurnError({ endpoint: 'Broke', error: { response: { status } } });

describe('the endpoint config the picker reads', () => {
  it('greys an endpoint a 402 ended a turn on, and leaves the others alone', async () => {
    failOnBroke(402);
    const res = await request(app).get('/api/endpoints').set('x-test-user', 'u1').expect(200);

    const served = JSON.parse(res.text);
    expect(served.Broke.availability).toEqual({
      unavailable: true,
      reason: 'out_of_balance',
      since: expect.any(Number),
    });
    expect(served.Broke.baseURL).toBe(endpointsConfig.Broke.baseURL);
    expect(served.Healthy).toEqual(endpointsConfig.Healthy);
  });

  it('carries nothing extra while every endpoint is selectable', async () => {
    const res = await request(app).get('/api/endpoints').set('x-test-user', 'u1').expect(200);
    expect(JSON.parse(res.text)).toEqual(endpointsConfig);
  });

  /** The address a probe asks is the one the server just served. */
  it('keeps the config it served, so a probe with no config of its own still reaches the provider', async () => {
    failOnBroke(402);
    await request(app).get('/api/endpoints').set('x-test-user', 'u1');
    fetchMock.mockResolvedValue(answer(200));

    const { reprobe } = require('~/server/services/Endpoints/availability');
    expect(await reprobe()).toEqual({ Broke: 'cleared' });
    expect(fetchMock.mock.calls[0][0]).toBe('http://mock:8000/broke/v1/chat/completions');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('broke-402');
  });
});

describe('an administrator asking for the models', () => {
  it('re-probes the dead provider at once, and the picker sees it selectable again', async () => {
    failOnBroke(402);
    hasCapability.mockResolvedValue(true);
    fetchMock.mockResolvedValue(answer(200));

    const res = await request(app).get('/api/models').set('x-test-user', 'admin').expect(200);
    expect(res.body).toEqual({ models: 'served' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('http://mock:8000/broke/v1/chat/completions');

    const served = await request(app).get('/api/endpoints').set('x-test-user', 'admin');
    expect(JSON.parse(served.text).Broke).toEqual(endpointsConfig.Broke);
  });

  it('keeps the endpoint grey when the provider still answers 402', async () => {
    failOnBroke(402);
    hasCapability.mockResolvedValue(true);
    fetchMock.mockResolvedValue(answer(402));

    await request(app).get('/api/models').set('x-test-user', 'admin').expect(200);
    const served = await request(app).get('/api/endpoints').set('x-test-user', 'admin');
    expect(JSON.parse(served.text).Broke.availability.reason).toBe('out_of_balance');
  });

  it("does not spend a probe on anyone else's request", async () => {
    failOnBroke(402);
    hasCapability.mockResolvedValue(false);

    await request(app).get('/api/models').set('x-test-user', 'u1').expect(200);
    expect(fetchMock).not.toHaveBeenCalled();
    const served = await request(app).get('/api/endpoints').set('x-test-user', 'u1');
    expect(JSON.parse(served.text).Broke.availability.unavailable).toBe(true);
  });

  it('asks nobody anything while every endpoint is selectable', async () => {
    await request(app).get('/api/models').set('x-test-user', 'admin').expect(200);
    expect(hasCapability).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the letibot endpoint by role', () => {
  const withLetibot = {
    ...endpointsConfig,
    letibot: { baseURL: 'http://head/v1', userProvide: true, models: [] },
    Paired: { baseURL: 'http://head2/v1', letibotPairing: true, models: [] },
  };

  it.each(['USER', 'KID'])('is not offered to %s, whatever key it holds', async (role) => {
    getEndpointsConfig.mockResolvedValue(withLetibot);
    const res = await request(app)
      .get('/api/endpoints')
      .set('x-test-user', 'kid')
      .set('x-test-role', role)
      .expect(200);
    expect(Object.keys(JSON.parse(res.text)).sort()).toEqual(['Broke', 'Healthy']);
  });

  it('stays in the admin picker', async () => {
    getEndpointsConfig.mockResolvedValue(withLetibot);
    const res = await request(app)
      .get('/api/endpoints')
      .set('x-test-user', 'alex')
      .set('x-test-role', 'ADMIN')
      .expect(200);
    expect(Object.keys(JSON.parse(res.text)).sort()).toEqual([
      'Broke',
      'Healthy',
      'Paired',
      'letibot',
    ]);
  });
});
