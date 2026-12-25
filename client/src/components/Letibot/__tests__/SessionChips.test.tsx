import React from 'react';
import { Provider, useAtomValue } from 'jotai';
import { ToastContext } from '@librechat/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  LetibotModesResponse,
  LetibotModelsResponse,
  LetibotStatusResponse,
} from 'librechat-data-provider';

const mockGet = jest.fn();
const mockPost = jest.fn();
const showToast = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
      post: (...args: unknown[]) => mockPost(...args),
    },
  };
});

import LetibotSessionChips, {
  chipDisplay,
  fitChips,
  shortModelLabel,
  useLetibotSessionMenu,
} from '../SessionChips';
import { cardRequestAtom } from '~/components/Chat/Messages/Content/Card/state';

/** The session is the conversation's model here; the LLMs are what the chip is about. */
const models = (): LetibotModelsResponse => ({
  current: 'deepseek-v4.1-flash',
  models: [
    { id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', window: 262144, hosting: 'self' },
    { id: 'glm-5.4', label: 'GLM 5.4', window: 128000, hosting: 'self' },
    { id: 'cloud-llm', label: 'Cloud LLM', window: null, hosting: 'cloud' },
  ],
});

/** head-api's rows, in its own words: each point says what it lets through unasked. */
const MODE_ROWS: LetibotModesResponse['modes'] = [
  { mode: 'default', about: 'nothing goes through unasked' },
  { mode: 'writes-allowed', about: 'writes into the project go through; a command still asks' },
  { mode: 'allow-all', about: 'nothing asks, the always-ask list included' },
];

/** Where the session stands. The POST moves it, the way the daemon's `mode` row does. */
let modesCurrent = 'default';
/** A model switch this test wants refused, as head-api answers it, or null. */
let modelRefusal: { error: string; code: string; resident?: number; window?: number } | null = null;

/** Stands next to the chips to show what the consent path asked the dock to open. */
function CardRequestProbe() {
  const request = useAtomValue(cardRequestAtom);
  return <div data-testid="card-request">{request?.reqId ?? 'none'}</div>;
}

/**
 * The phone has no chips of its own: the header's single overflow asks this hook for the rows. The
 * probe prints the row ids so the composition is checked without a second menu implementation.
 */
function SessionMenuProbe(props: Parameters<typeof useLetibotSessionMenu>[0]) {
  const menu = useLetibotSessionMenu(props);
  return (
    <div data-testid="session-menu">
      {menu.show
        ? menu.items.map((item, index) => (
            <span key={index} data-testid="session-menu-row">
              {item.id ?? (item.separate === true ? 'separate' : 'heading')}
            </span>
          ))
        : 'nothing'}
    </div>
  );
}

/** What the session's status read answers, apart from the priority row. */
const STATUS_ROW: LetibotStatusResponse = {
  model: 'artifacts@box1',
  llm: 'deepseek-v4.1-flash',
  state: 'idle',
  notice: null,
  mode: '',
  ctx: { resident: 1000, window: 200000, cached_pct: 0 },
  turn_id: null,
  priority: { set: 'auto', effective: null },
};

/** The word the session was set to. A `/priority` verb moves it and the next status read says so —
 *  the chip has no memory of its own, so a pick only shows once the session reads it back. */
let priorityWord = 'auto';

/** Whether the head is new enough to report the row at all. Off means an older head-api. */
let reportsPriority = true;

/** head-api's `priority` row: the word set, and what its calls run as — nothing under `auto`. */
const PRIORITY_EFFECTIVE: Record<string, string | null> = {
  auto: null,
  interactive: 'interactive',
  background: 'batch',
};
const priorityRowOf = (word: string) =>
  ({
    set: word,
    effective: PRIORITY_EFFECTIVE[word] ?? null,
  }) as LetibotStatusResponse['priority'];

/** What running a verb answers: the daemon's own sentence, and whether it took the line. */
let verbAnswer = { verb: 'priority', ok: true, text: 'priority: background' };

type ChipsProps = React.ComponentProps<typeof LetibotSessionChips>;

function renderIn(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <Provider>
      <QueryClientProvider client={client}>
        <ToastContext.Provider value={{ showToast }}>
          {ui}
          <CardRequestProbe />
        </ToastContext.Provider>
      </QueryClientProvider>
    </Provider>,
  );
}

