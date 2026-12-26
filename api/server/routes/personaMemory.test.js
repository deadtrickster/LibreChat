const express = require('express');
const request = require('supertest');

let mockUserId = 'owner';
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, _res, next) => {
    req.user = { id: mockUserId };
    next();
  },
}));

const mockMemory = {
  isEnabled: jest.fn(() => true),
  personaOwner: jest.fn(async (id) => (id === 'p1' ? 'owner' : null)),
  listMemory: jest.fn(async () => [
    { person: { id: 'member', kind: 'user', name: 'Mark' }, facts: [{ id: 'f1', text: 'x' }] },
  ]),
  forget: jest.fn(async (_p, factId) => factId === 'f1'),
  MemoryError: class MemoryError extends Error {},
};
jest.mock('~/server/services/PersonaMemory', () => mockMemory);

const router = require('./personaMemory');

const app = express();
app.use(express.json());
app.use('/api/social/personas/:id/memory', router);

beforeEach(() => {
  mockUserId = 'owner';
});

describe('persona memory routes', () => {
  test('owner reads memory grouped by person', async () => {
    const res = await request(app).get('/api/social/personas/p1/memory');
    expect(res.status).toBe(200);
    expect(res.body.groups[0].person.name).toBe('Mark');
    expect(mockMemory.listMemory).toHaveBeenCalledWith('p1', { includeInvalid: false });
  });

  test('owner deletes a fact for good', async () => {
    const res = await request(app).delete('/api/social/personas/p1/memory/f1');
    expect(res.status).toBe(200);
    expect(mockMemory.forget).toHaveBeenCalledWith('p1', 'f1', { hard: true });
    expect((await request(app).delete('/api/social/personas/p1/memory/f2')).status).toBe(404);
  });

  test.each(['stranger', 'member'])('%s gets 403 on read and delete', async (user) => {
    mockUserId = user;
    expect((await request(app).get('/api/social/personas/p1/memory')).status).toBe(403);
    expect((await request(app).delete('/api/social/personas/p1/memory/f1')).status).toBe(403);
    expect(mockMemory.forget).not.toHaveBeenCalled();
  });

  test('unknown persona 404, feature off 404', async () => {
    expect((await request(app).get('/api/social/personas/p2/memory')).status).toBe(404);
    mockMemory.isEnabled.mockReturnValueOnce(false);
    expect((await request(app).get('/api/social/personas/p1/memory')).status).toBe(404);
  });
});
