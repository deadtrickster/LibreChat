import { act, renderHook } from '@testing-library/react';
import { LETIBOT_VISIBILITY_PING_MS } from '~/data-provider/Letibot/session';
import { useLetibotVisibilityPing } from '../visibility';

const mockPing = jest.fn();

jest.mock('~/data-provider/Letibot/session', () => {
  const actual = jest.requireActual('~/data-provider/Letibot/session');
  return {
    ...actual,
    setLetibotVisibility: (payload: { visible: boolean }) => mockPing(payload),
  };
});

const SESSION = 'artifacts@box1';

/** The words the page was told to report, in order. */
const sent = (): (boolean | undefined)[] =>
  mockPing.mock.calls.map(([payload]) => (payload as { visible: boolean }).visible);

function setPageVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => state !== 'visible' });
}

const hide = () =>
  act(() => {
    setPageVisibility('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });

const show = () =>
  act(() => {
    setPageVisibility('visible');
    document.dispatchEvent(new Event('visibilitychange'));
  });

const renderChat = (endpoint: string | null = 'letibot', model: string | null = SESSION) =>
  renderHook(() => useLetibotVisibilityPing(endpoint, model));

beforeEach(() => {
  mockPing.mockReset();
  mockPing.mockResolvedValue({ visible: true });
  setPageVisibility('visible');
});

afterEach(() => {
  jest.useRealTimers();
});

test('a letibot chat says it is in sight the moment it opens', () => {
  renderChat();
  expect(mockPing).toHaveBeenCalledTimes(1);
  expect(mockPing).toHaveBeenCalledWith({ endpoint: 'letibot', model: SESSION, visible: true });
});

test('a chat opened in a background tab reports that nobody is looking', () => {
  setPageVisibility('hidden');
  renderChat();
  expect(sent()).toEqual([false]);
});

test('hiding the page reports the person left, showing it again reports their return', () => {
  renderChat();
  hide();
  expect(sent()).toEqual([true, false]);
  show();
  expect(sent()).toEqual([true, false, true]);
});

test('losing and regaining the window is the same pair of words', () => {
  renderChat();
  act(() => {
    window.dispatchEvent(new Event('blur'));
  });
  expect(sent()).toEqual([true, false]);
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(sent()).toEqual([true, false, true]);
});

test('the same word is not said twice in a row', () => {
  renderChat();
  act(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
  });
  show();
  expect(sent()).toEqual([true]);
});

test('a chat in sight says so again every minute, and keeps quiet once it is not', () => {
  jest.useFakeTimers();
  renderChat();
  act(() => {
    jest.advanceTimersByTime(LETIBOT_VISIBILITY_PING_MS);
  });
  /* The refresh is a heartbeat, not new information: it is sent although the word has not changed. */
  expect(sent()).toEqual([true, true]);

  hide();
  const afterLeave = mockPing.mock.calls.length;
  act(() => {
    jest.advanceTimersByTime(LETIBOT_VISIBILITY_PING_MS * 3);
  });
  expect(mockPing).toHaveBeenCalledTimes(afterLeave);
});

test('a chat that is not letibot reports nothing, and so does one with no session', async () => {
  renderChat('Mock', 'mock-chat').unmount();
  renderChat('letibot', '').unmount();
  renderChat(null, SESSION).unmount();
  await act(async () => {
    await Promise.resolve();
  });
  expect(mockPing).not.toHaveBeenCalled();
});

test('a report that did not land is said again at the next sign', async () => {
  mockPing.mockRejectedValueOnce(new Error('offline'));
  renderChat();
  await act(async () => {
    await Promise.resolve();
  });
  expect(mockPing).toHaveBeenCalledTimes(1);
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(sent()).toEqual([true, true]);
});

test('closing the chat stops the reports', () => {
  jest.useFakeTimers();
  const view = renderChat();
  view.unmount();
  hide();
  act(() => {
    jest.advanceTimersByTime(LETIBOT_VISIBILITY_PING_MS * 2);
  });
  expect(sent()).toEqual([true]);
});
