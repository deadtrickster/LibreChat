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

import LetibotStatusBar, { LetibotStatusNotice, fitFacts } from '../StatusBar';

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
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ ctx: ctx({ resident: 210_000, window: 262_144 }) })),
  );
  const amber = renderBar();
  await waitFor(() => expect(document.querySelector('.bg-status-warning')).not.toBeNull());
  amber.unmount();

  /* 250000 of 262144 is 95%: the next turn may not fit. */
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ ctx: ctx({ resident: 250_000, window: 262_144 }) })),
  );
  renderBar();
  await waitFor(() => expect(document.querySelector('.bg-status-error')).not.toBeNull());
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

test('a phone has no room for the cache figure', async () => {
  mockSmallScreen.mockReturnValue(true);
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ ctx: ctx({ resident: 41234, window: 262144, cached_pct: 92 }) })),
  );
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.queryByTestId('letibot-status-cached')).toBeNull();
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
  await screen.findByTestId('letibot-status-notice-row');
  expect(screen.getByTestId('letibot-status-notice')).toHaveTextContent(
    'Context compacted at the last turn end',
  );
});

test('a notice that arrives as a row is read from its sentence', async () => {
  mockGet.mockImplementation(() =>
    Promise.resolve(status({ notice: { text: 'The model asked to run a command', kind: 'card' } })),
  );
  renderNotice();
  await screen.findByTestId('letibot-status-notice-row');
  expect(screen.getByTestId('letibot-status-notice')).toHaveTextContent(
    'The model asked to run a command',
  );
});

test('a notice that is not a sentence is not shown', async () => {
  mockGet.mockImplementation(() => Promise.resolve(status({ notice: { code: 'x' } })));
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.queryByTestId('letibot-status-notice')).toBeNull();
});

test('a session with no reported window shows no bar of progress', async () => {
  mockGet.mockImplementation(() => Promise.resolve(status({ ctx: ctx({ resident: 41234 }) })));
  renderBar();
  await screen.findByTestId('letibot-status-bar');
  expect(screen.queryByTestId('letibot-status-progress')).toBeNull();
  expect(screen.getByTestId('letibot-status-context')).toHaveTextContent('41k');
});

test('the line gives way in order: cache share, bar, the unit, the context, then the title', () => {
  const widths = { model: 150, ctx: 70, ctxLong: 30, cached: 80, bar: 64, title: 120 };
  const all = 150 + 70 + 30 + 80 + 64 + 120 + 8 * 4;
  expect([...fitFacts(widths, all, 8)].sort()).toEqual([
    'bar',
    'cached',
    'ctx',
    'ctxLong',
    'title',
  ]);
  expect([...fitFacts(widths, all - 1, 8)].sort()).toEqual(['bar', 'ctx', 'ctxLong', 'title']);
  expect([...fitFacts(widths, 150 + 70 + 30 + 120 + 24, 8)].sort()).toEqual([
    'ctx',
    'ctxLong',
    'title',
  ]);
  expect([...fitFacts(widths, 150 + 70 + 120 + 16, 8)].sort()).toEqual(['ctx', 'title']);
  expect([...fitFacts(widths, 150 + 120 + 8, 8)]).toEqual(['title']);
  expect([...fitFacts(widths, 100, 8)]).toEqual([]);
});

test('a title that gives way leaves its room to the context it outranked', () => {
  /* The context alone fits; the title beside it does not. */
  const widths = { model: 8, ctx: 55, ctxLong: 30, cached: 80, bar: 64, title: 120 };
  expect([...fitFacts(widths, 130, 8)].sort()).toEqual(['ctx', 'ctxLong']);
});

test('an unmeasured line keeps every piece, and a chat with no title has no title piece', () => {
  const shown = fitFacts({ model: 150, ctx: 100 }, 0, 8);
  expect(shown.has('ctx')).toBe(true);
  expect(shown.has('title')).toBe(false);
});
