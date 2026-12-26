const express = require('express');
const { RoleCapability } = require('librechat-data-provider');
const { requireRoleCapability } = require('~/server/middleware/roles/roleCapability');
const { updateUserKey, deleteUserKey, getUserKeyExpiry } = require('~/models');
const { configMiddleware, requireJwtAuth } = require('~/server/middleware');

const router = express.Router();

/* Provider keys, the letibot head key among them, are not a child's to store or revoke. */
const manageKeys = requireRoleCapability(RoleCapability.providerKeys);

router.put('/', requireJwtAuth, manageKeys, configMiddleware, async (req, res) => {
  if (req.body == null || typeof req.body !== 'object') {
    return res.status(400).send({ error: 'Invalid request body.' });
  }
  const { name, value, expiresAt } = req.body;
  await updateUserKey({
    userId: req.user.id,
    name,
    value,
    expiresAt,
    writeFormat: req.config?.credentials?.writeFormat,
  });
  res.status(201).send();
});

router.delete('/:name', requireJwtAuth, manageKeys, async (req, res) => {
  const { name } = req.params;
  await deleteUserKey({ userId: req.user.id, name });
  res.status(204).send();
});

router.delete('/', requireJwtAuth, manageKeys, async (req, res) => {
  const { all } = req.query;

  if (all !== 'true') {
    return res.status(400).send({ error: 'Specify either all=true to delete.' });
  }

  await deleteUserKey({ userId: req.user.id, all: true });

  res.status(204).send();
});

router.get('/', requireJwtAuth, async (req, res) => {
  const { name } = req.query;
  const response = await getUserKeyExpiry({ userId: req.user.id, name });
  res.status(200).send(response);
});

module.exports = router;