function renderChips(props: Partial<ChipsProps> = {}) {
  return renderIn(
    <LetibotSessionChips
      endpoint="letibot"
      model="artifacts@box1"
      conversationId="c-1"
      {...props}
    />,
  );
}

function renderSessionMenu(props: Partial<Parameters<typeof useLetibotSessionMenu>[0]> = {}) {
  return renderIn(
    <SessionMenuProbe endpoint="letibot" model="artifacts@box1" conversationId="c-1" {...props} />,
  );
}

const menuRows = () =>
  screen.getAllByTestId('session-menu-row').map((row) => row.textContent ?? '');

beforeEach(() => {
  localStorage.clear();
  modesCurrent = 'default';
  modelRefusal = null;
  priorityWord = 'auto';
  reportsPriority = true;
  verbAnswer = { verb: 'priority', ok: true, text: 'priority: background' };
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/api/letibot/models')) {
      return Promise.resolve(models());
    }
    if (url.includes('/api/letibot/modes')) {
      return Promise.resolve({ current: modesCurrent, modes: MODE_ROWS });
    }
    if (url.includes('/api/letibot/children')) {
      return Promise.resolve({ children: [] });
    }
    if (url.includes('/api/letibot/status')) {
      const row: LetibotStatusResponse = { ...STATUS_ROW };
      if (reportsPriority) {
        row.priority = priorityRowOf(priorityWord);
      } else {
        row.priority = null;
      }
      return Promise.resolve(row);
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  mockPost.mockImplementation(
    (url: string, payload: { llm?: string; mode?: string; when?: string; line?: string }) => {
      if (url.includes('/api/letibot/model')) {
        if (modelRefusal != null) {
          return Promise.reject({ response: { status: 400, data: modelRefusal } });
        }
        return Promise.resolve({ current: payload.llm, applies: payload.when });
      }
      if (url.includes('/api/letibot/mode')) {
        if (payload.mode === 'allow-all') {
          /* Consent is given on the card, so the session does not move yet. */
          return Promise.resolve({ pending_card: 'perm-77' });
        }
        modesCurrent = payload.mode ?? modesCurrent;
        /* The daemon's row spells the point with a space, not a hyphen. */
        return Promise.resolve({ mode: (payload.mode ?? '').replace('-', ' ') });
      }
      if (url.includes('/api/letibot/verb')) {
        if (verbAnswer.ok) {
          /* The session took the line, so its next status read says the new word. */
          const word = String(payload.line ?? '').split(' ')[1];
          if (word in PRIORITY_EFFECTIVE) {
            priorityWord = word;
          }
        }
        return Promise.resolve(verbAnswer);
      }
      return Promise.reject(new Error(`unexpected POST ${url}`));
    },
  );
});

test('a chat on another endpoint shows no chips and asks for nothing', async () => {
  renderChips({ endpoint: 'Mock', model: 'mock-chat' });
  await waitFor(() => expect(screen.queryByTestId('letibot-model-chip')).toBeNull());
  expect(screen.queryByTestId('letibot-mode-chip')).toBeNull();
  expect(mockGet).not.toHaveBeenCalled();
});

test('the model chip names the LLM the session runs, not the session', async () => {
  renderChips();
  const chip = await screen.findByTestId('letibot-model-chip');
  expect(chip).toHaveTextContent('DeepSeek V4.1 Flash');
  expect(chip).toHaveAttribute('aria-label', 'Model: DeepSeek V4.1 Flash');
  expect(mockGet).toHaveBeenCalledWith(
    expect.stringContaining('/api/letibot/models?endpoint=letibot&model=artifacts%40box1'),
  );
});

