import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getDefaultStore } from 'jotai';
import type { LetibotProjectDetail } from '~/data-provider/Letibot/projects';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPut = jest.fn();
const mockRefreshModels = jest.fn();
const mockOpen = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
      post: (...args: unknown[]) => mockPost(...args),
      put: (...args: unknown[]) => mockPut(...args),
    },
  };
});

jest.mock('~/data-provider/Endpoints/refreshModels', () => ({
  refreshEndpointModels: (...args: unknown[]) => mockRefreshModels(...args),
}));
jest.mock('~/hooks/Letibot/useOpenLetibotSession', () => () => mockOpen);
jest.mock('~/hooks/Letibot/useLetibotEndpoint', () => () => 'letibot');

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, options?: Record<string, unknown>) => {
      const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
      const plural =
        typeof options?.count === 'number'
          ? english[`${key}_${options.count === 1 ? 'one' : 'other'}`]
          : undefined;
      const template = plural ?? english[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
        String(options?.[name] ?? ''),
      );
    },
  }),
}));

import LetibotProjectsPanel from '../Projects/Panel';
import { activePanelAtom } from '~/Providers/ActivePanelContext';
import { letibotOpenSeatAtom } from '../Boards/state';
import { letibotOpenRoomAtom } from '../Rooms/state';
import { letibotOpenProjectAtom, letibotPinnedProjectsAtom } from '../Projects/state';

const ROW = {
  name: 'stroppy',
  folders: { box1: '~/Projects/stroppy-rust', box2: '/home/alex/stroppy-rust' },
  keys: ['3f2a9c1b7e44'],
  default_box: 'box2',
  model: 'darwin',
  mode: 'automode',
  engine: 'letibot',
  sessions: 2,
  live: 1,
  seats: 1,
  open_cards: 1,
  open_rows: 2,
  last_activity_ms: Date.now() - 60_000,
  registered: true,
  boxes: [
    {
      box: 'box2',
      folder: '/home/alex/stroppy-rust',
      path: '/home/alex/stroppy-rust',
      key: 'k2',
      rank: 0,
    },
    {
      box: 'box1',
      folder: '~/Projects/stroppy-rust',
      path: '/home/alex/Projects/stroppy-rust',
      key: 'k1',
      rank: 1,
    },
  ],
  prefer: ['box2', 'box1'],
};

const DETAIL: LetibotProjectDetail = {
  ...ROW,
  sessions_list: [
    {
      id: 's-old',
      title: 'docs',
      model_id: 'docs@box2',
      llm: 'glm',
      workspace: '/home/alex/stroppy-rust',
      host: 'box2',
      state: 'stopped',
      live: false,
      remote_control: true,
      last_activity_ms: Date.now() - 3_600_000,
      open_cards: 0,
      project: 'stroppy',
    },
    {
      id: 's-live',
      title: 'sweep',
      model_id: 'sweep@box1',
      llm: 'darwin',
      workspace: '~/Projects/stroppy-rust',
      host: 'box1',
      state: 'running',
      live: true,
      remote_control: true,
      last_activity_ms: Date.now() - 60_000,
      open_cards: 1,
      project: 'stroppy',
    },
  ],
  seats_list: [
    {
      name: 'cc@box1',
      id: 'box1/cc-1',
      seat_id: 'box1/cc-1',
      kind: 'external',
      connected: true,
      project: '3f2a9c1b7e44',
      label: 'stroppy-rust',
      doing: 'reading the sweep',
      box: 'box1',
    },
    {
      name: 'sweep@box1',
      id: 'box1/s-live',
      seat_id: 'box1/s-live',
      kind: 'session',
      connected: true,
      project: '3f2a9c1b7e44',
      label: 'stroppy-rust',
      doing: 'in turn',
      box: 'box1',
    },
  ],
  rooms: [
    {
      room: 'project/3f2a9c1b7e44',
      members: 2,
      last_seq: 4,
      unread: 1,
      label: 'stroppy-rust',
      box: 'box1',
    },
  ],
  boards: [
    {
      seat: 'box1/cc-1',
      name: 'cc@box1',
      box: 'box1',
      rows: [
        { content: 'compare the sweep', status: 'pending', by: 'model', when: null, needs: [] },
      ],
    },
  ],
};

