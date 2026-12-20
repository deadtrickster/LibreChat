import { QueryKeys } from 'librechat-data-provider';
import { renderHook, act } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';
import useCollabEvents from '../useCollabEvents';

type Listener = (event: MessageEvent) => void;
const streams: Array<{ emit: (event: string, data: unknown) => void }> = [];

jest.mock('sse.js', () => ({
  SSE: jest.fn().mockImplementation(() => {
    const listeners: Record<string, Listener> = {};
    const instance = {
      addEventListener: jest.fn((event: string, callback: Listener) => {
        listeners[event] = callback;
      }),
      stream: jest.fn(),
      close: jest.fn(),
      emit: (event: string, data: unknown) =>
        listeners[event]?.({ data: JSON.stringify(data) } as MessageEvent),
    };
    streams.push(instance);
    return instance;
  }),
}));

const mockGetQueryData = jest.fn();
const mockSetQueryData = jest.fn();
const mockInvalidateQueries = jest.fn();

jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    getQueryData: mockGetQueryData,
    setQueryData: mockSetQueryData,
    invalidateQueries: mockInvalidateQueries,
  }),
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ token: 'tok', user: { id: 'owner' } }),
}));

const keys = [QueryKeys.messages, 'c1'] as const;
const incoming = { messageId: 'm2', text: 'from the member', conversationId: 'c1' } as TMessage;

describe('useCollabEvents message events', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    streams.length = 0;
  });

  it('inserts a message another participant saved into the loaded history', () => {
    const loaded = [{ messageId: 'm1' } as TMessage];
    mockGetQueryData.mockReturnValue(loaded);
    renderHook(() => useCollabEvents('c1', true));

    act(() => {
      streams[streams.length - 1].emit('message', {
        type: 'message',
        conversationId: 'c1',
        message: incoming,
      });
    });

    expect(mockInvalidateQueries).not.toHaveBeenCalled();
    expect(mockSetQueryData).toHaveBeenCalledWith(keys, expect.any(Function));
    const update = mockSetQueryData.mock.calls[0][1] as (list: TMessage[]) => TMessage[];
    expect(update(loaded).map((m) => m.messageId)).toEqual(['m1', 'm2']);
  });

  it('refetches a history that is not loaded rather than seeding it with one row', () => {
    mockGetQueryData.mockReturnValue(undefined);
    renderHook(() => useCollabEvents('c1', true));

    act(() => {
      streams[streams.length - 1].emit('message', {
        type: 'message',
        conversationId: 'c1',
        message: incoming,
      });
    });

    expect(mockInvalidateQueries).toHaveBeenCalledWith(keys);
    expect(mockSetQueryData).not.toHaveBeenCalled();
  });
});
