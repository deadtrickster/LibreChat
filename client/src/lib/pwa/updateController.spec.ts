import {
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_THROTTLE_MS,
  WAITING_RELOAD_FALLBACK_MS,
  startUpdateController,
} from './updateController';
import type { UpdateControllerOptions } from './updateController';

type Listener = (event: unknown) => void;

class FakeTarget {
  listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: unknown = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }

  count(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class FakeWorker extends FakeTarget {
  state = 'installing';
  postMessage = jest.fn();

  setState(state: string): void {
    this.state = state;
    this.dispatch('statechange');
  }
}

class FakeRegistration extends FakeTarget {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  update = jest.fn().mockResolvedValue(undefined);
}

class FakeContainer extends FakeTarget {
  controller: object | null = null;
  registration = new FakeRegistration();
  ready: Promise<unknown>;

  constructor(options: { controller?: boolean } = {}) {
    super();
    this.controller = options.controller === false ? null : {};
    this.ready = Promise.resolve(this.registration);
  }

  get update(): jest.Mock {
    return this.registration.update;
  }
}

function makeController(overrides: Partial<UpdateControllerOptions> = {}) {
  const container = (overrides.container ?? new FakeContainer()) as unknown as FakeContainer;
  const reload = jest.fn();
  const onUpdateReady = jest.fn();
  const hasDraft = jest.fn().mockReturnValue(false);
  const controller = startUpdateController({
    container: container as unknown as UpdateControllerOptions['container'],
    hasDraft,
    onUpdateReady,
    reload,
    ...overrides,
  });
  return { container, reload, onUpdateReady, hasDraft, controller };
}

/** Lets the `ready` promise chain settle. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-12-21T10:00:00Z'));
});

afterEach(() => {
  jest.useRealTimers();
});

describe('startUpdateController', () => {
  it('asks the registration for an update at once and then every 30 minutes', async () => {
    const { container } = makeController();
    await settle();
    expect(container.update).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS - 1);
    expect(container.update).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    await settle();
    expect(container.update).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS);
    await settle();
    expect(container.update).toHaveBeenCalledTimes(3);
  });

  it('checks on focus and when a hidden tab becomes visible, at most once a minute', async () => {
    const { container } = makeController();
    await settle();
    expect(container.update).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(UPDATE_CHECK_THROTTLE_MS);
    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(container.update).toHaveBeenCalledTimes(2);

    window.dispatchEvent(new Event('focus'));
    await settle();
    expect(container.update).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(UPDATE_CHECK_THROTTLE_MS);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(container.update).toHaveBeenCalledTimes(3);
  });

  it('reloads when a newer worker takes control of a page that was already controlled', async () => {
    const { container, reload } = makeController();
    await settle();

    container.dispatch('controllerchange');

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload when the first worker claims a page that had no controller', async () => {
    const container = new FakeContainer({ controller: false });
    const { reload } = makeController({
      container: container as unknown as UpdateControllerOptions['container'],
    });
    await settle();

    container.dispatch('controllerchange');

    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads when a second worker takes over a page its first worker claimed', async () => {
    const container = new FakeContainer({ controller: false });
    const { reload } = makeController({
      container: container as unknown as UpdateControllerOptions['container'],
    });
    await settle();

    /* The first visit's worker claiming the page is the page's own build. */
    container.controller = {};
    container.dispatch('controllerchange');
    expect(reload).not.toHaveBeenCalled();

    /* A later deploy taking it over is not. */
    container.controller = {};
    container.dispatch('controllerchange');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('defers the reload while the composer holds text and reports the update as ready', async () => {
    const { container, reload, onUpdateReady, hasDraft, controller } = makeController();
    await settle();
    hasDraft.mockReturnValue(true);

    container.dispatch('controllerchange');

    expect(reload).not.toHaveBeenCalled();
    expect(onUpdateReady).toHaveBeenCalledTimes(1);

    controller.flushPending();
    expect(reload).not.toHaveBeenCalled();

    hasDraft.mockReturnValue(false);
    controller.flushPending();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads once even when several update signals arrive together', async () => {
    const { container, reload, onUpdateReady } = makeController();
    await settle();

    container.dispatch('controllerchange');
    container.dispatch('controllerchange');
    window.dispatchEvent(new Event('focus'));
    jest.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS);
    await settle();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(onUpdateReady).not.toHaveBeenCalled();
  });

  it('asks a waiting worker to take over and reloads if it never does', async () => {
    const container = new FakeContainer();
    const waiting = new FakeWorker();
    waiting.state = 'installed';
    container.registration.waiting = waiting;
    const { reload } = makeController({
      container: container as unknown as UpdateControllerOptions['container'],
    });
    await settle();

    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });

    jest.advanceTimersByTime(WAITING_RELOAD_FALLBACK_MS - 1);
    expect(reload).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('asks a newly installed worker to take over when another worker still controls the page', async () => {
    const container = new FakeContainer();
    const worker = new FakeWorker();
    const { reload } = makeController({
      container: container as unknown as UpdateControllerOptions['container'],
    });
    await settle();

    container.registration.installing = worker;
    container.registration.dispatch('updatefound');
    expect(worker.postMessage).not.toHaveBeenCalled();

    container.registration.waiting = worker;
    worker.setState('installed');

    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled();
  });

  it('leaves an installing worker alone when the page is not controlled yet', async () => {
    const container = new FakeContainer({ controller: false });
    const worker = new FakeWorker();
    const { reload } = makeController({
      container: container as unknown as UpdateControllerOptions['container'],
    });
    await settle();

    container.registration.installing = worker;
    container.registration.dispatch('updatefound');
    worker.setState('installed');

    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads on request when the app itself knows the page is stale', async () => {
    const { reload, hasDraft, controller } = makeController();
    await settle();

    controller.requestUpdate();
    expect(reload).toHaveBeenCalledTimes(1);

    hasDraft.mockReturnValue(true);
    controller.requestUpdate();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('stops listening and checking after stop()', async () => {
    const { container, reload, controller } = makeController();
    await settle();
    const before = container.update.mock.calls.length;

    controller.stop();

    expect(container.count('controllerchange')).toBe(0);
    container.dispatch('controllerchange');
    window.dispatchEvent(new Event('focus'));
    jest.advanceTimersByTime(UPDATE_CHECK_INTERVAL_MS * 3);
    await settle();

    expect(reload).not.toHaveBeenCalled();
    expect(container.update.mock.calls.length).toBe(before);
  });
});