const OTHER = {
  ...ROW,
  name: 'letibot',
  folders: { box3: '~/x' },
  live: 0,
  open_cards: 0,
  open_rows: 0,
  last_activity_ms: Date.now() - 5_000,
  registered: false,
};

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockGet.mockImplementation((url: string) =>
    Promise.resolve(
      url.includes('/api/letibot/projects/stroppy')
        ? { project: DETAIL }
        : { projects: [ROW, OTHER] },
    ),
  );
  return render(
    <QueryClientProvider client={client}>
      <LetibotProjectsPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  const store = getDefaultStore();
  store.set(letibotOpenProjectAtom, null);
  store.set(letibotPinnedProjectsAtom, []);
  mockGet.mockReset();
  mockPost.mockReset();
  mockPut.mockReset();
  mockOpen.mockReset();
  mockRefreshModels.mockResolvedValue(undefined);
});

test('the list is newest activity first, a pin goes on top, and an auto-project says so', async () => {
  renderPanel();
  const rows = await screen.findAllByTestId('letibot-project-row');
  expect(rows.map((row) => row.getAttribute('data-project'))).toEqual(['letibot', 'stroppy']);
  expect(within(rows[0]).getByTestId('letibot-project-auto')).toHaveTextContent('auto');
  expect(within(rows[1]).getByTestId('letibot-project-detail')).toHaveTextContent(
    '1 live · 2 boxes',
  );
  expect(within(rows[1]).getByTestId('letibot-project-cards')).toHaveTextContent('1 card');
  expect(within(rows[1]).getByTestId('letibot-project-rows')).toHaveTextContent('2 rows');

  fireEvent.click(within(rows[1]).getByTestId('letibot-project-pin'));
  const pinned = screen.getAllByTestId('letibot-project-row');
  expect(pinned[0]).toHaveAttribute('data-project', 'stroppy');
  expect(getDefaultStore().get(letibotPinnedProjectsAtom)).toEqual(['stroppy']);
});

test('the page lists sessions live first with the box, CC seats as presence, rooms and rows', async () => {
  renderPanel();
  fireEvent.click(
    within((await screen.findAllByTestId('letibot-project-row'))[1]).getAllByRole('button')[0],
  );
  const sessions = await screen.findAllByTestId('letibot-session-row');
  expect(sessions.map((s) => s.getAttribute('data-session-id'))).toEqual(['s-live', 's-old']);
  expect(within(sessions[0]).getByTestId('letibot-session-detail')).toHaveTextContent(
    /^box1 · .*darwin/,
  );

  const seats = screen.getAllByTestId('letibot-project-seat');
  expect(seats).toHaveLength(1);
  expect(seats[0]).toHaveTextContent('cc@box1 · reading the sweep');
  fireEvent.click(within(seats[0]).getByRole('button'));
  expect(getDefaultStore().get(letibotOpenSeatAtom)).toBe('box1/cc-1');
  expect(getDefaultStore().get(activePanelAtom)).toBe('letibot-boards');

  fireEvent.click(within(screen.getByTestId('letibot-project-room')).getByRole('button'));
  expect(getDefaultStore().get(letibotOpenRoomAtom)).toEqual({
    room: 'project/3f2a9c1b7e44',
    thread: null,
    peer: null,
  });
  expect(getDefaultStore().get(activePanelAtom)).toBe('letibot-rooms');
  expect(screen.getAllByTestId('letibot-seat-todo-row')).toHaveLength(1);
});

test('new session here: the preferred box, only the project boxes, started by project name', async () => {
  const started = { ...DETAIL.sessions_list[1], id: 's-new', model_id: 'new@box1' };
  mockPost.mockResolvedValue({ session: started });
  renderPanel();
  fireEvent.click(
    within((await screen.findAllByTestId('letibot-project-row'))[1]).getAllByRole('button')[0],
  );
  fireEvent.click(await screen.findByTestId('letibot-project-new'));
  const box = screen.getByTestId('letibot-project-new-box') as HTMLSelectElement;
  expect(box.value).toBe('box2');
  expect(Array.from(box.options).map((o) => o.textContent)).toEqual(['box2', 'box1']);
  expect(screen.getByTestId('letibot-project-new-folder')).toHaveTextContent(
    '/home/alex/stroppy-rust',
  );

  fireEvent.change(box, { target: { value: 'box1' } });
  fireEvent.change(screen.getByTestId('letibot-project-new-prompt'), { target: { value: 'go' } });
  fireEvent.click(screen.getByTestId('letibot-project-new-start'));
  await waitFor(() => expect(mockOpen).toHaveBeenCalledWith(started));
  expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/sessions'), {
    endpoint: 'letibot',
    project: 'stroppy',
    host: 'box1',
    model: 'darwin',
    mode: 'automode',
    prompt: 'go',
  });
  expect(screen.queryByTestId('letibot-project-new-session')).toBeNull();
});

