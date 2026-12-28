/**
 * The projects routes and the start of a session: what the fork asks head-api for, with the user's
 * own stored key, and what it relays back - head-api's own code for every refusal.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);

const USER = new mongoose.Types.ObjectId().toString();
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';

let mockUser;
let mockAppConfig;

jest.mock('~/server/middleware/requireJwtAuth', () => (req, _res, next) => {
  req.user = mockUser;
  next();
});

jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = mockAppConfig;
  next();
});

const letibot = require('./letibot');
const { updateUserKey } = require('~/models');

const app = express();
app.use(express.json());
app.use('/api/letibot', letibot);

const fetchMock = jest.fn();
const realFetch = global.fetch;

function headAnswers(status, body) {
  fetchMock.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

const calledUrl = (call = 0) => fetchMock.mock.calls[call][0];
const calledInit = (call = 0) => fetchMock.mock.calls[call][1];

const ROW = {
  name: 'stroppy',
  folders: { box1: '~/Projects/stroppy-rust' },
  keys: ['3f2a9c1b7e44'],
  default_box: 'box1',
  model: 'darwin',
  mode: 'automode',
  engine: 'letibot',
  sessions: 0,
  live: 0,
  seats: 0,
  open_cards: 0,
  open_rows: 0,
  last_activity_ms: 0,
  registered: true,
  boxes: [
    { box: 'box1', folder: '~/Projects/stroppy-rust', path: '/w/stroppy-rust', key: 'k', rank: 0 },
  ],
  prefer: ['box1'],
};
const SESSION = {
  id: 's-1',
  title: 'sweep',
  model_id: 'sweep@box1',
  llm: 'darwin',
  workspace: '~/Projects/stroppy-rust',
  host: 'box1',
  state: 'idle',
  live: true,
  remote_control: true,
  last_activity_ms: 5,
  open_cards: 0,
  held: null,
  project: 'stroppy',
};

async function storeKey(value = { apiKey: USER_TOKEN }) {
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify(value),
    expiresAt: '',
  });
}

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  fetchMock.mockReset();
  global.fetch = fetchMock;
  mockUser = {
    id: USER,
    username: 'alex_q',
    name: 'Alex',
    email: 'alex@example.com',
    role: 'USER',
  };
  mockAppConfig = {
    endpoints: {
      custom: [
        {
          name: ENDPOINT,
          apiKey: SERVER_KEY,
          baseURL: HEAD,
          models: { default: ['letibot'] },
        },
      ],
    },
  };
  const { User } = mongoose.models;
  await User.create({ _id: USER, name: 'Alex', username: 'alex_q', email: 'alex@example.com' });
});

afterEach(() => {
  global.fetch = realFetch;
});

describe('GET /api/letibot/projects', () => {
  test('lists the projects with the user key', async () => {
    await storeKey();
    headAnswers(200, { projects: [ROW] });
    const res = await request(app).get(`/api/letibot/projects?endpoint=${ENDPOINT}`).expect(200);
    expect(res.body).toEqual({ projects: [ROW] });
    expect(calledUrl()).toBe(`${HEAD}/projects`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(res.body)).not.toContain(USER_TOKEN);
  });

  test('passes not_owner through by code', async () => {
    await storeKey();
    headAnswers(403, { error: { code: 'not_owner', message: 'only an owner line' } });
    const res = await request(app).get(`/api/letibot/projects?endpoint=${ENDPOINT}`).expect(403);
    expect(res.body).toEqual({ error: { code: 'not_owner', message: 'only an owner line' } });
  });
});

describe('GET /api/letibot/projects/:name', () => {
  test('reads one project with its lists', async () => {
    await storeKey();
    headAnswers(200, { ...ROW, sessions: [SESSION], seats: [], rooms: [], board: [] });
    const res = await request(app)
      .get(`/api/letibot/projects/stroppy?endpoint=${ENDPOINT}`)
      .expect(200);
    expect(calledUrl()).toBe(`${HEAD}/projects/stroppy`);
    expect(res.body.project.sessions_list).toEqual([SESSION]);
    expect(res.body.project.sessions).toBe(1);
  });

  test('keeps no_project', async () => {
    await storeKey();
    headAnswers(404, { error: { code: 'no_project', message: 'no project `x`' } });
    const res = await request(app).get(`/api/letibot/projects/x?endpoint=${ENDPOINT}`).expect(404);
    expect(res.body.error.code).toBe('no_project');
  });
});

describe('POST /api/letibot/sessions', () => {
  test('starts a session in the folder on the host and answers 201 with the row', async () => {
    await storeKey();
    headAnswers(201, SESSION);
    const res = await request(app)
      .post('/api/letibot/sessions')
      .send({
        endpoint: ENDPOINT,
        folder: '~/Projects/stroppy-rust',
        host: 'box1',
        model: 'darwin',
        mode: 'automode',
      })
      .expect(201);
    expect(res.body).toEqual({ session: SESSION });
    expect(calledUrl()).toBe(`${HEAD}/sessions`);
    expect(JSON.parse(calledInit().body)).toEqual({
      folder: '~/Projects/stroppy-rust',
      host: 'box1',
      model: 'darwin',
      mode: 'automode',
    });
  });

  test("relays head-api's unknown_folder", async () => {
    await storeKey();
    headAnswers(400, { error: { code: 'unknown_folder', message: 'not listed' } });
    const res = await request(app)
      .post('/api/letibot/sessions')
      .send({ endpoint: ENDPOINT, folder: '/x', host: 'box1' })
      .expect(400);
    expect(res.body.error).toEqual({ code: 'unknown_folder', message: 'not listed' });
  });

  test('refuses a start without a folder before asking the head', async () => {
    await storeKey();
    const res = await request(app)
      .post('/api/letibot/sessions')
      .send({ endpoint: ENDPOINT, host: 'box1' })
      .expect(400);
    expect(res.body.error.code).toBe('unknown_folder');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/letibot/packages', () => {
  test('starts a package and answers 201 with the session and its branch', async () => {
    await storeKey();
    headAnswers(201, {
      ...SESSION,
      package: 'fix-login',
      worktree: '/gc/box1/s-1/wt/fix-login',
      branch: 'pk/s1abcdef/fix-login',
      base_sha: 'abc123',
      base_from: 'origin/main',
    });
    const res = await request(app)
      .post('/api/letibot/packages')
      .send({ endpoint: ENDPOINT, package: 'fix-login', folder: '/w/app', brief: 'go' })
      .expect(201);
    expect(res.body.session).toEqual(SESSION);
    expect(res.body.package.branch).toBe('pk/s1abcdef/fix-login');
    expect(calledUrl()).toBe(`${HEAD}/sessions`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.parse(calledInit().body)).toEqual({
      package: 'fix-login',
      folder: '/w/app',
      brief: 'go',
    });
  });

  test("answers package_unsupported for an older head's unknown_host", async () => {
    await storeKey();
    headAnswers(400, { error: { code: 'unknown_host', message: '`host` is required' } });
    const res = await request(app)
      .post('/api/letibot/packages')
      .send({ endpoint: ENDPOINT, package: 'fix-login', folder: '/w/app', brief: 'go' })
      .expect(400);
    expect(res.body.error.code).toBe('package_unsupported');
  });
});

describe('slice 2: project starts, folder checks and new projects', () => {
  test('starts a session in a project by name', async () => {
    await storeKey();
    headAnswers(201, SESSION);
    await request(app)
      .post('/api/letibot/sessions')
      .send({ endpoint: ENDPOINT, project: 'stroppy', host: 'box1' })
      .expect(201);
    expect(JSON.parse(calledInit().body)).toEqual({ project: 'stroppy', host: 'box1' });
  });

  test("relays head-api's no_folder_on_host", async () => {
    await storeKey();
    headAnswers(400, { error: { code: 'no_folder_on_host', message: 'no folder on box9' } });
    const res = await request(app)
      .post('/api/letibot/sessions')
      .send({ endpoint: ENDPOINT, project: 'stroppy', host: 'box9' })
      .expect(400);
    expect(res.body.error).toEqual({ code: 'no_folder_on_host', message: 'no folder on box9' });
  });

  test('checks a folder on a box', async () => {
    await storeKey();
    const check = {
      host: 'box1',
      box: 'box1',
      folder: '~/x',
      path: '/home/alex/x',
      ok: true,
      dir: true,
      git: true,
      project: 'x',
      registered: false,
      why: null,
    };
    headAnswers(200, check);
    const res = await request(app)
      .post('/api/letibot/folders/check')
      .send({ endpoint: ENDPOINT, host: 'box1', folder: '~/x' })
      .expect(200);
    expect(calledUrl()).toBe(`${HEAD}/folders/check`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.parse(calledInit().body)).toEqual({ host: 'box1', folder: '~/x' });
    expect(res.body).toEqual({ check: { ...check, why: '' } });
  });

  test("relays a check's host_unreachable under 502", async () => {
    await storeKey();
    headAnswers(502, { error: { code: 'host_unreachable', message: 'box1 did not answer' } });
    const res = await request(app)
      .post('/api/letibot/folders/check')
      .send({ endpoint: ENDPOINT, host: 'box1', folder: '/x' })
      .expect(502);
    expect(res.body.error).toEqual({ code: 'host_unreachable', message: 'box1 did not answer' });
  });

  test('saves a folder as a project and answers 201 with the project', async () => {
    await storeKey();
    headAnswers(201, { ...ROW, name: 'tool', sessions: [], seats: [], rooms: [], board: [] });
    const res = await request(app)
      .put('/api/letibot/projects/tool')
      .send({ endpoint: ENDPOINT, folders: { box1: '/home/alex/tool' } })
      .expect(201);
    expect(calledUrl()).toBe(`${HEAD}/projects/tool`);
    expect(calledInit().method).toBe('PUT');
    expect(JSON.parse(calledInit().body)).toEqual({ folders: { box1: '/home/alex/tool' } });
    expect(res.body.project.name).toBe('tool');
  });

  test("relays head-api's project_exists under 409", async () => {
    await storeKey();
    headAnswers(409, { error: { code: 'project_exists', message: 'tool exists' } });
    const res = await request(app)
      .put('/api/letibot/projects/tool')
      .send({ endpoint: ENDPOINT, folders: { box1: '/x' } })
      .expect(409);
    expect(res.body.error).toEqual({ code: 'project_exists', message: 'tool exists' });
  });
});
