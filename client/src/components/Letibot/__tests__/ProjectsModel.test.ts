import type { LetibotProject } from '~/data-provider/Letibot/projects';
import type { LetibotSeat } from '~/data-provider/Letibot/rooms';
import { modelProjects, projectHandle } from '~/data-provider/Letibot/projects';
import {
  autoBox,
  claudeSeats,
  projectBoxes,
  seatPresence,
  sortProjects,
  togglePin,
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

test('seats: presence is name@box · doing, sessions and the operator are not CC seats', () => {
  expect(seatPresence(seat({ name: 'cc@box1', doing: 'reading' }))).toBe('cc@box1 · reading');
  expect(seatPresence(seat({ name: 'cc', doing: '' }))).toBe('cc@box1');
  const list = claudeSeats([
    seat({ name: 'z@box1', connected: false }),
    seat({ name: 's@box1', kind: 'session' }),
    seat({ name: 'operator', kind: 'operator' }),
    seat({ name: 'y@box1' }),
  ]);
  expect(list.map((s) => s.name)).toEqual(['y@box1', 'z@box1']);
});

test('pickers name a session project/title@box when it has a project', () => {
  expect(projectHandle('sweep@box1', 'stroppy')).toBe('stroppy/sweep@box1');
  expect(projectHandle('sweep@box1', '')).toBe('sweep@box1');
  expect(projectHandle('sweep@box1', undefined)).toBe('sweep@box1');
  expect(modelProjects([{ model_id: 'a@b', project: 'p' }, { model_id: 'c@d' }] as never)).toEqual({
    'a@b': 'p',
  });
});