test('a refused start keeps the form and names the reason', async () => {
  mockPost.mockRejectedValue({
    response: { data: { error: { code: 'unknown_host', message: 'not a host' } } },
  });
  renderPanel();
  fireEvent.click(
    within((await screen.findAllByTestId('letibot-project-row'))[1]).getAllByRole('button')[0],
  );
  fireEvent.click(await screen.findByTestId('letibot-project-new'));
  fireEvent.click(screen.getByTestId('letibot-project-new-start'));
  expect(await screen.findByTestId('letibot-project-new-error')).toHaveTextContent(
    'The head does not know this box.',
  );
  expect(mockOpen).not.toHaveBeenCalled();
});

async function openForm() {
  renderPanel();
  fireEvent.click(
    within((await screen.findAllByTestId('letibot-project-row'))[1]).getAllByRole('button')[0],
  );
  fireEvent.click(await screen.findByTestId('letibot-project-new'));
}

const CHECK_OK = {
  host: 'box1',
  box: 'box1',
  folder: '~/scratch/new.tool',
  path: '/home/alex/scratch/new.tool',
  ok: true,
  dir: true,
  git: true,
  project: 'new.tool',
  registered: false,
  why: null,
};

function answerPosts(check: unknown, session?: unknown) {
  mockPost.mockImplementation((url: string) => {
    if (url.includes('/folders/check')) {
      return check instanceof Error ? Promise.reject(check) : Promise.resolve({ check });
    }
    return Promise.resolve({ session });
  });
}

test('another folder is checked on blur and the start names it by its resolved path', async () => {
  const started = { ...DETAIL.sessions_list[1], id: 's-other', model_id: 'other@box1' };
  answerPosts(CHECK_OK, started);
  await openForm();
  fireEvent.change(screen.getByTestId('letibot-project-new-box'), { target: { value: 'box1' } });
  fireEvent.click(screen.getByTestId('letibot-project-new-where-other'));
  const input = screen.getByTestId('letibot-project-new-other');
  fireEvent.change(input, { target: { value: '~/scratch/new.tool' } });
  fireEvent.blur(input);
  const check = await screen.findByTestId('letibot-project-new-check');
  await waitFor(() => expect(check).toHaveAttribute('data-state', 'ok'));
  expect(check).toHaveTextContent('Found /home/alex/scratch/new.tool · git · in new.tool');
  expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/folders/check'), {
    endpoint: 'letibot',
    host: 'box1',
    folder: '~/scratch/new.tool',
  });

  fireEvent.click(screen.getByTestId('letibot-project-new-start'));
  await waitFor(() => expect(mockOpen).toHaveBeenCalledWith(started));
  expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/sessions'), {
    endpoint: 'letibot',
    folder: '/home/alex/scratch/new.tool',
    host: 'box1',
    model: 'darwin',
    mode: 'automode',
  });
  /* The blur's check is reused: the box is asked once. */
  expect(mockPost.mock.calls.filter(([url]) => url.includes('/folders/check'))).toHaveLength(1);
});

test('a start typed straight after the path waits for the check instead of asking twice', async () => {
  const started = { ...DETAIL.sessions_list[1], id: 's-other', model_id: 'other@box1' };
  answerPosts(CHECK_OK, started);
  await openForm();
  fireEvent.click(screen.getByTestId('letibot-project-new-where-other'));
  const input = screen.getByTestId('letibot-project-new-other');
  fireEvent.change(input, { target: { value: '~/scratch/new.tool' } });
  fireEvent.blur(input);
  fireEvent.click(screen.getByTestId('letibot-project-new-start'));
  await waitFor(() => expect(mockOpen).toHaveBeenCalledWith(started));
  expect(mockPost.mock.calls.filter(([url]) => url.includes('/folders/check'))).toHaveLength(1);
});

test('a missing folder says why, offers no save, and never starts', async () => {
  answerPosts({
    ...CHECK_OK,
    path: '/home/alex/nope',
    ok: false,
    dir: false,
    git: false,
    project: null,
    why: 'no directory /home/alex/nope on box2',
  });
  await openForm();
  fireEvent.click(screen.getByTestId('letibot-project-new-where-other'));
  const input = screen.getByTestId('letibot-project-new-other');
  fireEvent.change(input, { target: { value: '~/nope' } });
  fireEvent.click(screen.getByTestId('letibot-project-new-start'));
  const check = await screen.findByTestId('letibot-project-new-check');
  await waitFor(() => expect(check).toHaveAttribute('data-state', 'missing'));
  expect(check).toHaveTextContent('no directory /home/alex/nope on box2');
  expect(screen.queryByTestId('letibot-project-save-open')).toBeNull();
  expect(screen.getByTestId('letibot-project-new-start')).toBeDisabled();
  expect(mockPost.mock.calls.some(([url]) => url.endsWith('/api/letibot/sessions'))).toBe(false);
});

