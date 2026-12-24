const crypto = require('crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const uap = require('ua-parser-js');
const { logger } = require('@librechat/data-schemas');
const { SystemRoles } = require('librechat-data-provider');
const { limiterCache, removePorts } = require('@librechat/api');
const { createGrantStore } = require('~/server/services/DeviceLogin/grants');
const { setAuthTokens } = require('~/server/services/AuthService');
const { requireJwtAuth } = require('~/server/middleware');
const db = require('~/models');

/**
 * Sign in on a TV or another keyboard-less device with a code a signed-in phone approves
 * (OAuth device authorization grant, RFC 8628 shape). The device gets the same session a password
 * login gives, for the account the approver chose.
 */

const DEVICE_PROVIDER = 'device';
const ACCOUNT_FIELDS = '_id name username email role provider';
const NAME_MAX = 60;
const UA_MAX = 300;

const minutes = (n) => n * 60 * 1000;

function limiter(name, { windowMs, max, keyGenerator = removePorts, skipSuccessfulRequests }) {
  return rateLimit({
    windowMs,
    max,
    keyGenerator,
    skipSuccessfulRequests,
    store: limiterCache(name),
    handler: (req, res) => {
      logger.warn(`[deviceLogin] rate limited: ${name} [ip: ${removePorts(req)}]`);
      res.status(429).json({ error: 'too_many_requests' });
    },
  });
}

/** One line of printable text: control characters become spaces. */
function cleanText(value, max) {
  if (typeof value !== 'string') {
    return null;
  }
  const printable = Array.from(value, (c) => (c.charCodeAt(0) < 32 || c === '\u007f' ? ' ' : c));
  return printable.join('').replace(/\s+/g, ' ').trim().slice(0, max) || null;
}

/** "Chrome 120 on Android 12 (Dune HD)": enough for a person to recognise the box. */
function describeAgent(raw) {
  const ua = uap(raw ?? '');
  const browser = [ua.browser.name, ua.browser.major].filter(Boolean).join(' ');
  const os = [ua.os.name, ua.os.version].filter(Boolean).join(' ');
  const device = [ua.device.vendor, ua.device.model].filter(Boolean).join(' ');
  const parts = [browser, os && `on ${os}`, device && `(${device})`].filter(Boolean);
  return parts.length ? parts.join(' ') : null;
}

const isAdmin = (user) => user?.role === SystemRoles.ADMIN;

function accountView(u, selfId) {
  const id = u._id.toString();
  const isDevice = u.provider === DEVICE_PROVIDER;
  let kind = isDevice ? 'device' : 'person';
  if (id === selfId) {
    kind = 'self';
  }
  return {
    id,
    name: u.name || u.username || u.email,
    email: isDevice ? null : u.email,
    role: u.role,
    kind,
  };
}

/** Who an admin may sign a device in as: themselves, device accounts, and any non-admin. */
async function choosableAccounts(req) {
  const others = await db.findUsers({ role: { $ne: SystemRoles.ADMIN } }, ACCOUNT_FIELDS, {
    limit: 200,
    sort: { name: 1 },
  });
  const self = await db.getUserById(req.user.id, ACCOUNT_FIELDS);
  const list = [self, ...others].filter(Boolean).map((u) => accountView(u, req.user.id));
  const order = { self: 0, device: 1, person: 2 };
  return list.sort((a, b) => order[a.kind] - order[b.kind]);
}

/** Roles an admin may give a device account: every role but ADMIN. */
async function deviceRoles() {
  const roles = await db.listRoles({ limit: 100 });
  return roles.map((r) => r.name).filter((name) => name && name !== SystemRoles.ADMIN);
}

async function audit(req, input) {
  try {
    await db.recordAuditEntry({
      ...input,
      tenantId: input.tenantId ?? req.user?.tenantId,
      context: { ip: removePorts(req), userAgent: cleanText(req.headers['user-agent'], UA_MAX) },
    });
  } catch (err) {
    logger.error('[deviceLogin] audit write failed', err);
  }
}

const actorOf = (req) => ({
  type: 'user',
  id: req.user.id,
  name: req.user.name || req.user.username || req.user.email || req.user.id,
});

const ENTRY_STATUS = { not_found: 404, expired: 410, already_used: 409 };

function createDeviceLoginRouter({ store = createGrantStore(), mintTokens = setAuthTokens } = {}) {
  const router = express.Router();
  router.use(express.json({ limit: '8kb' }));
  const codeLimiter = limiter('device_login_code', { windowMs: minutes(15), max: 30 });
  const tokenLimiter = limiter('device_login_token', { windowMs: minutes(1), max: 60 });
  /** Wrong or stale codes typed on /activate count; a code that resolves does not. */
  const entryUserLimiter = limiter('device_login_entry_user', {
    windowMs: minutes(15),
    max: 10,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `u:${req.user?.id ?? removePorts(req)}`,
  });
  const entryIpLimiter = limiter('device_login_entry_ip', {
    windowMs: minutes(15),
    max: 30,
    skipSuccessfulRequests: true,
  });

  router.post('/code', codeLimiter, (req, res) => {
    const userAgent = cleanText(req.headers['user-agent'], UA_MAX);
    const issued = store.create({
      name: cleanText(req.body?.name, NAME_MAX),
      userAgent: describeAgent(userAgent) ?? userAgent,
      ip: removePorts(req),
      expiresIn: req.body?.expires_in,
    });
    if (!issued) {
      logger.warn('[deviceLogin] refused a code: too many pending');
      return res.status(503).json({ error: 'temporarily_unavailable' });
    }
    logger.info(`[deviceLogin] code issued [grant: ${issued.id}] [ip: ${removePorts(req)}]`);
    res.set('Cache-Control', 'no-store');
    return res.status(200).json({
      device_code: issued.deviceCode,
      user_code: issued.userCode,
      verification_uri: '/activate',
      verification_uri_complete: `/activate?code=${encodeURIComponent(issued.userCode)}`,
      expires_in: issued.expiresIn,
      interval: issued.interval,
    });
  });

  router.post('/token', tokenLimiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const result = store.poll(req.body?.device_code);
    if (result.error) {
      const body = { error: result.error };
      if (result.interval) {
        body.interval = result.interval;
      }
      return res.status(400).json(body);
    }
    const { approved } = result;
    try {
      const account = await db.getUserById(approved.accountId, ACCOUNT_FIELDS + ' avatar');
      if (!account) {
        logger.warn(`[deviceLogin] approved account is gone [grant: ${approved.id}]`);
        return res.status(400).json({ error: 'access_denied' });
      }
      const token = await mintTokens(account._id, res, null, req);
      logger.info(
        `[deviceLogin] device signed in [grant: ${approved.id}] [account: ${account._id}] [approver: ${approved.decidedBy}]`,
      );
      await audit(req, {
        action: 'device_login.completed',
        actor: { type: 'user', id: approved.decidedBy, name: approved.decidedByName },
        target: { type: 'user', id: account._id, name: account.name || account.email },
        metadata: { grant: approved.id, device: approved.name },
        tenantId: account.tenantId,
      });
      const user = { ...accountView(account, ''), _id: account._id, avatar: account.avatar };
      return res.status(200).json({ token, user });
    } catch (err) {
      logger.error('[deviceLogin] minting the device session failed', err);
      return res.status(500).json({ error: 'server_error' });
    }
  });

  const entry = [requireJwtAuth, entryIpLimiter, entryUserLimiter];

  router.post('/lookup', entry, async (req, res) => {
    const found = store.lookup(req.body?.user_code);
    if (found.error) {
      logger.warn(`[deviceLogin] lookup failed: ${found.error} [user: ${req.user.id}]`);
      return res.status(ENTRY_STATUS[found.error]).json({ error: found.error });
    }
    const self = accountView({ ...req.user, _id: req.user.id }, req.user.id);
    const body = { device: found.device, account: self, canChoose: isAdmin(req.user) };
    if (body.canChoose) {
      body.accounts = await choosableAccounts(req);
      body.roles = await deviceRoles();
      body.defaultRole = process.env.DEVICE_ACCOUNT_ROLE?.trim() || SystemRoles.USER;
    }
    return res.status(200).json(body);
  });

  router.post('/approve', entry, async (req, res) => {
    const wanted = req.body?.account_id ? String(req.body.account_id) : req.user.id;
    let target = null;
    if (wanted === req.user.id) {
      target = await db.getUserById(req.user.id, ACCOUNT_FIELDS);
    } else if (isAdmin(req.user)) {
      target = await db.getUserById(wanted, ACCOUNT_FIELDS).catch(() => null);
      if (target && target.role === SystemRoles.ADMIN) {
        target = null;
      }
    }
    if (!target) {
      logger.warn(`[deviceLogin] approve refused: account not allowed [user: ${req.user.id}]`);
      return res.status(403).json({ error: 'account_not_allowed' });
    }
    const decided = store.approve(req.body?.user_code, {
      approverId: req.user.id,
      approverName: actorOf(req).name,
      accountId: target._id.toString(),
    });
    if (decided.error) {
      return res.status(ENTRY_STATUS[decided.error]).json({ error: decided.error });
    }
    logger.info(
      `[deviceLogin] approved [grant: ${decided.device.id}] [approver: ${req.user.id}] [account: ${target._id}]`,
    );
    await audit(req, {
      action: 'device_login.approved',
      actor: actorOf(req),
      target: { type: 'user', id: target._id, name: target.name || target.email },
      metadata: {
        grant: decided.device.id,
        device: decided.device.name,
        agent: decided.device.userAgent,
      },
    });
    return res.status(200).json({ ok: true, account: accountView(target, req.user.id) });
  });

  router.post('/deny', entry, async (req, res) => {
    const decided = store.deny(req.body?.user_code, { approverId: req.user.id });
    if (decided.error) {
      return res.status(ENTRY_STATUS[decided.error]).json({ error: decided.error });
    }
    logger.info(`[deviceLogin] denied [grant: ${decided.device.id}] [user: ${req.user.id}]`);
    await audit(req, {
      action: 'device_login.denied',
      actor: actorOf(req),
      target: { type: 'device', id: decided.device.id, name: decided.device.name ?? undefined },
      metadata: { agent: decided.device.userAgent },
      outcome: 'denied',
    });
    return res.status(200).json({ ok: true });
  });

  /** An admin makes a shared account for a box, e.g. "Living room TV": no password, no email,
   *  role USER unless the admin picks another non-admin role. */
  router.post('/accounts', requireJwtAuth, async (req, res) => {
    if (!isAdmin(req.user)) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const name = cleanText(req.body?.name, NAME_MAX);
    if (!name) {
      return res.status(400).json({ error: 'name_required' });
    }
    const role =
      cleanText(req.body?.role, 40) || process.env.DEVICE_ACCOUNT_ROLE?.trim() || SystemRoles.USER;
    if (role === SystemRoles.ADMIN || !(await deviceRoles()).includes(role)) {
      return res.status(400).json({ error: 'role_not_allowed' });
    }
    try {
      const created = await db.createUser(
        {
          name,
          username: '',
          email: `device-${crypto.randomBytes(6).toString('hex')}@devices.invalid`,
          emailVerified: true,
          provider: DEVICE_PROVIDER,
          role,
        },
        undefined,
        true,
        true,
      );
      logger.info(`[deviceLogin] device account created [id: ${created._id}] [by: ${req.user.id}]`);
      await audit(req, {
        action: 'user.device_account_created',
        actor: actorOf(req),
        target: { type: 'user', id: created._id, name },
        metadata: { role },
      });
      return res.status(201).json({ account: accountView(created, req.user.id) });
    } catch (err) {
      logger.error('[deviceLogin] creating a device account failed', err);
      return res.status(500).json({ error: 'server_error' });
    }
  });

  return router;
}

module.exports = createDeviceLoginRouter();
module.exports.createDeviceLoginRouter = createDeviceLoginRouter;
module.exports.describeAgent = describeAgent;
module.exports.DEVICE_PROVIDER = DEVICE_PROVIDER;
