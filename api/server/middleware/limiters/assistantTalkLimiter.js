const rateLimit = require('express-rate-limit');
const { limiterCache } = require('@librechat/api');

/**
 * Per-person cap on `POST /api/assistant/talk` for everyone but kids, whose daily budget and
 * allowed hours already bound them and answer in words. ASSISTANT_TALK_MAX=0 turns it off.
 */
const settings = () => {
  const parsedMax = parseInt(process.env.ASSISTANT_TALK_MAX, 10);
  const max = Number.isNaN(parsedMax) ? 30 : parsedMax;
  const windowInMinutes = parseInt(process.env.ASSISTANT_TALK_WINDOW, 10) || 1;
  return { max, windowInMinutes, windowMs: windowInMinutes * 60 * 1000 };
};

const createAssistantTalkLimiter = ({ isKid }) => {
  const { max, windowInMinutes, windowMs } = settings();
  if (max <= 0) {
    return (_req, _res, next) => next();
  }
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => String(req.user?.id ?? req.user?._id ?? ''),
    skip: async (req) => {
      try {
        return await isKid(req.user);
      } catch {
        return false;
      }
    },
    handler: (_req, res) =>
      res.status(429).json({
        error: `Too many requests to the assistant. Try again in ${windowInMinutes} min.`,
        code: 'rate_limited',
      }),
    store: limiterCache('assistant_talk_limiter'),
  });
};

module.exports = createAssistantTalkLimiter;
