/**
 * Head-facing routes by role: USER, KID and any role the capability table does not name are
 * refused before a head call, whatever key the account holds; the admin passes the gate.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);

let mockUser;

jest.mock('~/server/middleware/requireJwtAuth', () => (req, _res, next) => {
  req.user = mockUser;
  next();
});
jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = { endpoints: { custom: [{ name: 'letibot', apiKey: 'user_provided' }] } };
  next();
});

const router = require('./letibot');

function load() {
  const app = express();
  app.use(express.json());
  app.use('/api/letibot', router);
  return app;
}

const GATED = [
  ['get', '/api/letibot/attention?endpoint=letibot'],
  ['get', '/api/letibot/sessions?endpoint=letibot'],
  ['get', '/api/letibot/rooms?endpoint=letibot'],
  ['get', '/api/letibot/seats?endpoint=letibot'],
  ['get', '/api/letibot/projects?endpoint=letibot'],
  ['get', '/api/letibot/banners?endpoint=letibot'],
  ['get', '/api/letibot/cards?endpoint=letibot&model=s1'],
  ['get', '/api/letibot/signals/prefs?endpoint=letibot'],
  ['post', '/api/letibot/digest/now'],
  ['get', '/api/letibot/sessions/s1/conversation?endpoint=letibot'],
  ['post', '/api/letibot/pair/start'],
];

describe.each(['USER', 'KID', 'PIP', undefined])('role %s', (role) => {
  beforeEach(() => {
    mockUser = { id: new mongoose.Types.ObjectId().toString(), role };
  });

  it.each(GATED)('%s %s is not offered', async (method, url) => {
    const res = await request(load())[method](url).send({ endpoint: 'letibot' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: { code: 'not_offered', message: 'Not available' } });
  });
});

describe('the admin', () => {
  beforeEach(() => {
    mockUser = { id: new mongoose.Types.ObjectId().toString(), role: 'ADMIN' };
  });

  it.each(['/api/letibot/signals/prefs', '/api/letibot/sessions/s1/conversation'])(
    'GET %s passes the role gate to the route itself',
    async (url) => {
      const res = await request(load()).get(url);
      expect(res.status).toBe(400);
    },
  );
});