test('the chip says it is loading until the list arrives', async () => {
  /* Only the model list is held back; the modes and children answers arrive, so the header has
     one reason to wait. */
  const settle: { models?: (value: LetibotModelsResponse) => void } = {};
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/api/letibot/modes')) {
      return Promise.resolve({ current: modesCurrent, modes: MODE_ROWS });
    }
    if (url.includes('/api/letibot/status')) {
      return Promise.resolve({ ...STATUS_ROW, priority: priorityRowOf(priorityWord) });
    }
    if (url.includes('/api/letibot/children')) {
      return Promise.resolve({ children: [] });
    }
    return new Promise<LetibotModelsResponse>((resolve) => (settle.models = resolve));
  });
  renderChips();
  /* A quiet placeholder, not a word that is replaced a moment later. */
  const loading = screen.getByTestId('letibot-model-chip');
  expect(loading).toHaveAttribute('data-state', 'loading');
  expect(loading).toHaveAttribute('aria-busy', 'true');
  expect(loading).toHaveAttribute('aria-label', 'Model: Loading...');
  expect(loading.textContent).toBe('');
  settle.models?.(models());
  await waitFor(() =>
    expect(screen.getByTestId('letibot-model-chip')).toHaveTextContent('DeepSeek V4.1 Flash'),
  );
});

test('the menu groups the models by where they run, with the window and the tick', async () => {
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-model-chip'));

  const current = await screen.findByTestId('letibot-llm-deepseek-v4.1-flash');
  expect(current).toHaveAttribute('aria-checked', 'true');
  expect(current).toHaveTextContent('262k');
  expect(screen.getByTestId('letibot-llm-glm-5.4')).toHaveTextContent('128k');
  expect(screen.getByTestId('letibot-llm-cloud-llm')).toHaveAttribute('aria-checked', 'false');
  /* A model with no reported window shows no number rather than a zero. */
  expect(screen.getByTestId('letibot-llm-cloud-llm').textContent).toBe('Cloud LLM');

  /* The current model is pinned at the top; the rest are grouped by where they run. */
  expect(
    screen.getAllByTestId('letibot-menu-heading').map((heading) => heading.textContent),
  ).toEqual(['Recent', 'Self-hosted', 'Cloud']);
  expect(screen.getByTestId('letibot-model-search')).toBeInTheDocument();
  const cloud = screen.getByTestId('letibot-llm-cloud-llm');
  expect(current.compareDocumentPosition(cloud) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('the search filters every door and keeps the group headings; Enter picks the first match', async () => {
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-model-chip'));
  const search = await screen.findByTestId('letibot-model-search');
  fireEvent.change(search, { target: { value: 'cloud' } });
  expect(screen.queryByTestId('letibot-llm-glm-5.4')).toBeNull();
  expect(screen.getByTestId('letibot-llm-cloud-llm')).toBeInTheDocument();
  expect(
    screen.getAllByTestId('letibot-menu-heading').map((heading) => heading.textContent),
  ).toEqual(['Cloud']);
  fireEvent.change(search, { target: { value: 'nothing like it' } });
  expect(screen.getByTestId('letibot-llm-none')).toHaveTextContent('No model matches');
  fireEvent.change(search, { target: { value: 'glm' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(
      expect.stringContaining('/api/letibot/model'),
      expect.objectContaining({ llm: 'glm-5.4' }),
    ),
  );
});

test('a door head-api cannot reach is marked and cannot be picked', async () => {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/api/letibot/models')) {
      const list = models();
      list.models[1] = { ...list.models[1], available: false };
      return Promise.resolve(list);
    }
    if (url.includes('/api/letibot/modes')) {
      return Promise.resolve({ current: modesCurrent, modes: MODE_ROWS });
    }
    if (url.includes('/api/letibot/status')) {
      return Promise.resolve({ ...STATUS_ROW, priority: priorityRowOf(priorityWord) });
    }
    return Promise.resolve({ children: [] });
  });
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-model-chip'));
  fireEvent.change(await screen.findByTestId('letibot-model-search'), {
    target: { value: 'glm' },
  });
  const down = await screen.findByTestId('letibot-llm-glm-5.4');
  expect(down).toBeDisabled();
  expect(down).toHaveTextContent('unavailable');
  expect(down).toHaveAttribute('data-available', 'false');
});

test('picking another model posts the session and the LLM, and says it switched', async () => {
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-model-chip'));
  fireEvent.click(await screen.findByTestId('letibot-llm-glm-5.4'));

  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/model'), {
      endpoint: 'letibot',
      model: 'artifacts@box1',
      llm: 'glm-5.4',
      when: 'now',
    }),
  );
  expect(showToast).toHaveBeenCalledWith({
    message: 'Switched to GLM 5.4',
    status: 'success',
  });
});

