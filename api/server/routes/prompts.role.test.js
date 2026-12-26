/** The prompts routes refuse a role the capability table gives no prompts, before any ACL. */
const express = require('express');
const request = require('supertest');

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => {
    req.user = { id: 'u1', role: req.headers['x-test-role'] };
    next();
  },
  configMiddleware: (req, res, next) => next(),
  canAccessPromptGroupResource: () => (req, res, next) => next(),
  canAccessPromptViaGroup: () => (req, res, next) => next(),
  promptUsageLimiter: (req, res, next) => next(),
  promptResolveLimiter: (req, res, next) => next(),
}));
jest.mock('~/models', () => ({ getRoleByName: jest.fn() }));
jest.mock('~/cache', () => ({ getLogStores: () => ({}) }));
jest.mock('~/server/services/PermissionService', () => ({ getEffectivePermissions: jest.fn() }));
jest.mock('~/server/services/Prompts', () => ({ promptService: {} }));

describe('prompts routes by role', () => {
  let app;
  beforeAll(() => {
    app = express();
    app.use(express.json());
    app.use('/api/prompts', require('./prompts'));
  });

  it.each(['USER', 'KID', undefined])('%s is refused', async (role) => {
    const r = request(app).get('/api/prompts/groups');
    const res = await (role ? r.set('x-test-role', role) : r);
    expect(res.status).toBe(403);
  });
});
