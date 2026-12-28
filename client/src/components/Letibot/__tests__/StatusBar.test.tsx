import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LetibotContext, LetibotStatusResponse } from 'librechat-data-provider';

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

import LetibotStatusBar, { LetibotStatusNotice, formatTurnTime } from '../StatusBar';

const ctx = (over: Partial<LetibotContext> = {}): LetibotContext => ({
  resident: 0,
  window: 0,
  cached_pct: 0,
  ...over,
});

const status = (over: Partial<LetibotStatusResponse> = {}): LetibotStatusResponse => ({
  model: 'artifacts@box1',
  llm: 'deepseek-v4.1-flash',
  state: 'running',
  notice: null,
  mode: '',
  ctx: ctx({ resident: 41234, window: 262144 }),
  turn_id: null,
  priority: { set: 'auto', effective: null },
  ...over,
});

type BarProps = React.ComponentProps<typeof LetibotStatusBar>;

function renderNotice() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LetibotStatusNotice endpoint="letibot" model="artifacts@box1" />
    </QueryClientProvider>,
  );
}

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
  /* 41234 of 262144 is 15.7% of the window; the composer's ring draws it, the row says it. */
  expect(screen.getByTestId('letibot-status-context')).toHaveAttribute('title', '16%');
  expect(screen.queryByTestId('letibot-status-progress')).toBeNull();
});

test('the row keeps the TUI order, so the tail is what a narrow header deletes', async () => {
  mockGet.mockImplementation(() =>
    Promise.resolve(
      status({
        ctx: ctx({ resident: 41234, window: 262144, cached_pct: 92 }),
        last_turn: { tok_per_s: 45.4, duration_ms: 12_300, out_tokens: 1234 },
      }),
    ),
  );
  renderBar();
  const bar = await screen.findByTestId('letibot-status-bar');
  const order = Array.from(bar.querySelectorAll('[data-testid^="letibot-status-"]')).map((el) =>
    el.getAttribute('data-testid'),
  );
  expect(order).toEqual([
    'letibot-status-llm',
    'letibot-status-context',
    'letibot-status-cached',
    'letibot-status-rate',
    'letibot-status-time',
    'letibot-status-out',
  ]);
  expect(bar).toHaveTextContent('45 tok/s');
  expect(bar).toHaveTextContent('12.3s');
  expect(bar).toHaveTextContent('1k out');
  /* One fixed line: what does not fit wraps into the clipped second line and is not seen. */
  expect(bar).toHaveClass('h-6', 'flex-wrap', 'overflow-hidden');
});

test('a head-api that reports no last turn draws no tail for it', async () => {
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.queryByTestId('letibot-status-rate')).toBeNull();
  expect(screen.queryByTestId('letibot-status-time')).toBeNull();
  expect(screen.queryByTestId('letibot-status-out')).toBeNull();
});

test('the wide header leaves the model to its chip', async () => {
  renderBar({ hideModel: true });
  await screen.findByTestId('letibot-status-bar');
  expect(screen.queryByTestId('letibot-status-llm')).toBeNull();
  expect(screen.getByTestId('letibot-status-context')).toHaveTextContent('41k / 262k ctx');
});

test('a wall time reads in seconds, then minutes', () => {
  expect(formatTurnTime(12_300)).toBe('12.3s');
  expect(formatTurnTime(125_000)).toBe('2m05s');
});

test('a phone writes the window without the unit', async () => {
  mockSmallScreen.mockReturnValue(true);
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.getByTestId('letibot-status-context')).toHaveTextContent('41k/262k');
});

test('the context turns amber as the window fills and red before it overflows', async () => {
  const first = renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.getByTestId('letibot-status-context')).not.toHaveClass('text-status-warning');
  first.unmount();

  /* 210000 of 262144 is 80%. */
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ ctx: ctx({ resident: 210_000, window: 262_144 }) })),
  );
  const amber = renderBar();
  await waitFor(() =>
    expect(screen.getByTestId('letibot-status-context')).toHaveClass('text-status-warning'),
  );
  amber.unmount();

  /* 250000 of 262144 is 95%: the next turn may not fit. */
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ ctx: ctx({ resident: 250_000, window: 262_144 }) })),
  );
  renderBar();
  await waitFor(() =>
    expect(screen.getByTestId('letibot-status-context')).toHaveClass('text-status-error'),
  );
});

test('a session that was never measured shows no share and no cache figure', async () => {
  /* head-api answers zero for a session that never ran a turn; `0% cached` would be a claim, and
   * so would `0 / 0 ctx`: an unmeasured session is not an empty conversation. */
  mockGet.mockImplementation(() => Promise.resolve(status({ state: 'idle', llm: '', ctx: ctx() })));
  const { container } = renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.queryByTestId('letibot-status-progress')).toBeNull();
  expect(screen.queryByTestId('letibot-status-cached')).toBeNull();
  expect(screen.queryByTestId('letibot-status-context')).toBeNull();
  expect(container.textContent).not.toContain('0 / 0');
});

test('the cache figure says what share of the window came back already known', async () => {
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ ctx: ctx({ resident: 41234, window: 262144, cached_pct: 92 }) })),
  );
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.getByTestId('letibot-status-cached')).toHaveTextContent('92% cached');
});

test('a stored session with no daemon behind it is said, and its dot is a ring', async () => {
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ state: 'stopped', llm: '', ctx: ctx() })),
  );
  renderBar();
  const bar = await screen.findByTestId('letibot-status-bar');
  expect(bar).toHaveAttribute('aria-label', ': Stopped');
  expect(screen.getByTestId('letibot-state-dot')).toHaveClass('bg-transparent');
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
  renderNotice();
  expect(await screen.findByTestId('letibot-status-notice')).toHaveTextContent(
    'Context compacted at the last turn end',
  );
});

test('a notice that arrives as a row is read from its sentence', async () => {
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ notice: { text: 'The model asked to run a command', kind: 'card' } })),
  );
  renderNotice();
  expect(await screen.findByTestId('letibot-status-notice')).toHaveTextContent(
    'The model asked to run a command',
  );
});

test('a notice that is not a sentence is not shown', async () => {
  mockGet.mockImplementation(() => Promise.resolve(status({ notice: { code: 'x' } })));
  renderNotice();
  await waitFor(() => expect(mockGet).toHaveBeenCalled());
  expect(screen.queryByTestId('letibot-status-notice')).toBeNull();
});

test('the header row does not repeat a notice: it keeps its line above the prompt', async () => {
  mockGet.mockImplementation(() => Promise.resolve(status({ notice: 'Context compacted' })));
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.queryByTestId('letibot-status-notice')).toBeNull();
});

test('a session with no reported window shows the bare count', async () => {
  mockGet.mockImplementation(() => Promise.resolve(status({ ctx: ctx({ resident: 41234 }) })));
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.queryByTestId('letibot-status-progress')).toBeNull();
  expect(screen.getByTestId('letibot-status-context')).toHaveTextContent('41k');
});
