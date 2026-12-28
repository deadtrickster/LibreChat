/**
 * Projects and the start of a session: the exact URL, headers and body the fork sends to head-api,
 * the shapes it keeps, and which refusal keeps head-api's own code. The head-api token goes only
 * into the request's `authorization` header.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps } from '../head';
import {
  checkLetibotFolder,
  fetchLetibotProject,
  fetchLetibotProjects,
  parseProject,
  projectNameRefusal,
  saveLetibotProject,
} from '../projects';
import { fetchLetibotSessions, startLetibotPackage, startLetibotSession } from '../sessions';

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

describe('POST /v1/sessions with a project', () => {
  it('sends the project and the host when given, and no folder', async () => {
    head(201, SESSION);
    const result = await startLetibotSession(
      deps(),
      request({ project: ' stroppy ', host: 'box1', mode: 'automode' }),
    );
    expect(result).toEqual({ ok: true, session: SESSION });
    expect(JSON.parse(calledInit().body as string)).toEqual({
      project: 'stroppy',
      host: 'box1',
      mode: 'automode',
    });
  });

  it('leaves the host to head-api when none is given', async () => {
    head(201, SESSION);
    await startLetibotSession(deps(), request({ project: 'stroppy' }));
    expect(JSON.parse(calledInit().body as string)).toEqual({ project: 'stroppy' });
  });

  it('refuses a folder and a project together, and a name the registry cannot hold', async () => {
    expect(
      await startLetibotSession(deps(), request({ project: 'p', folder: '/w', host: 'b' })),
    ).toMatchObject({ status: 400, error: { code: 'invalid_request' } });
    expect(await startLetibotSession(deps(), request({ project: 'a.b' }))).toMatchObject({
      status: 400,
      error: { code: 'unknown_project' },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown_project', 'no registered project `nope`'],
    ['no_folder_on_host', 'stroppy has no folder on box9'],
    ['unknown_folder', '`/srv/gone` is not a folder on `box1`'],
  ])('passes %s through with its sentence', async (code, message) => {
    head(400, { error: { code, message } });
    expect(await startLetibotSession(deps(), request({ project: 'stroppy', host: 'b' }))).toEqual({
      ok: false,
      status: 400,
      error: { code, message },
    });
  });
});

describe('POST /v1/sessions with a package', () => {
  const STARTED = {
    ...SESSION,
    package: 'fix-login',
    worktree: '/gc/box1/s-1/wt/fix-login',
    branch: 'pk/s1abcdef/fix-login',
    base_sha: 'abc123',
    base_from: 'origin/main',
  };
  const ask = { package: ' fix-login ', folder: ' /w/app ', brief: 'clear the cookie' };

  it('sends the package, folder and brief, never a host, and answers the row and the branch', async () => {
    head(201, STARTED);
    const result = await startLetibotPackage(
      deps(),
      request({ ...ask, model: 'darwin', mode: 'automode' }),
    );
    expect(result).toEqual({
      ok: true,
      session: SESSION,
      package: {
        package: 'fix-login',
        worktree: '/gc/box1/s-1/wt/fix-login',
        branch: 'pk/s1abcdef/fix-login',
        base_sha: 'abc123',
        base_from: 'origin/main',
      },
    });
    expect(calledUrl()).toBe(`${HEAD}/sessions`);
    expect(JSON.parse(calledInit().body as string)).toEqual({
      package: 'fix-login',
      folder: '/w/app',
      brief: 'clear the cookie',
      model: 'darwin',
      mode: 'automode',
    });
  });

  it('refuses a bad name, a missing folder or brief before asking', async () => {
    for (const [over, code] of [
      [{ package: 'fix login' }, 'invalid_package'],
      [{ package: '' }, 'invalid_package'],
      [{ folder: '' }, 'unknown_folder'],
      [{ brief: ' ' }, 'invalid_request'],
      [{ model: 3 }, 'invalid_request'],
    ] as const) {
      expect(await startLetibotPackage(deps(), request({ ...ask, ...over }))).toMatchObject({
        status: 400,
        error: { code },
      });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reads an older head as package_unsupported: its unknown_host, a 404, a row with no branch', async () => {
    const unsupported = {
      ok: false,
      status: 400,
      error: { code: 'package_unsupported', message: 'this letibot does not start packages yet' },
    };
    head(400, { error: { code: 'unknown_host', message: '`host` is required' } });
    expect(await startLetibotPackage(deps(), request(ask))).toEqual(unsupported);
    head(404, { error: 'not found' });
    expect(await startLetibotPackage(deps(), request(ask))).toEqual(unsupported);
    head(201, SESSION);
    expect(await startLetibotPackage(deps(), request(ask))).toMatchObject({
      status: 502,
      error: { code: 'package_unsupported' },
    });
  });

  it.each([
    ['not_a_repository', '`/w/app` is not in a git repository on this box'],
    ['mode_not_asked', 'the project row says `allow-all`'],
  ])("passes a newer head's %s through with its sentence", async (code, message) => {
    head(400, { error: { code, message } });
    expect(await startLetibotPackage(deps(), request(ask))).toEqual({
      ok: false,
      status: 400,
      error: { code, message },
    });
  });
});

const CHECK = {
  host: 'box1',
  box: 'box1',
  folder: '~/scratch/tool',
  path: '/home/alex/scratch/tool',
  ok: true,
  dir: true,
  git: false,
  project: null,
  registered: false,
  why: null,
};

describe('POST /v1/folders/check', () => {
  it('asks with the host and folder and keeps the answer, nulls as empty', async () => {
    head(200, CHECK);
    const result = await checkLetibotFolder(
      deps(),
      request({ host: ' box1 ', folder: ' ~/scratch/tool ' }),
    );
    expect(calledUrl()).toBe(`${HEAD}/folders/check`);
    expect(calledInit().method).toBe('POST');
    expect((calledInit().headers as Record<string, string>).authorization).toBe(
      `Bearer ${USER_TOKEN}`,
    );
    expect(JSON.parse(calledInit().body as string)).toEqual({
      host: 'box1',
      folder: '~/scratch/tool',
    });
    expect(result).toEqual({
      ok: true,
      check: { ...CHECK, project: '', why: '' },
    });
  });

  it('takes the host as the box when an older head sends no box', async () => {
    const { box: _box, ...old } = CHECK;
    head(200, { ...old, ok: false, why: 'no such directory' });
    const result = await checkLetibotFolder(deps(), request({ host: 'box1', folder: '/x' }));
    expect(result.ok && result.check).toMatchObject({
      box: 'box1',
      ok: false,
      why: 'no such directory',
    });
  });

  it('refuses a missing host or folder before asking', async () => {
    expect(await checkLetibotFolder(deps(), request({ host: '', folder: '/x' }))).toMatchObject({
      status: 400,
      code: 'invalid_request',
    });
    expect(await checkLetibotFolder(deps(), request({ host: 'b', folder: ' ' }))).toMatchObject({
      status: 400,
      code: 'invalid_request',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'invalid_request'],
    [400, 'unknown_host'],
    [502, 'host_unreachable'],
    [403, 'not_owner'],
  ])('passes %i %s through', async (status, code) => {
    head(status, { error: { code, message: 'why' } });
    expect(await checkLetibotFolder(deps(), request({ host: 'b', folder: '/x' }))).toEqual({
      ok: false,
      status,
      code,
      message: 'why',
    });
  });

  it('answers 502 when the head answers no result', async () => {
    head(200, { nothing: true });
    expect(await checkLetibotFolder(deps(), request({ host: 'b', folder: '/x' }))).toMatchObject({
      status: 502,
      code: 'head_failed',
    });
  });
});

describe('PUT /v1/projects/{name}', () => {
  const DETAIL = { ...ROW, name: 'tool', sessions: [], seats: [], rooms: [], board: [] };

  it('writes the folders and the given defaults, and answers the project as GET reads it', async () => {
    head(201, DETAIL);
    const result = await saveLetibotProject(
      deps(),
      request({
        name: 'tool',
        folders: { box1: '/home/alex/scratch/tool' },
        prefer: ['box1'],
        model: 'darwin',
        mode: '',
      }),
    );
    expect(calledUrl()).toBe(`${HEAD}/projects/tool`);
    expect(calledInit().method).toBe('PUT');
    expect(JSON.parse(calledInit().body as string)).toEqual({
      folders: { box1: '/home/alex/scratch/tool' },
      prefer: ['box1'],
      model: 'darwin',
    });
    expect(result.ok && result.project).toMatchObject({
      name: 'tool',
      registered: true,
      sessions_list: [],
      sessions: 0,
    });
  });

  it('refuses a name the registry cannot hold and empty folders before asking', async () => {
    for (const name of ['a.b', 'a/b', '', 'x'.repeat(65)]) {
      expect(
        await saveLetibotProject(deps(), request({ name, folders: { b: '/x' } })),
      ).toMatchObject({ status: 400, code: 'invalid_project' });
    }
    expect(await saveLetibotProject(deps(), request({ name: 'ok', folders: {} }))).toMatchObject({
      status: 400,
      code: 'invalid_project',
    });
    expect(
      await saveLetibotProject(deps(), request({ name: 'ok', folders: { b: '/x' }, prefer: 'b' })),
    ).toMatchObject({ status: 400, code: 'invalid_project' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'invalid_project'],
    [409, 'project_exists'],
    [400, 'unknown_folder'],
    [502, 'host_unreachable'],
    [500, 'registry_unwritable'],
  ])('passes %i %s through', async (status, code) => {
    head(status, { error: { code, message: 'the sentence' } });
    expect(
      await saveLetibotProject(deps(), request({ name: 'tool', folders: { b: '/x' } })),
    ).toEqual({ ok: false, status, code, message: 'the sentence' });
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
