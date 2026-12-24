import { act, renderHook } from '@testing-library/react';
import useLetibotRoomEvents from '../useLetibotRoomEvents';

type Listener = (event: MessageEvent) => void;
const streams: Array<{ emit: (event: string, data: string) => void }> = [];

jest.mock('sse.js', () => ({
  SSE: jest.fn().mockImplementation(() => {
    const listeners: Record<string, Listener> = {};
    const instance = {
      addEventListener: jest.fn((event: string, callback: Listener) => {
        listeners[event] = callback;
      }),
      stream: jest.fn(),
      close: jest.fn(),
      emit: (event: string, data: string) => listeners[event]?.({ data } as MessageEvent),
    };
    streams.push(instance);
    return instance;
  }),
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ token: 'tok' }),
}));

const MARK = {
  event: 'mark',
  room: 'host',
  seq: 4,
  pinned: { by: 'operator', ms: 5, author: 'x@box', ts: 1, text: 'decided' },
  reactions: [{ emoji: '+1', count: 2, by: ['operator', 'x@box'], mine: true }],
};

beforeEach(() => {
  jest.useFakeTimers();
  streams.length = 0;
});

afterEach(() => {
  jest.useRealTimers();
});

function follow() {
  const onEvent = jest.fn();
  const onMark = jest.fn();
  renderHook(() => useLetibotRoomEvents('letibot', true, onEvent, onMark));
  return { onEvent, onMark, stream: streams[streams.length - 1] };
}

test('a mark goes to onMark as the line state and triggers no reread', () => {
  const { onEvent, onMark, stream } = follow();
  act(() => {
    stream.emit('mark', JSON.stringify(MARK));
    jest.advanceTimersByTime(1_000);
  });
  expect(onMark).toHaveBeenCalledWith({
    room: 'host',
    seq: 4,
    pinned: MARK.pinned,
    reactions: MARK.reactions,
  });
  expect(onEvent).not.toHaveBeenCalled();
});

test('an unpin mark carries pinned null', () => {
  const { onMark, stream } = follow();
  act(() => stream.emit('mark', JSON.stringify({ ...MARK, pinned: null, reactions: [] })));
  expect(onMark).toHaveBeenCalledWith({ room: 'host', seq: 4, pinned: null, reactions: [] });
});

test('a line is still one reread per burst, and a mark that cannot be read falls back to it', () => {
  const { onEvent, onMark, stream } = follow();
  act(() => {
    stream.emit('message', '{"seq":5}');
    stream.emit('message', '{"seq":6}');
    jest.advanceTimersByTime(1_000);
  });
  expect(onEvent).toHaveBeenCalledTimes(1);
  act(() => {
    stream.emit('mark', 'not json');
    jest.advanceTimersByTime(1_000);
  });
  expect(onMark).not.toHaveBeenCalled();
  expect(onEvent).toHaveBeenCalledTimes(2);
});
