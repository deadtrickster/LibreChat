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

  it('refreshes the reminder chips at once when a reminder rings in the chat', () => {
    mockGetQueryData.mockReturnValue([{ messageId: 'm1' } as TMessage]);
    renderHook(() => useCollabEvents('c1', true));

    act(() => {
      streams[streams.length - 1].emit('message', {
        type: 'message',
        conversationId: 'c1',
        message: {
          ...incoming,
          metadata: { assistant: { via: 'reminder', reminder: { id: 'r1', kind: 'timer' } } },
        },
      });
    });

    expect(mockInvalidateQueries).toHaveBeenCalledWith(['assistant', 'reminders']);
  });
});

describe('useCollabEvents settings and persona events', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    streams.length = 0;
  });

  it('a settings change reaches the page and the model selector without reload', () => {
    const onSettings = jest.fn();
    renderHook(() => useCollabEvents('c1', true, { onSettings }));

    act(() => {
      streams[streams.length - 1].emit('conversation_settings', {
        type: 'conversation_settings',
        conversationId: 'c1',
        settings: {
          replies: 'always',
          selection: { endpoint: 'agents', model: 'shared-model', modelLabel: 'Shared model' },
        },
        changed: ['model'],
        by: { id: 'user-2', kind: 'user', name: 'Sam' },
        systemLine: 'Sam switched the model to Shared model',
      });
    });

    expect(mockSetQueryData).toHaveBeenCalledWith(
      [QueryKeys.conversation, 'c1'],
      expect.any(Function),
    );
    const update = mockSetQueryData.mock.calls.find(
      ([key]) => Array.isArray(key) && key[0] === QueryKeys.conversation,
    )[1] as (convo: Record<string, unknown>) => Record<string, unknown>;
    expect(update({ conversationId: 'c1', model: 'old' })).toMatchObject({
      conversationId: 'c1',
      model: 'shared-model',
      modelLabel: 'Shared model',
      collabReplies: 'always',
      endpoint: 'agents',
    });
    expect(onSettings).toHaveBeenCalledWith({
      collabReplies: 'always',
      endpoint: 'agents',
      model: 'shared-model',
      modelLabel: 'Shared model',
    });
  });

  it('the system line in a settings event lands in the chat once', () => {
    const loaded = [{ messageId: 'm1' } as TMessage];
    mockGetQueryData.mockReturnValue(loaded);
    renderHook(() => useCollabEvents('c1', true));
    const event = {
      type: 'conversation_settings',
      conversationId: 'c1',
      settings: { replies: 'mentions', selection: { endpoint: 'agents', model: 'm' } },
      by: { id: 'user-1', kind: 'user', name: 'Alex' },
      message: {
        messageId: 'sys-1',
        conversationId: 'c1',
        text: 'Alex switched the model to M',
        isCreatedByUser: true,
        metadata: { collabSystem: { text: 'Alex switched the model to M' } },
      },
    };

    act(() => {
      streams[streams.length - 1].emit('conversation_settings', event);
      streams[streams.length - 1].emit('conversation_settings', event);
    });

    const messageUpdates = mockSetQueryData.mock.calls.filter(
      ([key]) => Array.isArray(key) && key[0] === QueryKeys.messages,
    );
    let list: TMessage[] = loaded;
    for (const [, updater] of messageUpdates) {
      list = (updater as (messages: TMessage[]) => TMessage[])(list);
    }
    expect(list.filter((m) => m.messageId === 'sys-1')).toHaveLength(1);
  });

  it('a persona rename updates every message of that persona in the cache', () => {
    const loaded = [
      {
        messageId: 'p1',
        sender: 'Old name',
        metadata: { personaId: 'darwin' },
      } as unknown as TMessage,
    ];
    mockGetQueryData.mockReturnValue(loaded);
    renderHook(() => useCollabEvents('c1', true));

    act(() => {
      streams[streams.length - 1].emit('persona', {
        type: 'persona',
        conversationId: 'c1',
        persona: {
          personaId: 'darwin',
          name: 'Mister Darwin Strix',
          handle: 'Darwin',
          aliases: ['Darwin'],
        },
      });
    });

    const update = mockSetQueryData.mock.calls.find(
      ([key]) => Array.isArray(key) && key[0] === QueryKeys.messages,
    )[1] as (messages: TMessage[]) => TMessage[];
    expect(update(loaded)[0]).toMatchObject({ sender: 'Mister Darwin Strix' });
  });
});
