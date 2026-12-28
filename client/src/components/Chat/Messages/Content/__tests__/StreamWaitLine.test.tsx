import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { Provider as JotaiProvider, createStore } from 'jotai';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatContext, submissionStartFamily } from '@librechat/chat/react';
import { ContentTypes } from 'librechat-data-provider';
import type { LetibotProgress, TMessageContentParts } from 'librechat-data-provider';
import StreamWaitLine from '../StreamWaitLine';

const mockStatus: { progress: LetibotProgress | null } = { progress: null };

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, unknown>) =>
    values == null ? key : `${key} ${JSON.stringify(values)}`,
}));
jest.mock('~/data-provider/Letibot/session', () => ({
  letibotStatusKey: (endpoint: string, model: string) => ['letibot-status', endpoint, model],
  fetchLetibotStatus: async () => ({ progress: mockStatus.progress }),
}));
jest.mock('@librechat/client', () => ({
  Progress: (props: { value: number }) => <div data-testid="stream-wait-prefill" {...props} />,
}));

const NOW = 1_800_000_000_000;
const text = (value: string) => ({ type: ContentTypes.TEXT, text: value }) as TMessageContentParts;

function mount(turnStart: number | null) {
  const store = createStore();
  store.set(submissionStartFamily(0), turnStart);
  const client = new QueryClient();
  const chat = { conversation: { endpoint: 'letibot', model: 'tool@box' } } as never;
  const tree = (content: TMessageContentParts[]) => (
    <JotaiProvider store={store}>
      <QueryClientProvider client={client}>
        <ChatContext.Provider value={chat}>
          <StreamWaitLine index={0} content={content} />
        </ChatContext.Provider>
      </QueryClientProvider>
    </JotaiProvider>
  );
  const view = render(tree([text('')]));
  return {
    ...view,
    rerenderWith: (content: TMessageContentParts[]) => view.rerender(tree(content)),
  };
}

async function tick(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}

describe('StreamWaitLine', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    mockStatus.progress = null;
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps one element for the whole turn, empty while the reply moves', async () => {
    const view = mount(NOW - 5_000);
    const line = screen.getByTestId('stream-wait-line');
    expect(line).toBeEmptyDOMElement();
    await tick(1_500);
    expect(screen.getByTestId('stream-wait-line')).toBe(line);
    expect(line).toHaveAttribute('data-phase', 'model');
    view.rerenderWith([text('More words')]);
    expect(screen.getByTestId('stream-wait-line')).toBe(line);
    expect(line).toBeEmptyDOMElement();
  });

  it('draws the prefill bar in the row and no clock from a start before this turn', async () => {
    mockStatus.progress = {
      phase: 'prefill',
      since_ms: NOW - 375 * 60_000,
      ahead: null,
      tool: null,
      prefill: { total: 32_000, cache: 0, processed: 0, time_ms: 0, estimated: true },
    };
    mount(NOW - 49_000);
    await tick(1_500);
    await tick(1_000);
    const line = screen.getByTestId('stream-wait-line');
    expect(line).toHaveAttribute('data-phase', 'prefill');
    expect(screen.getByTestId('stream-wait-prefill')).toBeInTheDocument();
    expect(screen.queryByTestId('stream-wait-elapsed')).toBeNull();
    expect(line).not.toHaveTextContent('com_ui_wait_left');
  });

  it('counts a phase that began inside this turn', async () => {
    mockStatus.progress = {
      phase: 'tool',
      since_ms: NOW - 3_000,
      ahead: null,
      prefill: null,
      tool: { name: 'bash', label: 'Bash' },
    };
    mount(NOW - 20_000);
    await tick(1_500);
    await tick(1_000);
    expect(screen.getByTestId('stream-wait-elapsed')).toHaveTextContent(/^\d+ s$/);
  });
});