test('the apply pair chooses when the switch lands and keeps the menu open', async () => {
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-model-chip'));
  fireEvent.click(await screen.findByTestId('letibot-when-turn_end'));

  /* Still open: the pair is not the pick. */
  expect(screen.getByTestId('letibot-when-turn_end')).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(screen.getByTestId('letibot-llm-glm-5.4'));

  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/model'), {
      endpoint: 'letibot',
      model: 'artifacts@box1',
      llm: 'glm-5.4',
      when: 'turn_end',
    }),
  );
  expect(showToast).toHaveBeenCalledWith({
    message: 'GLM 5.4 takes over at the turn end',
    status: 'success',
  });
});

test('a switch during a turn waits for the turn end unless the user says otherwise', async () => {
  renderChips({ isSubmitting: true });
  fireEvent.click(await screen.findByTestId('letibot-model-chip'));
  expect(await screen.findByTestId('letibot-when-turn_end')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  fireEvent.click(await screen.findByTestId('letibot-llm-glm-5.4'));
  await waitFor(() => expect(mockPost).toHaveBeenCalled());
  expect(mockPost.mock.calls[0][1]).toEqual(
    expect.objectContaining({ llm: 'glm-5.4', when: 'turn_end' }),
  );
});

test('a refusal is said in head-api\'s own sentence, not as "the switch failed"', async () => {
  modelRefusal = {
    error: '`nope` is not a provider this box knows; there are 13',
    code: 'unknown_model',
  };
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-model-chip'));
  fireEvent.click(await screen.findByTestId('letibot-llm-glm-5.4'));

  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith({
      message: '`nope` is not a provider this box knows; there are 13',
      status: 'error',
    }),
  );
});

test('a window too small for the conversation adds what a person can do about it', async () => {
  modelRefusal = {
    error: '`glm-5.4` takes a 128000 token window and this session holds 526000',
    code: 'window_too_small',
    resident: 526000,
    window: 128000,
  };
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-model-chip'));
  fireEvent.click(await screen.findByTestId('letibot-llm-glm-5.4'));

  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith({
      message:
        '`glm-5.4` takes a 128000 token window and this session holds 526000\n' +
        'That window cannot hold this conversation - fold it first, then switch',
      status: 'error',
    }),
  );
});

test("a refusal with no sentence from head-api falls back to the fork's own words", async () => {
  mockPost.mockImplementation(() => Promise.reject({ response: { status: 502 } }));
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-model-chip'));
  fireEvent.click(await screen.findByTestId('letibot-llm-glm-5.4'));
  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith({
      message: 'The model could not be switched',
      status: 'error',
    }),
  );
});

test('the mode chip reads the point head-api recorded for the session', async () => {
  renderChips();
  const chip = await screen.findByTestId('letibot-mode-chip');
  expect(chip).toHaveTextContent('Default');
  expect(chip).toHaveAttribute('aria-label', 'Mode: Default');
  expect(mockGet).toHaveBeenCalledWith(
    expect.stringContaining('/api/letibot/modes?endpoint=letibot&model=artifacts%40box1'),
  );
});

