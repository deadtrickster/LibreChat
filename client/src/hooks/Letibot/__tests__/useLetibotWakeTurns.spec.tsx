import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { useLetibotWakeTurns, withWakes, WAKE_POLL_MS } from '../useLetibotWakeTurns';

const mockRead = jest.fn();

jest.mock('~/data-provider/Letibot/wakes', () => ({
  readLetibotWakes: (...args: unknown[]) => mockRead(...args),
}));

const CONVO = 'c0ffee00-0000-4000-8000-000000000001';
const message = (messageId: string) => ({ messageId, text: messageId }) as TMessage;

function draw(client: QueryClient, endpoint = 'letibot', submitting = false) {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(({ busy }: { busy: boolean }) => useLetibotWakeTurns(CONVO, endpoint, busy), {
    wrapper,
    initialProps: { busy: submitting },
  });
}

beforeEach(() => {
  mockRead.mockReset();
});

describe('withWakes', () => {
  test('appends the replies the cache does not hold yet, in order', () => {
    const held = [message('a'), message('w1')];
    expect(withWakes(held, [message('w1'), message('w2')]).map((m) => m.messageId)).toEqual([
      'a',
      'w1',
      'w2',
    ]);
    expect(withWakes(held, [message('w1')])).toBe(held);
  });
});

describe('useLetibotWakeTurns', () => {
  test('reads on open and on focus, and appends each wake reply once', async () => {
    const client = new QueryClient();
    client.setQueryData([QueryKeys.messages, CONVO], [message('a')]);
    mockRead.mockResolvedValueOnce({ messages: [message('w1')] });
    draw(client);
    await waitFor(() =>
      expect(client.getQueryData<TMessage[]>([QueryKeys.messages, CONVO])).toHaveLength(2),
    );
    expect(mockRead).toHaveBeenCalledWith({ conversationId: CONVO });

    mockRead.mockResolvedValueOnce({ messages: [message('w1'), message('w2')] });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() =>
      expect(
        client.getQueryData<TMessage[]>([QueryKeys.messages, CONVO])?.map((m) => m.messageId),
      ).toEqual(['a', 'w1', 'w2']),
    );
  });

  test('never while a turn streams, and never for another endpoint', () => {
    const client = new QueryClient();
    draw(client, 'letibot', true);
    draw(client, 'openAI');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(mockRead).not.toHaveBeenCalled();
  });

  test('keeps asking while the chat is on screen, so a wake arrives without a reload', async () => {
    jest.useFakeTimers();
    try {
      const client = new QueryClient();
      client.setQueryData([QueryKeys.messages, CONVO], [message('a')]);
      mockRead.mockResolvedValue({ messages: [] });
      draw(client);
      await act(async () => {
        await Promise.resolve();
      });
      expect(mockRead).toHaveBeenCalledTimes(1);
      mockRead.mockResolvedValue({ messages: [message('w1')] });
      await act(async () => {
        jest.advanceTimersByTime(WAKE_POLL_MS);
        await Promise.resolve();
      });
      expect(mockRead).toHaveBeenCalledTimes(2);
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        client.getQueryData<TMessage[]>([QueryKeys.messages, CONVO])?.map((m) => m.messageId),
      ).toEqual(['a', 'w1']);
    } finally {
      jest.useRealTimers();
    }
  });

  test('looks once a streamed turn ends, for the wake that ran behind it', async () => {
    const client = new QueryClient();
    client.setQueryData([QueryKeys.messages, CONVO], [message('a')]);
    mockRead.mockResolvedValue({ messages: [] });
    const view = draw(client, 'letibot', true);
    expect(mockRead).not.toHaveBeenCalled();
    view.rerender({ busy: false });
    await waitFor(() => expect(mockRead).toHaveBeenCalledTimes(1));
  });
});

