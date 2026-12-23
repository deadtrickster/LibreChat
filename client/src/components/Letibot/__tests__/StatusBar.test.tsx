import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LetibotStatusResponse } from 'librechat-data-provider';

const mockGet = jest.fn();
const mockSmallScreen = jest.fn(() => false);

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: { ...actual.request, get: (...args: unknown[]) => mockGet(...args) },
  };
});

jest.mock('~/hooks/Nav/useDrawerViewport', () => ({
  __esModule: true,
  default: () => mockSmallScreen(),
}));

import LetibotStatusBar from '../StatusBar';

const status = (over: Partial<LetibotStatusResponse> = {}): LetibotStatusResponse => ({
  model: 'artifacts@box1',
  llm: 'deepseek-v4.1-flash',
  state: 'running',
  notice: null,
  context_tokens: 41234,
  context_window: 262144,
  priority: { set: 'auto', effective: null },
  ...over,
});

type BarProps = React.ComponentProps<typeof LetibotStatusBar>;

function renderBar(props: Partial<BarProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LetibotStatusBar endpoint="letibot" model="artifacts@box1" {...props} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  mockSmallScreen.mockReturnValue(false);
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/api/letibot/status')) {
      return Promise.resolve(status());
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
});

test('a chat on another endpoint shows no bar and asks for nothing', async () => {
  renderBar({ endpoint: 'Mock', model: 'mock-chat' });
  await waitFor(() => expect(screen.queryByTestId('letibot-status-bar')).toBeNull());
  expect(mockGet).not.toHaveBeenCalled();
});

test('a chat whose composer is not on screen asks for nothing', async () => {
  renderBar({ active: false });
  await waitFor(() => expect(screen.queryByTestId('letibot-status-bar')).toBeNull());
  expect(mockGet).not.toHaveBeenCalled();
});

test('the bar reads the LLM and how much of its window the session has used', async () => {
  renderBar();
  const bar = await screen.findByTestId('letibot-status-bar');
  expect(screen.getByTestId('letibot-status-llm')).toHaveTextContent('deepseek-v4.1-flash');
  expect(screen.getByTestId('letibot-status-context')).toHaveTextContent('41k / 262k ctx');
  expect(bar).toHaveAttribute('aria-label', 'deepseek-v4.1-flash: Running');
  expect(mockGet).toHaveBeenCalledWith(
    expect.stringContaining('/api/letibot/status?endpoint=letibot&model=artifacts%40box1'),
  );
  /* 41234 of 262144 is 15.7% of the window. */
  expect(screen.getByTestId('letibot-status-progress')).toHaveAttribute('aria-valuenow', '16');
});

test('a phone writes the window without the unit', async () => {
  mockSmallScreen.mockReturnValue(true);
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.getByTestId('letibot-status-context')).toHaveTextContent('41k/262k');
});

test('the bar turns amber as the window fills and red before it overflows', async () => {
  const first = renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(document.querySelector('.bg-status-warning')).toBeNull();
  first.unmount();

  /* 210000 of 262144 is 80%. */
  mockGet.mockImplementation(() => Promise.resolve(status({ context_tokens: 210_000 })));
  const amber = renderBar();
  await waitFor(() => expect(document.querySelector('.bg-status-warning')).not.toBeNull());
  amber.unmount();

  /* 250000 of 262144 is 95%: the next turn may not fit. */
  mockGet.mockImplementation(() => Promise.resolve(status({ context_tokens: 250_000 })));
  renderBar();
  await waitFor(() => expect(document.querySelector('.bg-status-error')).not.toBeNull());
});

test('the dot says what the session is doing', async () => {
  const running = renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.getByTestId('letibot-state-dot')).toHaveClass('bg-status-success');
  running.unmount();

  mockGet.mockImplementation(() => Promise.resolve(status({ state: 'asking' })));
  renderBar();
  await waitFor(() =>
    expect(screen.getByTestId('letibot-state-dot')).toHaveClass('bg-status-warning'),
  );
});

test('a notice is shown when head-api has one to say', async () => {
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ notice: 'Context compacted at the last turn end' })),
  );
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.getByTestId('letibot-status-notice')).toHaveTextContent(
    'Context compacted at the last turn end',
  );
});

test('a notice that is not a sentence is not shown', async () => {
  mockGet.mockImplementation(() => Promise.resolve(status({ notice: { code: 'x' } })));
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.queryByTestId('letibot-status-notice')).toBeNull();
});

test('a session with no reported window shows no bar of progress', async () => {
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ context_tokens: 41234, context_window: null })),
  );
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.queryByTestId('letibot-status-progress')).toBeNull();
  expect(screen.getByTestId('letibot-status-context')).toHaveTextContent('41k');
});
