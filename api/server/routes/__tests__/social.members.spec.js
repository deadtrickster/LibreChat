const express = require('express');
const request = require('supertest');

const mockUser = { id: '64b000000000000000000001', name: 'Alex', username: 'alex' };

jest.mock('~/server/services/Social', () => {
  class SocialError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }
  return {
    SocialError,
    isEnabled: () => true,
    isMember: async () => true,
    listMembers: async () => [],
  };
});
jest.mock('~/server/services/Collab', () => ({}));
jest.mock('~/models', () => ({}));
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, _res, next) => {
    req.user = mockUser;
    next();
  },
}));

const router = require('../social');

describe('GET /conversations/:id/members', () => {
  it('names the owner of a chat nobody else has joined yet', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/social', router);
    const res = await request(app).get('/api/social/conversations/c1/members');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { userId: mockUser.id, name: 'Alex', username: 'alex', role: 'owner' },
    ]);
  });
});
