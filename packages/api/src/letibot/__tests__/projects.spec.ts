/**
 * Projects and the start of a session: the exact URL, headers and body the fork sends to head-api,
 * the shapes it keeps, and which refusal keeps head-api's own code. The head-api token goes only
 * into the request's `authorization` header.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps } from '../head';
import {
  fetchLetibotProject,
  fetchLetibotProjects,
  parseProject,
  projectNameRefusal,
} from '../projects';
import { fetchLetibotSessions, startLetibotSession } from '../sessions';

const USER = 'user-0001';
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';

const appConfig = {
  endpoints: {
    custom: [
      { name: ENDPOINT, apiKey: SERVER_KEY, baseURL: HEAD, models: { default: ['letibot'] } },
    ],
  },
} as unknown as AppConfig;

const fetchImpl = jest.fn();
const getUserKeyValues = jest.fn();
const deps = (): LetibotHeadDeps => ({
  getUserKeyValues,
  fetchImpl: fetchImpl as unknown as typeof fetch,
});
const request = <T extends Record<string, unknown>>(over: T = {} as T) => ({
  appConfig,
  userId: USER,
  endpoint: ENDPOINT,
  ...over,
});

function head(status: number, body: unknown) {
  fetchImpl.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}
const calledUrl = (call = 0) => fetchImpl.mock.calls[call][0] as string;
const calledInit = (call = 0) => fetchImpl.mock.calls[call][1] as RequestInit;

const ROW = {
  name: 'stroppy',
  folders: { box1: '~/Projects/stroppy-rust', box2: '~/Projects/stroppy-rust' },
  keys: ['3f2a9c1b7e44', '9b1c0d2e3f40'],
  default_box: 'box2',
  model: 'darwin',
  mode: 'automode',
  engine: 'letibot',
  sessions: 2,
  live: 1,
  seats: 1,
  open_cards: 1,
  open_rows: 3,
  last_activity_ms: 1766412345000,
  registered: true,
  boxes: [
    {
      box: 'box2',
      folder: '~/Projects/stroppy-rust',
      path: '/home/alex/Projects/stroppy-rust',
      key: '9b1c0d2e3f40',
      rank: 0,
    },
    {
      box: 'box1',
      folder: '~/Projects/stroppy-rust',
      path: '/home/alex/Projects/stroppy-rust',
      key: '3f2a9c1b7e44',
      rank: 1,
    },
  ],
  prefer: ['box2', 'box1'],
};

const SESSION = {
  id: 's-1',
  title: 'sweep',
  model_id: 'sweep@box1',
  llm: 'darwin',
  workspace: '/w/stroppy-rust',
  host: 'box1',
  state: 'idle',
  live: true,
  remote_control: true,
  last_activity_ms: 5,
  open_cards: 0,
  held: null,
  project: 'stroppy',
};

const WHO = {
  name: 'cc@box1',
  id: 'box1/cc-1',
  seat_id: 'box1/cc-1',
  kind: 'external',
  connected: true,
  project: '3f2a9c1b7e44',
  label: 'stroppy-rust',
  doing: 'reading the sweep',
  box: 'box1',
  project_name: 'stroppy',
};

const TODO = { content: 'compare', status: 'pending', by: 'model', when: null, needs: [] };

beforeEach(() => {
  fetchImpl.mockReset();
  getUserKeyValues.mockReset();
  getUserKeyValues.mockResolvedValue({ apiKey: USER_TOKEN });
});

describe('GET /v1/projects', () => {
  it('lists the projects with the user key and keeps every key of the row', async () => {
    head(200, { projects: [ROW, { name: '' }, { folders: {} }] });
    const result = await fetchLetibotProjects(deps(), request());
    expect(result).toEqual({ ok: true, projects: [ROW] });
    expect(calledUrl()).toBe(`${HEAD}/projects`);
    expect((calledInit().headers as Record<string, string>).authorization).toBe(
      `Bearer ${USER_TOKEN}`,
    );
    expect(JSON.stringify(result)).not.toContain(USER_TOKEN);
  });

  it('fills an auto-project row from what it leaves out', () => {
    expect(parseProject({ name: 'scratch', folders: { box2: '~/scratch', bad: 3 } })).toEqual({
      name: 'scratch',
      folders: { box2: '~/scratch' },
      keys: [],
      default_box: '',
      model: '',
      mode: '',
      engine: 'letibot',
      sessions: 0,
      live: 0,
      seats: 0,
      open_cards: 0,
      open_rows: 0,
      last_activity_ms: 0,
      registered: false,
      boxes: [],
      prefer: [],
    });
    expect(parseProject({ name: 'lake', lake: true })?.lake).toBe(true);
  });

  it("passes the owner refusal and an older head's 404 through by code", async () => {
    head(403, { error: { code: 'not_owner', message: 'only an owner line' } });
    expect(await fetchLetibotProjects(deps(), request())).toEqual({
      ok: false,
      status: 403,
      code: 'not_owner',
      message: 'only an owner line',
    });
    head(404, { error: { message: 'no route /v1/projects' } });
    const old = await fetchLetibotProjects(deps(), request());
    expect(old).toMatchObject({ ok: false, status: 404, code: 'no_project' });
  });

  it('answers 502 when the head is unreachable', async () => {
    fetchImpl.mockRejectedValue(new Error('ECONNREFUSED'));
    expect(await fetchLetibotProjects(deps(), request())).toMatchObject({
      ok: false,
      status: 502,
      code: 'head_unreachable',
    });
  });
});

describe('GET /v1/projects/{name}', () => {
  it('reads one project with its sessions, seats, rooms and board rows', async () => {
    head(200, {
      ...ROW,
      sessions: [SESSION],
      seats: [WHO],
      rooms: [{ room: 'project/3f2a9c1b7e44', box: 'box1' }],
      board: [
        { seat: 'box1/cc-1', name: 'cc@box1', rows: [TODO] },
        { seat: 'x', rows: [] },
      ],
    });
    const result = await fetchLetibotProject(deps(), request({ name: 'stroppy' }));
    expect(calledUrl()).toBe(`${HEAD}/projects/stroppy`);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.project.sessions).toBe(1);
    expect(result.project.live).toBe(1);
    expect(result.project.sessions_list).toEqual([SESSION]);
    expect(result.project.seats_list).toEqual([WHO]);
    expect(result.project.rooms).toEqual([
      { room: 'project/3f2a9c1b7e44', members: 0, last_seq: 0, unread: 0, box: 'box1' },
    ]);
    expect(result.project.boards).toEqual([
      { seat: 'box1/cc-1', name: 'cc@box1', box: '', rows: [TODO] },
    ]);
    expect(result.project.rooms_error).toBeUndefined();
  });

  it('says why seats are missing when the coordinator is down', async () => {
    head(200, {
      ...ROW,
      sessions: [],
      seats: [],
      rooms: [],
      board: [],
      rooms_error: 'no coordinator',
    });
    const result = await fetchLetibotProject(deps(), request({ name: 'stroppy' }));
    expect(result.ok && result.project.rooms_error).toBe('no coordinator');
  });

  it('fills the folders from the boxes when the row has none', () => {
    const { folders: _folders, ...rest } = ROW;
    expect(parseProject(rest)?.folders).toEqual({
      box2: '~/Projects/stroppy-rust',
      box1: '~/Projects/stroppy-rust',
    });
  });

  it('takes a wrapped row and a board map', async () => {
    head(200, { project: { ...ROW, boards: { 'box1/cc-1': [TODO] } } });
    const result = await fetchLetibotProject(deps(), request({ name: 'stroppy' }));
    expect(result.ok && result.project.boards).toEqual([
      { seat: 'box1/cc-1', name: '', box: '', rows: [TODO] },
    ]);
    expect(result.ok && result.project.sessions).toBe(2);
  });

  it('percent-encodes the name and refuses one with a slash before asking', async () => {
    head(200, ROW);
    await fetchLetibotProject(deps(), request({ name: 'my project' }));
    expect(calledUrl()).toBe(`${HEAD}/projects/my%20project`);
    fetchImpl.mockReset();
    expect(await fetchLetibotProject(deps(), request({ name: '../x' }))).toMatchObject({
      status: 400,
      code: 'project_invalid',
    });
    expect(projectNameRefusal('')).toMatchObject({ code: 'project_required' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps no_project as the head said it', async () => {
    head(404, { error: { code: 'no_project', message: 'no project `x`' } });
    expect(await fetchLetibotProject(deps(), request({ name: 'x' }))).toEqual({
      ok: false,
      status: 404,
      code: 'no_project',
      message: 'no project `x`',
    });
  });
});

describe('POST /v1/sessions', () => {
  it('sends the folder, host and the given defaults, and answers the live row', async () => {
    head(201, SESSION);
    const result = await startLetibotSession(
      deps(),
      request({
        folder: ' ~/Projects/stroppy-rust ',
        host: 'box1',
        model: 'darwin',
        mode: 'automode',
        prompt: 'rerun the sweep',
      }),
    );
    expect(result).toEqual({ ok: true, session: SESSION });
    expect(calledUrl()).toBe(`${HEAD}/sessions`);
    expect(calledInit().method).toBe('POST');
    expect(JSON.parse(calledInit().body as string)).toEqual({
      folder: '~/Projects/stroppy-rust',
      host: 'box1',
      model: 'darwin',
      mode: 'automode',
      prompt: 'rerun the sweep',
    });
  });

  it('leaves out blank optional fields', async () => {
    head(201, SESSION);
    await startLetibotSession(
      deps(),
      request({ folder: '/w', host: 'box1', model: '', mode: ' ' }),
    );
    expect(JSON.parse(calledInit().body as string)).toEqual({ folder: '/w', host: 'box1' });
  });

  it('refuses a missing folder or host and a non-string field before asking', async () => {
    expect(await startLetibotSession(deps(), request({ folder: '', host: 'box1' }))).toMatchObject({
      status: 400,
      error: { code: 'unknown_folder' },
    });
    expect(await startLetibotSession(deps(), request({ folder: '/w', host: '' }))).toMatchObject({
      status: 400,
      error: { code: 'unknown_host' },
    });
    expect(
      await startLetibotSession(deps(), request({ folder: '/w', host: 'b', model: 3 })),
    ).toMatchObject({ status: 400, error: { code: 'invalid_request' } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("passes head-api's refusals through by code", async () => {
    head(400, { error: { code: 'unknown_folder', message: 'not a folder GET /v1/folders lists' } });
    expect(await startLetibotSession(deps(), request({ folder: '/x', host: 'b' }))).toEqual({
      ok: false,
      status: 400,
      error: { code: 'unknown_folder', message: 'not a folder GET /v1/folders lists' },
    });
    head(502, { error: { message: 'no daemon' } });
    expect(await startLetibotSession(deps(), request({ folder: '/x', host: 'b' }))).toMatchObject({
      status: 502,
      error: { code: 'start_failed', message: 'no daemon' },
    });
  });
});

describe('session rows', () => {
  it('carry the project when the head sends one, and nothing when it does not', async () => {
    const { project: _project, ...old } = SESSION;
    head(200, { sessions: [SESSION, { ...old, id: 's-2' }] });
    const result = await fetchLetibotSessions(deps(), request());
    expect(result.ok && result.sessions[0].project).toBe('stroppy');
    expect(result.ok && 'project' in result.sessions[1]).toBe(false);
  });
});