test("every mode row says in the daemon's words what it lets through unasked", async () => {
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-mode-chip'));

  const writes = await screen.findByTestId('letibot-mode-writes-allowed');
  expect(writes).toHaveTextContent('Writes allowed');
  expect(writes).toHaveTextContent('writes into the project go through; a command still asks');
  expect(writes).toHaveAttribute(
    'aria-label',
    'Writes allowed: writes into the project go through; a command still asks',
  );
  expect(screen.getByTestId('letibot-mode-default')).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByTestId('letibot-mode-allow-all')).toHaveAttribute('aria-checked', 'false');
});

test('picking a mode posts it, and the chip follows where the session came to stand', async () => {
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-mode-chip'));
  fireEvent.click(await screen.findByTestId('letibot-mode-writes-allowed'));

  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/mode'), {
      endpoint: 'letibot',
      model: 'artifacts@box1',
      mode: 'writes-allowed',
    }),
  );
  await waitFor(() =>
    expect(screen.getByTestId('letibot-mode-chip')).toHaveTextContent('Writes allowed'),
  );
  expect(screen.getByTestId('letibot-mode-chip')).toHaveAttribute(
    'aria-label',
    'Mode: Writes allowed',
  );
  expect(showToast).toHaveBeenCalledWith({
    message: 'Mode set to Writes allowed',
    status: 'success',
  });
});

test('allow-all raises its consent card instead of setting the mode', async () => {
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-mode-chip'));
  fireEvent.click(await screen.findByTestId('letibot-mode-allow-all'));

  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/mode'), {
      endpoint: 'letibot',
      model: 'artifacts@box1',
      mode: 'allow-all',
    }),
  );
  /* The card is the act: the dock is asked to show it, and the chip has not moved. */
  await waitFor(() => expect(screen.getByTestId('card-request')).toHaveTextContent('perm-77'));
  expect(showToast).toHaveBeenCalledWith({
    message: 'Confirm in the card below',
    status: 'warning',
  });
  expect(screen.getByTestId('letibot-mode-chip')).toHaveTextContent('Default');
});

test("a mode refusal is said in head-api's words too", async () => {
  mockPost.mockImplementation((url: string) =>
    url.includes('/api/letibot/mode')
      ? Promise.reject({
          response: { status: 403, data: { error: 'this box is held read-only by its operator' } },
        })
      : Promise.resolve({ current: 'deepseek-v4.1-flash', models: [] }),
  );
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-mode-chip'));
  fireEvent.click(await screen.findByTestId('letibot-mode-writes-allowed'));

  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith({
      message: 'this box is held read-only by its operator',
      status: 'error',
    }),
  );
});

test('a modes list that never arrives still leaves the three points to pick', async () => {
  const getModel = mockGet.getMockImplementation() as (url: string) => Promise<unknown>;
  mockGet.mockImplementation((url: string) =>
    url.includes('/api/letibot/modes')
      ? Promise.reject({ response: { status: 502 } })
      : getModel(url),
  );
  renderChips();
  const chip = await screen.findByTestId('letibot-mode-chip');
  /* Nothing was read back: a warning on the chip, the sentence in its tooltip and name, never as
     its text. */
  await waitFor(() => expect(chip).toHaveAttribute('data-state', 'error'), {
    timeout: 5_000,
  });
  expect(chip.textContent).toBe('Mode');
  expect(chip).toHaveAttribute('title', 'The mode could not be read');
  expect(chip).toHaveAttribute('aria-label', 'Mode: The mode could not be read');
  expect(screen.getByTestId('letibot-mode-chip-warning')).toBeInTheDocument();
  fireEvent.click(chip);
  expect(
    await screen.findByRole('menuitem', { name: 'The mode could not be read' }),
  ).toBeInTheDocument();
  expect(await screen.findByTestId('letibot-mode-allow-all')).toBeInTheDocument();
  expect(screen.getByTestId('letibot-mode-writes-allowed')).toBeInTheDocument();

  const before = mockGet.mock.calls.filter(([url]) => String(url).includes('/modes')).length;
  fireEvent.click(screen.getByText('Retry'));
  await waitFor(() =>
    expect(
      mockGet.mock.calls.filter(([url]) => String(url).includes('/modes')).length,
    ).toBeGreaterThan(before),
  );
});

