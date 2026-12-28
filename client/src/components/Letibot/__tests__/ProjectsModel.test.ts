import type { LetibotProject } from '~/data-provider/Letibot/projects';
import type { LetibotSeat } from '~/data-provider/Letibot/rooms';
import { modelProjects, projectHandle } from '~/data-provider/Letibot/projects';
import {
  autoBox,
  canSaveAsProject,
  claudeSeats,
  projectNameFor,
  startRequest,
  projectBoxes,
  seatPresence,
  sortProjects,
  startFolder,
  togglePin,
  PACKAGE_NAME,
  packageMode,
  packageRepos,
} from '../Projects/model';

const project = (over: Partial<LetibotProject>): LetibotProject => ({
  name: 'p',
  folders: {},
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
  registered: true,
  boxes: [],
  prefer: [],
  ...over,
});

const seat = (over: Partial<LetibotSeat>): LetibotSeat => ({
  name: 'cc',
  id: 'box1/cc-1',
  seat_id: 'box1/cc-1',
  kind: 'external',
  connected: true,
  project: '',
  label: '',
  doing: '',
  box: 'box1',
  ...over,
});

test('projects: pinned in pin order, then newest activity, then name', () => {
  const list = [
    project({ name: 'b', last_activity_ms: 5 }),
    project({ name: 'a', last_activity_ms: 5 }),
    project({ name: 'c', last_activity_ms: 9 }),
    project({ name: 'd' }),
  ];
  expect(sortProjects(list, []).map((p) => p.name)).toEqual(['c', 'a', 'b', 'd']);
  expect(sortProjects(list, ['d', 'b']).map((p) => p.name)).toEqual(['d', 'b', 'c', 'a']);
  expect(togglePin(['a'], 'b')).toEqual(['a', 'b']);
  expect(togglePin(['a', 'b'], 'a')).toEqual(['b']);
});

test('the preferred box is the default box when the project has a folder there', () => {
  const both = project({ folders: { box1: '/a', box2: '/b' }, default_box: 'box2' });
  expect(projectBoxes(both)).toEqual(['box2', 'box1']);
  expect(autoBox(both)).toBe('box2');
  const stale = project({ folders: { box3: '/c', box1: '/a' }, default_box: 'box9' });
  expect(autoBox(stale)).toBe('box1');
  expect(autoBox(project({}))).toBe('');
});

test("head-api's prefer order wins, a preferred box without a folder is skipped", () => {
  const ranked = project({
    folders: { box1: '~/a', box2: '~/a', box3: '~/a' },
    prefer: ['box9', 'box3', 'box1'],
    default_box: 'box3',
  });
  expect(projectBoxes(ranked)).toEqual(['box3', 'box1', 'box2']);
});

test('a start names the resolved path when head-api sent one', () => {
  const p = project({
    folders: { box1: '~/a', box2: '~/b' },
    boxes: [{ box: 'box1', folder: '~/a', path: '/home/alex/a', key: 'k', rank: 0 }],
  });
  expect(startFolder(p, 'box1')).toBe('/home/alex/a');
  expect(startFolder(p, 'box2')).toBe('~/b');
  expect(startFolder(p, 'box9')).toBe('');
});

test('seats: presence is name@box · doing, sessions and the operator are not CC seats', () => {
  expect(seatPresence(seat({ name: 'cc@box1', doing: 'reading' }))).toBe('cc@box1 · reading');
  expect(seatPresence(seat({ name: 'cc', doing: '' }))).toBe('cc@box1');
  const list = claudeSeats([
    seat({ name: 'z@box1', connected: false }),
    seat({ name: 's@box1', kind: 'session', id: 'box1/s-1', seat_id: 'box1/s-1' }),
    seat({ name: 'operator', kind: 'operator', id: 'operator', seat_id: '' }),
    seat({ name: 'g@box1', kind: 'session', id: 'box1/s-gatekeeper-1', seat_id: '' }),
    seat({ name: 'w@box1', kind: 'session', id: 'box1/cc-9', seat_id: '' }),
    seat({ name: 'y@box1' }),
  ]);
  expect(list.map((s) => s.name)).toEqual(['w@box1', 'y@box1', 'z@box1']);
});

