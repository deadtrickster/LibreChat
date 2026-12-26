/**
 * The phrase route: a tool row no template covers asks the small model for a sentence. The model
 * is the OpenAI-compatible server the environment names; the browser sends the tool, its argument
 * keys and its target, and no argument value reaches the model.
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

const fetchMock = jest.fn();
const realFetch = global.fetch;

const router = require('./letibot');

function load() {
  const app = express();
  app.use(express.json());
  app.use('/api/letibot', router);
  return app;
}

beforeEach(() => {
  mockUser = { role: 'ADMIN', id: 'user-1' };
  fetchMock.mockReset();
  global.fetch = fetchMock;
  delete process.env.LETIBOT_PHRASE_MODEL_URL;
  delete process.env.LETIBOT_PHRASE_MODEL;
  delete process.env.LETIBOT_PHRASE_CACHE;
});

afterAll(() => {
  global.fetch = realFetch;
});

test('with no model configured the row keeps its fallback', async () => {
  const res = await request(load())
    .post('/api/letibot/phrase')
    .send({ name: 'render_scad_mcp_cad', argKeys: ['source'], target: 'cube' });
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ phrase: null, reason: 'disabled' });
  expect(fetchMock).not.toHaveBeenCalled();
});

test('a call without a tool name is refused', async () => {
  const res = await request(load()).post('/api/letibot/phrase').send({ argKeys: [] });
  expect(res.status).toBe(400);
});

test('the model is asked by shape once, and answers both tenses', async () => {
  process.env.LETIBOT_PHRASE_MODEL_URL = 'http://phrase.example.test/v1';
  process.env.LETIBOT_PHRASE_MODEL = 'qwen4';
  fetchMock.mockResolvedValue({
    json: async () => ({
      choices: [
        { message: { content: '{"done":"Rendered the cube","running":"Rendering the cube…"}' } },
      ],
    }),
  });
  const app = load();
  const ask = { name: 'render_scad_mcp_cad', argKeys: ['source', 'name'], target: 'cube' };
  const first = await request(app).post('/api/letibot/phrase').send(ask);
  const second = await request(app).post('/api/letibot/phrase').send(ask);
  expect(first.body).toEqual({
    phrase: { done: 'Rendered the cube', running: 'Rendering the cube…' },
  });
  expect(second.body).toEqual(first.body);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('http://phrase.example.test/v1/chat/completions');
  const sent = JSON.parse(init.body);
  expect(sent.model).toBe('qwen4');
  expect(sent.messages[1].content).toBe(
    'tool: render_scad_mcp_cad\nargument keys: name, source\ntarget: cube',
  );
});