test('a model list that could not be read says so and retries', async () => {
  mockGet.mockImplementation(() => Promise.reject({ response: { status: 502 } }));
  renderChips();
  /* The chip shows a warning and its own name; the sentence is its tooltip, name and menu row. */
  const chip = await screen.findByTestId('letibot-model-chip');
  await waitFor(() => expect(chip).toHaveAttribute('data-state', 'error'), {
    timeout: 5_000,
  });
  expect(chip.textContent).toBe('Model');
  expect(chip).not.toHaveTextContent('could not be read');
  expect(chip).toHaveAttribute('title', 'The model list could not be read');
  expect(chip).toHaveAttribute('aria-label', 'Model: The model list could not be read');
  expect(screen.getByTestId('letibot-model-chip-warning')).toBeInTheDocument();
  fireEvent.click(chip);
  expect(await screen.findByRole('alert')).toHaveTextContent('The model list could not be read');

  const before = mockGet.mock.calls.length;
  fireEvent.click(screen.getByText('Retry'));
  await waitFor(() => expect(mockGet.mock.calls.length).toBeGreaterThan(before));
});

test('a phone draws no chips of its own', async () => {
  renderChips({ isSmallScreen: true });
  await waitFor(() => expect(screen.queryByTestId('letibot-model-chip')).toBeNull());
  expect(screen.queryByTestId('letibot-mode-chip')).toBeNull();
});

test('the header overflow gets one model row that opens the picker, then the permission points', async () => {
  renderSessionMenu();
  await waitFor(() => expect(screen.getByTestId('session-menu')).not.toHaveTextContent('nothing'));
  const rows = menuRows();
  /* The list itself lives in the picker: the overflow would otherwise be a long scroll. */
  expect(rows.filter((row) => row.startsWith('letibot-llm-'))).toEqual([]);
  expect(rows.filter((row) => row === 'letibot-model-open')).toHaveLength(1);
  expect(rows).toContain('letibot-mode-writes-allowed');
  expect(rows).toContain('letibot-mode-allow-all');
  const model = rows.indexOf('letibot-model-open');
  const firstMode = rows.indexOf('letibot-mode-default');
  expect(rows.slice(model, firstMode)).toContain('separate');
});

test('a chat that is not a letibot session gives the overflow nothing to add', async () => {
  renderSessionMenu({ endpoint: 'Mock', model: 'mock-chat' });
  await waitFor(() => expect(screen.getByTestId('session-menu')).toHaveTextContent('nothing'));
  expect(mockGet).not.toHaveBeenCalled();
});

test("the priority chip carries no word while the session runs under the daemon's own rule", async () => {
  renderChips();
  const chip = await screen.findByTestId('letibot-priority-chip');
  expect(chip).toHaveTextContent('Priority');
  expect(chip).toHaveAttribute('aria-label', 'Priority');
});

test('a head-api that reports no priority row reads the same as auto', async () => {
  reportsPriority = false;
  renderChips();
  expect(await screen.findByTestId('letibot-priority-chip')).toHaveTextContent('Priority');
});

test('the priority chip shows the word the session reads back', async () => {
  priorityWord = 'interactive';
  renderChips();
  const chip = await screen.findByTestId('letibot-priority-chip');
  expect(chip).toHaveTextContent('Interactive');
  expect(chip).toHaveAttribute('aria-label', 'Priority: Interactive');
});