test('a refused check names the reason', async () => {
  answerPosts(
    Object.assign(new Error('400'), {
      response: { data: { error: { code: 'invalid_request', message: 'folder is relative' } } },
    }),
  );
  await openForm();
  fireEvent.click(screen.getByTestId('letibot-project-new-where-other'));
  const input = screen.getByTestId('letibot-project-new-other');
  fireEvent.change(input, { target: { value: 'scratch' } });
  fireEvent.blur(input);
  const check = await screen.findByTestId('letibot-project-new-check');
  await waitFor(() => expect(check).toHaveAttribute('data-state', 'failed'));
  expect(check).toHaveTextContent('Give an absolute path, or one under ~.');
});

test('a folder in a registered project offers no save', async () => {
  answerPosts({ ...CHECK_OK, project: 'stroppy', registered: true });
  await openForm();
  fireEvent.click(screen.getByTestId('letibot-project-new-where-other'));
  const input = screen.getByTestId('letibot-project-new-other');
  fireEvent.change(input, { target: { value: '~/Projects/stroppy-rust/sub' } });
  fireEvent.blur(input);
  await waitFor(() =>
    expect(screen.getByTestId('letibot-project-new-check')).toHaveAttribute('data-state', 'ok'),
  );
  expect(screen.queryByTestId('letibot-project-save-open')).toBeNull();
});

test('save as project: the name prefilled from the folder, the row written, the project opened', async () => {
  answerPosts(CHECK_OK);
  const saved = { ...DETAIL, name: 'new-tool', registered: true };
  mockPut.mockResolvedValue({ project: saved });
  await openForm();
  mockGet.mockImplementation((url: string) =>
    Promise.resolve(
      url.includes('/api/letibot/projects/')
        ? { project: url.includes('new-tool') ? saved : DETAIL }
        : { projects: [ROW, OTHER, saved] },
    ),
  );
  fireEvent.change(screen.getByTestId('letibot-project-new-box'), { target: { value: 'box1' } });
  fireEvent.click(screen.getByTestId('letibot-project-new-where-other'));
  const input = screen.getByTestId('letibot-project-new-other');
  fireEvent.change(input, { target: { value: '~/scratch/new.tool' } });
  fireEvent.blur(input);
  fireEvent.click(await screen.findByTestId('letibot-project-save-open'));
  const name = screen.getByTestId('letibot-project-save-name') as HTMLInputElement;
  expect(name.value).toBe('new-tool');

  fireEvent.change(name, { target: { value: 'bad name' } });
  fireEvent.click(screen.getByTestId('letibot-project-save-confirm'));
  expect(await screen.findByTestId('letibot-project-save-error')).toHaveTextContent(
    'Letters, digits, - and _ only, up to 64.',
  );
  expect(mockPut).not.toHaveBeenCalled();

  fireEvent.change(name, { target: { value: 'new-tool' } });
  fireEvent.click(screen.getByTestId('letibot-project-save-confirm'));
  await waitFor(() => expect(getDefaultStore().get(letibotOpenProjectAtom)).toBe('new-tool'));
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/projects?')),
  );
  expect(mockPut).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/projects/new-tool'), {
    endpoint: 'letibot',
    folders: { box1: '/home/alex/scratch/new.tool' },
  });
});

test('a refused save keeps the name and says why', async () => {
  answerPosts(CHECK_OK);
  mockPut.mockRejectedValue({
    response: { data: { error: { code: 'project_exists', message: 'exists' } } },
  });
  await openForm();
  fireEvent.click(screen.getByTestId('letibot-project-new-where-other'));
  const input = screen.getByTestId('letibot-project-new-other');
  fireEvent.change(input, { target: { value: '~/scratch/new.tool' } });
  fireEvent.blur(input);
  fireEvent.click(await screen.findByTestId('letibot-project-save-open'));
  fireEvent.click(screen.getByTestId('letibot-project-save-confirm'));
  expect(await screen.findByTestId('letibot-project-save-error')).toHaveTextContent(
    'A project of this name exists.',
  );
  expect(getDefaultStore().get(letibotOpenProjectAtom)).toBe('stroppy');
});

test("head-api's unknown_folder sentence is shown as it was said", async () => {
  mockPost.mockRejectedValue({
    response: {
      data: {
        error: { code: 'unknown_folder', message: '`/srv/stroppy-rust` is not a folder on `box2`' },
      },
    },
  });
  await openForm();
  fireEvent.click(screen.getByTestId('letibot-project-new-start'));
  expect(await screen.findByTestId('letibot-project-new-error')).toHaveTextContent(
    '`/srv/stroppy-rust` is not a folder on `box2`',
  );
});
