/**
 * The boot guard's report: logged with the user agent and the errors, rate limited, no login.
 */
const express = require('express');
const request = require('supertest');
const { logger } = require('@librechat/data-schemas');
const { createBootReportRouter } = require('./bootReport');

function app() {
  const a = express();
  a.use('/api/boot-report', createBootReportRouter());
  return a;
}

describe('/api/boot-report', () => {
  it('logs the user agent, the kind and the errors', async () => {
    const res = await request(app())
      .post('/api/boot-report')
      .set('User-Agent', 'Mozilla/5.0 (Linux; Android 11) Chrome/83.0.4103.106')
      .send({ kind: 'too-old', path: '/c/new', errors: ["SyntaxError: Unexpected token '='"] });
    expect(res.status).toBe(204);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/too-old.*\/c\/new.*Chrome\/83\.0\.4103\.106/),
      { errors: ["SyntaxError: Unexpected token '='"] },
    );
  });

  it('takes a body that is not what it expects without failing', async () => {
    const res = await request(app())
      .post('/api/boot-report')
      .send({ errors: 'x', kind: { a: 1 } });
    expect(res.status).toBe(204);
  });

  it('stops after ten reports from one address', async () => {
    const a = app();
    for (let i = 0; i < 10; i++) {
      expect((await request(a).post('/api/boot-report').send({})).status).toBe(204);
    }
    expect((await request(a).post('/api/boot-report').send({})).status).toBe(429);
  });
});