test('the priority menu holds the three words and ticks the one the session is set to', async () => {
  priorityWord = 'background';
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-priority-chip'));

  const checked = (name: string) =>
    screen.getByRole('menuitemradio', { name }).getAttribute('aria-checked');
  expect(await screen.findByRole('menuitemradio', { name: 'Auto' })).toBeInTheDocument();
  expect(checked('Auto')).toBe('false');
  expect(checked('Interactive')).toBe('false');
  expect(checked('Background')).toBe('true');
});

test('picking a word runs the /priority verb and the chip reads it back', async () => {
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-priority-chip'));
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Background' }));

  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/verb'), {
      endpoint: 'letibot',
      model: 'artifacts@box1',
      line: '/priority background',
    }),
  );
  expect(showToast).toHaveBeenCalledWith({
    message: 'Priority set to Background',
    status: 'success',
  });

  /* The word comes back from the status read the pick invalidated: the mock's session only took it
     when the verb ran, so a chip that moved on the click alone would still read `Priority` here. */
  await waitFor(() =>
    expect(screen.getByTestId('letibot-priority-chip')).toHaveTextContent('Background'),
  );
});

test('a word the daemon did not take comes back as its own sentence, and the chip stands', async () => {
  verbAnswer = {
    verb: 'priority',
    ok: false,
    text: 'priority takes auto, interactive or background',
  };
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-priority-chip'));
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Interactive' }));

  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith({
      message: 'priority takes auto, interactive or background',
      status: 'error',
    }),
  );
  expect(screen.getByTestId('letibot-priority-chip')).toHaveTextContent('Priority');
});

test('the header overflow carries the three priority words after the permission points', async () => {
  renderSessionMenu();
  await waitFor(() => expect(menuRows()).toContain('letibot-priority-background'));
  const rows = menuRows();
  expect(rows).toContain('letibot-priority-auto');
  expect(rows).toContain('letibot-priority-interactive');
  expect(rows.indexOf('letibot-priority-auto')).toBeGreaterThan(
    rows.indexOf('letibot-mode-default'),
  );
});

test('chipDisplay: a value wins, a failure is a warning with the word, anything else is loading', () => {
  const base = { word: 'Model', failedSentence: 'The model list could not be read' };
  expect(chipDisplay({ ...base, value: 'GLM', state: 'error' })).toEqual({
    kind: 'value',
    text: 'GLM',
  });
  expect(chipDisplay({ ...base, value: '', state: 'error' })).toEqual({
    kind: 'error',
    word: 'Model',
    sentence: 'The model list could not be read',
  });
  expect(chipDisplay({ ...base, value: '', state: 'loading' })).toEqual({ kind: 'loading' });
});

/** Every text and attribute under the header's chips, for a placeholder left unfilled. */
function placeholdersIn(root: HTMLElement): string[] {
  const found: string[] = [];
  const all = [root, ...Array.from(root.querySelectorAll('*'))];
  for (const element of all) {
    for (const attribute of Array.from(element.attributes)) {
      if (/\{\{?\w*\}?\}/.test(attribute.value)) {
        found.push(`${attribute.name}=${attribute.value}`);
      }
    }
  }
  if (/\{\{?\w*\}?\}/.test(root.textContent ?? '')) {
    found.push(root.textContent ?? '');
  }
  return found;
}

test('the chips in their loading state show no unfilled placeholder', async () => {
  mockGet.mockImplementation(() => new Promise(() => undefined));
  const { container } = renderChips();
  expect(screen.getByTestId('letibot-model-chip')).toHaveAttribute('data-state', 'loading');
  expect(screen.getByTestId('letibot-mode-chip')).toHaveAttribute('data-state', 'loading');
  expect(placeholdersIn(container)).toEqual([]);
});

test('the chips after a failed read show no unfilled placeholder', async () => {
  mockGet.mockImplementation(() => Promise.reject({ response: { status: 502 } }));
  const { container } = renderChips();
  await waitFor(
    () => expect(screen.getByTestId('letibot-mode-chip')).toHaveAttribute('data-state', 'error'),
    { timeout: 5_000 },
  );
  expect(placeholdersIn(container)).toEqual([]);
});

