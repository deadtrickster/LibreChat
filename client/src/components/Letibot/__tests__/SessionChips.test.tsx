import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Provider, useAtomValue } from 'jotai';
import { ToastContext } from '@librechat/client';
import type { LetibotModelsResponse } from 'librechat-data-provider';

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
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/api/letibot/models')) {
      return Promise.resolve(models());
    }
    if (url.includes('/api/letibot/children')) {
      return Promise.resolve({ children: [] });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  mockPost.mockImplementation(
    (url: string, payload: { llm?: string; mode?: string; when?: string }) => {
      if (url.includes('/api/letibot/model')) {
        return Promise.resolve({ current: payload.llm, applies: payload.when });
      }
      if (url.includes('/api/letibot/mode')) {
        return payload.mode === 'allow-all'
          ? Promise.resolve({ pending_card: 'perm-77' })
          : Promise.resolve({ mode: payload.mode });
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
  // Two reads leave the header at once, the models and the children: each settles by its URL.
  const settle: Record<string, (value: unknown) => void> = {};
  mockGet.mockImplementation(
    (url: string) =>
      new Promise((resolve) => (settle[url.includes('/models') ? 'models' : 'children'] = resolve)),
  );
  renderChips();
  expect(screen.getByTestId('letibot-model-chip')).toHaveTextContent('Loading...');
  settle.models(models());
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

test('a phone collapses the two chips into one session menu', async () => {
  renderChips({ isSmallScreen: true });
  const trigger = await screen.findByTestId('letibot-session-menu');
  expect(screen.queryByTestId('letibot-model-chip')).toBeNull();
  expect(screen.queryByTestId('letibot-mode-chip')).toBeNull();

  fireEvent.click(trigger);
  expect(await screen.findByTestId('letibot-llm-glm-5.4')).toBeInTheDocument();
  expect(screen.getByText('Allow all')).toBeInTheDocument();
});
