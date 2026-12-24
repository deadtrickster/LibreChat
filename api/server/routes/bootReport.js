const express = require('express');
const rateLimit = require('express-rate-limit');
const { logger } = require('@librechat/data-schemas');
const { limiterCache, removePorts } = require('@librechat/api');

/**
 * The page's boot guard reports here when the app never started: the user agent and the first
 * errors, so a browser too old for the bundle shows up in the server log. No login, small body.
 */
const clean = (value, max) =>
  String(value ?? '')
    .replace(/[^\x20-\x7e\u00a0-\uffff]/g, ' ')
    .slice(0, max);

function createBootReportRouter() {
  const router = express.Router();
  const limiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 10,
    keyGenerator: removePorts,
    store: limiterCache('boot_report_limiter'),
    handler: (req, res) => res.status(429).end(),
  });
  router.post('/', limiter, express.json({ limit: '8kb' }), (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const errors = Array.isArray(body.errors)
      ? body.errors.slice(0, 8).map((e) => clean(e, 300))
      : [];
    logger.warn(
      `[bootReport] the client did not start [kind: ${clean(body.kind, 20)}] [path: ${clean(body.path, 200)}] [ip: ${removePorts(req)}] [ua: ${clean(req.headers['user-agent'], 300)}]`,
      { errors },
    );
    res.status(204).end();
  });
  return router;
}

module.exports = createBootReportRouter();
module.exports.createBootReportRouter = createBootReportRouter;