test('a reload draws the last-known value at once, and the answer updates it in place', async () => {
  localStorage.setItem(
    'letibot:last-known:models:letibot:artifacts@box1',
    JSON.stringify({ ...models(), current: 'glm-5.4' }),
  );
  const settle: { models?: (value: LetibotModelsResponse) => void } = {};
  const getRest = mockGet.getMockImplementation() as (url: string) => Promise<unknown>;
  mockGet.mockImplementation((url: string) =>
    url.includes('/api/letibot/models')
      ? new Promise<LetibotModelsResponse>((resolve) => (settle.models = resolve))
      : getRest(url),
  );
  renderChips();
  const chip = screen.getByTestId('letibot-model-chip');
  expect(chip).toHaveAttribute('data-state', 'value');
  expect(chip).toHaveTextContent('GLM 5.4');
  settle.models?.(models());
  await waitFor(() => expect(chip).toHaveTextContent('DeepSeek V4.1 Flash'));
  expect(
    JSON.parse(localStorage.getItem('letibot:last-known:models:letibot:artifacts@box1') ?? '{}')
      .current,
  ).toBe('deepseek-v4.1-flash');
});

test('shortModelLabel: a provider path names the door, so the chip says the last segment', () => {
  expect(shortModelLabel('deepseek41/deepseek-v4.1-flash')).toBe('deepseek-v4.1-flash');
  expect(shortModelLabel('DeepSeek V4.1 Flash')).toBe('DeepSeek V4.1 Flash');
  expect(shortModelLabel('trailing/')).toBe('trailing/');
});

test('fitChips: all fit, some fit beside the more button, none fit, or unmeasured shows all', () => {
  const widths = [150, 100, 110, 120];
  /* 150+8+100+8+110+8+120 = 504. */
  expect(fitChips(widths, 504, 8, 36)).toBe(4);
  /* Two chips and the more button: 150+8+100+8+36 = 302. */
  expect(fitChips(widths, 302, 8, 36)).toBe(2);
  expect(fitChips(widths, 301, 8, 36)).toBe(1);
  expect(fitChips(widths, 100, 8, 36)).toBe(0);
  expect(fitChips(widths, 0, 8, 36)).toBe(4);
});

describe('a row too narrow for every chip', () => {
  const realRect = Element.prototype.getBoundingClientRect;
  beforeEach(() => {
    /* jsdom lays nothing out: the row is 300px, each chip 120px and the more button 36px. */
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const id = this.getAttribute('data-testid') ?? '';
      let width = 0;
      if (id === 'letibot-chip-row') {
        width = 300;
      } else if (id === 'letibot-chip-more-measure') {
        width = 36;
      } else if (id.endsWith('-measure')) {
        width = 120;
      }
      return { ...realRect.call(this), width } as DOMRect;
    };
  });
  afterEach(() => {
    Element.prototype.getBoundingClientRect = realRect;
  });

  test('keeps the chips that fit whole and moves the rest into the more menu', async () => {
    priorityWord = 'interactive';
    renderChips();
    expect(await screen.findByTestId('letibot-model-chip')).toBeInTheDocument();
    expect(screen.getByTestId('letibot-mode-chip')).toBeInTheDocument();
    expect(screen.queryByTestId('letibot-drawer-open')).toBeNull();
    expect(screen.queryByTestId('letibot-priority-chip')).toBeNull();

    fireEvent.click(screen.getByTestId('letibot-chip-more'));
    expect(await screen.findByRole('menuitem', { name: /^Subagents/ })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('menuitemradio', { name: 'Interactive' })).toHaveAttribute(
        'aria-checked',
        'true',
      ),
    );
    expect(screen.queryByRole('menuitemradio', { name: /Default/ })).toBeNull();
  });
});
