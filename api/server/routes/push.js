/**
 * Web push for one account's devices.
 *
 * POST /api/push/subscribe   { endpoint, keys: { p256dh, auth }, ua? }  store this device
 * POST /api/push/unsubscribe { endpoint }                              forget it
 * POST /api/push/test                                                  one notification to every device
 * GET  /api/push/prefs                                                 which kinds are on
 * POST /api/push/prefs       { cards?, mentions?, sharedChat? }        set them
 * POST /api/push/presence    { conversationId, focused }               what this tab is looking at
 *
 * The subscription is the device's push credential: nothing here logs it or hands it back, and
 * the server's private VAPID key never appears in a response. Without a key pair the feature is
 * off and every route answers 503, so a client hides itself.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { RoleCapability, roleCan } = require('librechat-data-provider');
const requireJwtAuth = require('~/server/middleware/requireJwtAuth');
const { getPush, presence } = require('~/server/services/Push');

const router = express.Router();

const userIdOf = (req) => String(req.user?.id ?? req.user?._id ?? '');

const DISABLED = {
  ok: false,
  code: 'push_disabled',
  error: 'Web push notifications are not configured on this server',
};

const REFUSALS = {
  bad_endpoint: 'A push endpoint must be an https address this server may reach',
  bad_keys: 'The subscription keys are not a Web Push subscription',
};

router.post('/subscribe', requireJwtAuth, async (req, res) => {
  const { endpoint, keys, ua } = req.body ?? {};
  try {
    const result = await getPush().subscribe({ userId: userIdOf(req), endpoint, keys, ua });
    if (result.ok) {
      return res.json({ ok: true });
    }
    if (result.code === 'push_disabled') {
      return res.status(503).json(DISABLED);
    }
    return res.status(400).json({ ok: false, code: result.code, error: REFUSALS[result.code] });
  } catch (error) {
    logger.warn('[push] subscribe failed', error?.message);
    return res.status(500).json({ error: 'Could not store the subscription' });
  }
});

router.post('/unsubscribe', requireJwtAuth, async (req, res) => {
  try {
    const { endpoint } = req.body ?? {};
    await getPush().unsubscribe({ userId: userIdOf(req), endpoint });
    return res.json({ ok: true });
  } catch (error) {
    logger.warn('[push] unsubscribe failed', error?.message);
    return res.status(500).json({ error: 'Could not remove the subscription' });
  }
});

router.post('/test', requireJwtAuth, async (req, res) => {
  const push = getPush();
  if (!push.isEnabled()) {
    return res.status(503).json(DISABLED);
  }
  try {
    return res.json(await push.test(userIdOf(req)));
  } catch (error) {
    logger.warn('[push] test notification failed', error?.message);
    return res.status(500).json({ error: 'Could not send the test notification' });
  }
});

router.get('/prefs', requireJwtAuth, async (req, res) => {
  try {
    return res.json(await getPush().prefs(userIdOf(req)));
  } catch (error) {
    logger.warn('[push] prefs read failed', error?.message);
    return res.status(500).json({ error: 'Could not read notification preferences' });
  }
});

router.post('/prefs', requireJwtAuth, async (req, res) => {
  const patch = req.body ?? {};
  /* letibot cards are the operator's signal; a role without it has no such row to set. */
  if ('cards' in patch && !roleCan(req.user?.role, RoleCapability.letibotSignals)) {
    return res.status(403).json({ message: 'Not available for this account', code: 'not_offered' });
  }
  try {
    return res.json(await getPush().setPrefs(userIdOf(req), patch));
  } catch (error) {
    logger.warn('[push] prefs write failed', error?.message);
    return res.status(500).json({ error: 'Could not save notification preferences' });
  }
});

router.post('/presence', requireJwtAuth, (req, res) => {
  const { conversationId, focused } = req.body ?? {};
  const id =
    typeof conversationId === 'string' && conversationId.trim() !== ''
      ? conversationId.trim().slice(0, 128)
      : null;
  presence.report(userIdOf(req), { conversationId: id, focused: focused === true });
  return res.json({ ok: true });
});

module.exports = router;