test('pickers name a session project/title@box when it has a project', () => {
  expect(projectHandle('sweep@box1', 'stroppy')).toBe('stroppy/sweep@box1');
  expect(projectHandle('sweep@box1', '')).toBe('sweep@box1');
  expect(projectHandle('sweep@box1', undefined)).toBe('sweep@box1');
  expect(modelProjects([{ model_id: 'a@b', project: 'p' }, { model_id: 'c@d' }] as never)).toEqual({
    'a@b': 'p',
  });
});

describe('slice 2 starts', () => {
  const stroppy = project({
    name: 'stroppy',
    folders: { box1: '~/s', box2: '/srv/s' },
    boxes: [{ box: 'box1', folder: '~/s', path: '/home/u/s', key: 'k', rank: 0 }],
  });

  it('starts a registered project by name, an auto-project by folder, another folder by path', () => {
    expect(startRequest(stroppy, 'box2', null)).toEqual({ project: 'stroppy', host: 'box2' });
    expect(startRequest({ ...stroppy, registered: false }, 'box1', null)).toEqual({
      folder: '/home/u/s',
      host: 'box1',
    });
    expect(startRequest(stroppy, 'box1', { path: '/tmp/x' })).toEqual({
      folder: '/tmp/x',
      host: 'box1',
    });
  });

  it('names a folder by its last segment, other characters as -', () => {
    expect(projectNameFor('/home/u/scratch/new.tool/')).toBe('new-tool');
    expect(projectNameFor('~/Projects/stroppy-rust')).toBe('stroppy-rust');
    expect(projectNameFor('~/a b  c')).toBe('a-b-c');
    expect(projectNameFor('/')).toBe('');
    expect(projectNameFor('x'.repeat(80))).toHaveLength(64);
  });

  it('offers a save only for a found folder no registered project holds', () => {
    expect(canSaveAsProject({ ok: true, project: '', registered: false })).toBe(true);
    expect(canSaveAsProject({ ok: true, project: 'auto-label', registered: false })).toBe(true);
    expect(canSaveAsProject({ ok: true, project: 'stroppy', registered: true })).toBe(false);
    expect(canSaveAsProject({ ok: false, project: '', registered: false })).toBe(false);
  });
});

describe('package starts', () => {
  const two = project({
    folders: { box1: '~/Projects/app', box2: '/srv/app' },
    default_box: 'box2',
    prefer: ['box2', 'box1'],
    boxes: [
      { box: 'box2', folder: '/srv/app', path: '/srv/app', key: 'k2', rank: 0 },
      {
        box: 'box1',
        folder: '~/Projects/app',
        path: '/home/alex/Projects/app',
        key: 'k1',
        rank: 1,
      },
    ],
    mode: 'automode',
  });

  it('offers each box of the project with its resolved folder, best box first', () => {
    expect(packageRepos(two)).toEqual([
      { box: 'box2', path: '/srv/app' },
      { box: 'box1', path: '/home/alex/Projects/app' },
    ]);
    expect(packageRepos(project({ folders: {} }))).toEqual([]);
  });

  it("takes the project's mode, but never allow-all unasked", () => {
    expect(packageMode(two)).toBe('automode');
    expect(packageMode({ ...two, mode: 'allow-all' })).toBe('');
  });

  it('names a package as its branch can spell it', () => {
    for (const ok of ['fix-login', 'v2.1', 'a_b', 'X']) {
      expect(PACKAGE_NAME.test(ok)).toBe(true);
    }
    for (const bad of ['', '-x', '.x', 'fix login', 'a/b', 'x'.repeat(65)]) {
      expect(PACKAGE_NAME.test(bad)).toBe(false);
    }
  });
});
