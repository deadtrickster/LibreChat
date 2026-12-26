const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { choices, kidDefault } = require('./themeIds.json');

const LOOKS = new Set(choices.filter((choice) => choice !== 'auto'));

/**
 * `ROLE=look` pairs, comma separated, from LETICHAT_ROLE_THEMES. A pair naming a look this
 * build does not have is dropped, so a typo leaves the role on the family default.
 */
function parseRoleThemes(value) {
  const map = {};
  for (const pair of String(value ?? '').split(',')) {
    const [role, look] = pair.split('=').map((part) => part?.trim());
    if (role && LOOKS.has(look)) {
      map[role] = look;
    }
  }
  return map;
}

/**
 * The look a user gets until they pick one: the role's own entry in LETICHAT_ROLE_THEMES, else
 * the kid look for anyone the family rules call a kid, else none (the stock look).
 */
async function roleDefault(user, { familyRole, roleThemes }) {
  const own = user?.role ? roleThemes[user.role] : undefined;
  if (own) {
    return own;
  }
  try {
    return (await familyRole(user)) === 'kid' ? kidDefault : null;
  } catch (error) {
    logger.warn('[letichat/themes] family role lookup failed', error);
    return null;
  }
}

/** @param {{ requireJwtAuth: Function, familyRole: Function, updateUser: Function, env?: object }} deps */
function createThemesRouter(deps) {
  const env = deps.env ?? process.env;
  const router = express.Router();

  const answer = async (user) => ({
    choice: LOOKS.has(user?.personalization?.theme) ? user.personalization.theme : 'auto',
    roleDefault: await roleDefault(user, {
      familyRole: deps.familyRole,
      roleThemes: parseRoleThemes(env.LETICHAT_ROLE_THEMES),
    }),
    choices,
  });

  router.get('/', deps.requireJwtAuth, async (req, res) => {
    res.json(await answer(req.user));
  });

  router.put('/', deps.requireJwtAuth, async (req, res) => {
    const choice = req.body?.choice;
    if (typeof choice !== 'string' || !choices.includes(choice)) {
      return res.status(400).json({ message: `choice must be one of: ${choices.join(', ')}` });
    }
    try {
      const updated = await deps.updateUser(
        req.user.id,
        { 'personalization.theme': choice === 'auto' ? null : choice },
        {},
        { preserveExpiresAt: true },
      );
      if (!updated) {
        return res.status(404).json({ message: 'User not found' });
      }
      return res.json(await answer({ ...updated, id: req.user.id }));
    } catch (error) {
      logger.error('[letichat/themes] saving the look failed', error);
      return res.status(500).json({ message: 'Failed to save the look' });
    }
  });

  return router;
}

module.exports = { createThemesRouter, parseRoleThemes, roleDefault };
