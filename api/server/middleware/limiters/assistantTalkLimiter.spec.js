const express = require('express');
const request = require('supertest');

jest.mock('@librechat/api', () => ({ limiterCache: jest.fn(() => undefined) }));

describe('assistant talk limiter', () => {
  let originalEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    jest.resetModules();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  const buildApp = (kids = new Set()) => {
    const createAssistantTalkLimiter = require('./assistantTalkLimiter');
    const limiter = createAssistantTalkLimiter({ isKid: async (user) => kids.has(user.id) });
    const app = express();
    app.post(
      '/talk',
      (req, _res, next) => {
        req.user = { id: req.get('x-user') };
        next();
      },
      limiter,
      (_req, res) => res.json({ ok: true }),
    );
    return app;
  };
  const talk = (app, user) => request(app).post('/talk').set('x-user', user);
  const statuses = async (app, user, n) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push((await talk(app, user)).status);
    }
    return [...new Set(out)];
  };

  it('caps an adult per person and window, and says when to retry', async () => {
    process.env.ASSISTANT_TALK_MAX = '2';
    const app = buildApp();
    await talk(app, 'alex').expect(200);
    await talk(app, 'alex').expect(200);
    const capped = await talk(app, 'alex').expect(429);
    expect(capped.body).toEqual({
      error: 'Too many requests to the assistant. Try again in 1 min.',
      code: 'rate_limited',
    });
    expect(capped.headers['ratelimit-policy']).toBeDefined();
    await talk(app, 'sam').expect(200);
  });

  it('leaves kids to their daily budget', async () => {
    process.env.ASSISTANT_TALK_MAX = '1';
    const app = buildApp(new Set(['kid']));
    expect(await statuses(app, 'kid', 3)).toEqual([200]);
  });

  it('defaults to 30 a minute and turns off at 0', async () => {
    delete process.env.ASSISTANT_TALK_MAX;
    let app = buildApp();
    expect(await statuses(app, 'alex', 30)).toEqual([200]);
    await talk(app, 'alex').expect(429);

    jest.resetModules();
    process.env.ASSISTANT_TALK_MAX = '0';
    app = buildApp();
    expect(await statuses(app, 'alex', 40)).toEqual([200]);
  });
});
