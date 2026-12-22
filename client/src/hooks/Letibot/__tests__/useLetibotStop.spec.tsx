import { act, renderHook } from '@testing-library/react';
import { LETIBOT_STOP_GRACE_MS, useLetibotStop } from '../useLetibotStop';

const mockInterrupt = jest.fn();
const mockShowToast = jest.fn();

jest.mock('~/data-provider/Letibot/session', () => ({
  interruptLetibot: (...args: unknown[]) => mockInterrupt(...args),
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));

const SESSION = { endpoint: 'letibot', model: 'e2e-session@staging', conversationId: 'convo-1' };
const refusal = (error: string) =>
  Object.assign(new Error('Request failed with status code 404'), {
    response: { status: 404, data: { error } },
  });

const click = { preventDefault: jest.fn() } as unknown as React.MouseEvent<HTMLButtonElement>;

/** The hook as the composer uses it: the stop it wraps, and whether the turn is in flight. */
function renderStop({
  isSubmitting = true,
  ...session
}: Partial<typeof SESSION> & { isSubmitting?: boolean } = {}) {
  const stop = jest.fn();
  const view = renderHook(
    ({ submitting }: { submitting: boolean }) =>
      useLetibotStop({ ...SESSION, ...session, isSubmitting: submitting, stop }),
    { initialProps: { submitting: isSubmitting } },
  );
  return { stop, view, pressed: () => view.result.current(click) };
}

beforeEach(() => {
  jest.useFakeTimers();
  mockInterrupt.mockReset();
  mockShowToast.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

test('a letibot turn is stopped at head-api first, and the stream is left to end by itself', async () => {
  mockInterrupt.mockResolvedValue({ interrupting: true, turn_id: 'turn-1' });
  const { stop, view, pressed } = renderStop();

  let pending: void | Promise<void> | undefined;
  act(() => {
    pending = pressed();
  });
  expect(mockInterrupt).toHaveBeenCalledWith(SESSION);
  await act(async () => {
    await Promise.resolve();
  });
  expect(stop).not.toHaveBeenCalled();
  expect(pending).toBeInstanceOf(Promise);

  // head-api ends the open stream: the turn ends, and nothing is left to abort.
  act(() => {
    view.rerender({ submitting: false });
  });
  await act(async () => {
    await pending;
  });
  expect(stop).not.toHaveBeenCalled();
  expect(mockShowToast).not.toHaveBeenCalled();
});

test('a stream that does not end is aborted once the moment has passed', async () => {
  mockInterrupt.mockResolvedValue({ interrupting: true, turn_id: 'turn-1' });
  const { stop, pressed } = renderStop();

  let pending: void | Promise<void> | undefined;
  act(() => {
    pending = pressed();
  });
  await act(async () => {
    await Promise.resolve();
    jest.advanceTimersByTime(LETIBOT_STOP_GRACE_MS - 1);
  });
  expect(stop).not.toHaveBeenCalled();

  await act(async () => {
    jest.advanceTimersByTime(1);
    await pending;
  });
  expect(stop).toHaveBeenCalledTimes(1);
  expect(stop.mock.calls[0][0]).toBe(click);
});

test('a composer that goes away while it waits does not leave the abort to its timer', async () => {
  mockInterrupt.mockResolvedValue({ interrupting: true, turn_id: 'turn-1' });
  const { stop, view, pressed } = renderStop();

  let pending: void | Promise<void> | undefined;
  act(() => {
    pending = pressed();
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(stop).not.toHaveBeenCalled();

  await act(async () => {
    view.unmount();
    await pending;
  });
  expect(stop).toHaveBeenCalledTimes(1);
});

test('a turn head-api no longer runs is aborted at once', async () => {
  mockInterrupt.mockResolvedValue({ interrupting: false, turn_id: null });
  const { stop, pressed } = renderStop();

  await act(async () => {
    await pressed();
  });
  expect(stop).toHaveBeenCalledTimes(1);
});

test('a refused stop is shown and the stream is aborted all the same', async () => {
  mockInterrupt.mockRejectedValue(refusal('no such session'));
  const { stop, pressed } = renderStop();

  await act(async () => {
    await pressed();
  });
  expect(mockShowToast).toHaveBeenCalledWith({
    message: 'com_ui_letibot_stop_failed {"message":"no such session"}',
    status: 'error',
  });
  expect(stop).toHaveBeenCalledTimes(1);
});

test('an unreachable head-api reads as its own message', async () => {
  mockInterrupt.mockRejectedValue(new Error('Network Error'));
  const { pressed } = renderStop();

  await act(async () => {
    await pressed();
  });
  expect(mockShowToast).toHaveBeenCalledWith({
    message: 'com_ui_letibot_stop_failed {"message":"letibot head-api is unreachable"}',
    status: 'error',
  });
});

test('any other endpoint stops exactly as before: synchronously, head-api unasked', () => {
  const openai = renderStop({ endpoint: 'openai', model: 'gpt-4o' });
  expect(openai.pressed()).toBeUndefined();
  expect(openai.stop).toHaveBeenCalledTimes(1);
  expect(mockInterrupt).not.toHaveBeenCalled();

  const noModel = renderStop({ model: '' });
  expect(noModel.pressed()).toBeUndefined();
  expect(noModel.stop).toHaveBeenCalledTimes(1);
});
