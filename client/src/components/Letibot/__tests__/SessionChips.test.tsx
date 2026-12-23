import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Provider, useAtomValue } from 'jotai';
import { ToastContext } from '@librechat/client';
import type { LetibotModelsResponse, LetibotStatusResponse } from 'librechat-data-provider';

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

import LetibotSessionChips from '../SessionChips';
import { letibotCardRequestAtom } from '../state';

/** The session is the conversation's model here; the LLMs are what the chip is about. */
const models = (): LetibotModelsResponse => ({
  current: 'deepseek-v4.1-flash',
  models: [
    { id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', window: 262144, hosting: 'self' },
    { id: 'glm-5.4', label: 'GLM 5.4', window: 128000, hosting: 'self' },
    { id: 'cloud-llm', label: 'Cloud LLM', window: null, hosting: 'cloud' },
  ],
});

/** Stands next to the chips to show what the consent path asked the dock to open. */
function CardRequestProbe() {
  const request = useAtomValue(letibotCardRequestAtom);
  return <div data-testid="card-request">{request?.reqId ?? 'none'}</div>;
}

/** What the session's status read answers, apart from the priority row. */
const STATUS_ROW: LetibotStatusResponse = {
  model: 'artifacts@box1',
  llm: 'deepseek-v4.1-flash',
  state: 'idle',
  notice: null,
  context_tokens: 1000,
  context_window: 200000,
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
const priorityRowOf = (word: string) => ({
  set: word,
  effective: PRIORITY_EFFECTIVE[word] ?? null,
});

/** What running a verb answers: the daemon's own sentence, and whether it took the line. */
let verbAnswer = { verb: 'priority', ok: true, text: 'priority: background' };

type ChipsProps = React.ComponentProps<typeof LetibotSessionChips>;

function renderChips(props: Partial<ChipsProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <Provider>
      <QueryClientProvider client={client}>
        <ToastContext.Provider value={{ showToast }}>
          <LetibotSessionChips
            endpoint="letibot"
            model="artifacts@box1"
            conversationId="c-1"
            {...props}
          />
          <CardRequestProbe />
        </ToastContext.Provider>
      </QueryClientProvider>
    </Provider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  priorityWord = 'auto';
  reportsPriority = true;
  verbAnswer = { verb: 'priority', ok: true, text: 'priority: background' };
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/api/letibot/models')) {
      return Promise.resolve(models());
    }
    if (url.includes('/api/letibot/status')) {
      const row: LetibotStatusResponse = { ...STATUS_ROW };
      if (reportsPriority) {
        row.priority = priorityRowOf(priorityWord);
      } else {
        delete row.priority;
      }
      return Promise.resolve(row);
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  mockPost.mockImplementation(
    (url: string, payload: { llm?: string; mode?: string; when?: string; line?: string }) => {
      if (url.includes('/api/letibot/model')) {
        return Promise.resolve({ current: payload.llm, applies: payload.when });
      }
      if (url.includes('/api/letibot/mode')) {
        return payload.mode === 'allow-all'
          ? Promise.resolve({ pending_card: 'perm-77' })
          : Promise.resolve({ mode: payload.mode });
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
  expect(chip).toHaveAttribute('aria-label', 'LLM: DeepSeek V4.1 Flash');
  expect(mockGet).toHaveBeenCalledWith(
    expect.stringContaining('/api/letibot/models?endpoint=letibot&model=artifacts%40box1'),
  );
});

test('the chip says it is loading until the list arrives', async () => {
  let settle: (value: LetibotModelsResponse) => void = () => {};
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/api/letibot/status')) {
      return Promise.resolve({ ...STATUS_ROW, priority: priorityRowOf(priorityWord) });
    }
    return new Promise((resolve) => (settle = resolve));
  });
  renderChips();
  expect(screen.getByTestId('letibot-model-chip')).toHaveTextContent('Loading...');
  settle(models());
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

  expect(
    screen.getAllByTestId('letibot-menu-heading').map((heading) => heading.textContent),
  ).toEqual(['Self-hosted', 'Cloud', 'Apply']);
  const cloud = screen.getByTestId('letibot-llm-cloud-llm');
  expect(current.compareDocumentPosition(cloud) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'At turn end' }));

  /* Still open: the pair is not the pick. */
  expect(screen.getByRole('menuitemradio', { name: 'At turn end' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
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
  expect(screen.getByRole('menuitemradio', { name: 'At turn end' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  fireEvent.click(await screen.findByTestId('letibot-llm-glm-5.4'));
  await waitFor(() => expect(mockPost).toHaveBeenCalled());
  expect(mockPost.mock.calls[0][1]).toEqual(
    expect.objectContaining({ llm: 'glm-5.4', when: 'turn_end' }),
  );
});

test('the mode chip takes the mode the session accepted', async () => {
  renderChips();
  expect(await screen.findByTestId('letibot-mode-chip')).toHaveTextContent('Mode');
  /* Nothing is claimed about the session until the user sets one. */
  expect(screen.getByTestId('letibot-mode-chip')).toHaveAttribute('aria-label', 'Mode');
  fireEvent.click(screen.getByTestId('letibot-mode-chip'));
  fireEvent.click(await screen.findByText('Writes allowed'));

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
  fireEvent.click(await screen.findByText('Allow all'));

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
  expect(screen.getByTestId('letibot-mode-chip')).toHaveTextContent('Mode');
});

test('a model list that could not be read says so and retries', async () => {
  mockGet.mockImplementation(() => Promise.reject({ response: { status: 502 } }));
  renderChips();
  fireEvent.click(await screen.findByTestId('letibot-model-chip'));
  expect(await screen.findByText('The model list could not be read')).toBeInTheDocument();

  const before = mockGet.mock.calls.length;
  fireEvent.click(screen.getByText('Retry'));
  await waitFor(() => expect(mockGet.mock.calls.length).toBeGreaterThan(before));
});

test('a phone collapses the chips into one session menu, priority included', async () => {
  renderChips({ isSmallScreen: true });
  const trigger = await screen.findByTestId('letibot-session-menu');
  expect(screen.queryByTestId('letibot-model-chip')).toBeNull();
  expect(screen.queryByTestId('letibot-mode-chip')).toBeNull();
  expect(screen.queryByTestId('letibot-priority-chip')).toBeNull();

  fireEvent.click(trigger);
  expect(await screen.findByTestId('letibot-llm-glm-5.4')).toBeInTheDocument();
  expect(screen.getByText('Allow all')).toBeInTheDocument();
  /* The phone keeps ONE overflow: the three priority words live in the same menu, not a second one. */
  expect(screen.getByRole('menuitemradio', { name: 'Background' })).toBeInTheDocument();
  expect(screen.getByRole('menuitemradio', { name: 'Auto' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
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
