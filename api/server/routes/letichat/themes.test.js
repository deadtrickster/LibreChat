/**
 * The look a user keeps: stored on their own user document, read back on every device, and
 * defaulted by role until they pick one.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

createModels(mongoose);

const { updateUser } = require('~/models');
const { familyRole } = require('~/server/services/Assistant/family');
const { createThemesRouter, parseRoleThemes } = require('./themes');
const ids = require('./themeIds.json');

let mongo;
const users = {};

const auth = async (req, res, next) => {
  const id = req.headers['x-test-user'];
  if (!id) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  const user = await mongoose.models.User.findById(id).lean();
  req.user = { ...user, id: String(user._id) };
  next();
};

const app = (env = {}) => {
  const server = express();
  server.use(express.json());
  server.use(
    '/api/letichat/themes',
    createThemesRouter({ requireJwtAuth: auth, familyRole, updateUser, env }),
  );
  return server;
};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const User = mongoose.models.User;
  for (const [name, role] of [
    ['adult', 'ADULT'],
    ['admin', 'ADMIN'],
    ['kid', 'USER'],
    ['pip', 'KID'],
  ]) {
    const user = await User.create({
      name,
      username: name,
      email: `${name}@themes.test`,
      provider: 'local',
      role,
    });
    users[name] = String(user._id);
  }
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe('letichat themes route', () => {
  it('refuses a caller without a session', async () => {
    const res = await request(app()).get('/api/letichat/themes');
    expect(res.status).toBe(401);
  });

  it('gives adults the stock look and kids the kid look until they pick', async () => {
    const adult = await request(app()).get('/api/letichat/themes').set('x-test-user', users.adult);
    expect(adult.body).toEqual({ choice: 'auto', roleDefault: null, choices: ids.choices });
    const admin = await request(app()).get('/api/letichat/themes').set('x-test-user', users.admin);
    expect(admin.body.roleDefault).toBeNull();
    const kid = await request(app()).get('/api/letichat/themes').set('x-test-user', users.kid);
    expect(kid.body.roleDefault).toBe(ids.kidDefault);
  });

  it('lets LETICHAT_ROLE_THEMES pick a look per role', async () => {
    const env = { LETICHAT_ROLE_THEMES: 'KID=dinos, USER=default, ADULT=nonsense' };
    const pip = await request(app(env)).get('/api/letichat/themes').set('x-test-user', users.pip);
    expect(pip.body.roleDefault).toBe('dinos');
    const kid = await request(app(env)).get('/api/letichat/themes').set('x-test-user', users.kid);
    expect(kid.body.roleDefault).toBe('default');
    const adult = await request(app(env))
      .get('/api/letichat/themes')
      .set('x-test-user', users.adult);
    expect(adult.body.roleDefault).toBeNull();
  });

  it('stores a pick on the user and reads it back', async () => {
    const put = await request(app())
      .put('/api/letichat/themes')
      .set('x-test-user', users.adult)
      .send({ choice: 'race-cars' })
      .expect(200);
    expect(put.body.choice).toBe('race-cars');
    const stored = await mongoose.models.User.findById(users.adult).lean();
    expect(stored.personalization.theme).toBe('race-cars');
    const get = await request(app()).get('/api/letichat/themes').set('x-test-user', users.adult);
    expect(get.body.choice).toBe('race-cars');
  });

  it('lets a kid opt out of the kid look and back to automatic', async () => {
    await request(app())
      .put('/api/letichat/themes')
      .set('x-test-user', users.kid)
      .send({ choice: 'default' })
      .expect(200);
    let get = await request(app()).get('/api/letichat/themes').set('x-test-user', users.kid);
    expect(get.body).toMatchObject({ choice: 'default', roleDefault: ids.kidDefault });
    await request(app())
      .put('/api/letichat/themes')
      .set('x-test-user', users.kid)
      .send({ choice: 'auto' })
      .expect(200);
    get = await request(app()).get('/api/letichat/themes').set('x-test-user', users.kid);
    expect(get.body.choice).toBe('auto');
  });

  it('refuses a look it does not have, and leaves the stored one', async () => {
    for (const choice of ['hot-wheels', '', 42, null]) {
      await request(app())
        .put('/api/letichat/themes')
        .set('x-test-user', users.adult)
        .send({ choice })
        .expect(400);
    }
    const stored = await mongoose.models.User.findById(users.adult).lean();
    expect(stored.personalization.theme).toBe('race-cars');
  });

  it('the schema takes every look the route offers, and null for automatic', async () => {
    for (const look of [...ids.choices.filter((choice) => choice !== 'auto'), null]) {
      const saved = await updateUser(
        users.admin,
        { 'personalization.theme': look },
        {},
        { preserveExpiresAt: true },
      );
      expect(saved.personalization.theme).toBe(look);
    }
  });

  it('the schema refuses a look outside the list even past the route', async () => {
    await expect(
      updateUser(
        users.adult,
        { 'personalization.theme': 'unknown' },
        {},
        { preserveExpiresAt: true },
      ),
    ).rejects.toThrow();
  });
});

describe('parseRoleThemes', () => {
  it('keeps known looks and drops the rest', () => {
    expect(parseRoleThemes('A=bananas,B=x,=dinos,C')).toEqual({ A: 'bananas' });
    expect(parseRoleThemes(undefined)).toEqual({});
  });
});
