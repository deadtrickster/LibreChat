/**
 * The worker's heal on activation: a worker that replaces an older one reloads pages that cannot
 * answer its ping, without holding its activation on that reload. A first install reloads nothing.
 */
type Installer = { installHealHandlers: (scope: unknown) => void };

/* Plain script on purpose: workbox `importScripts` loads it into the worker. */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { installHealHandlers } = require('../../../sw/heal.js') as Installer;

type Listener = (event: Record<string, unknown>) => void;

function fakeScope(previous: unknown, answers: boolean) {
  const listeners: Record<string, Listener> = {};
  const navigate = jest.fn(() => new Promise(() => undefined));
  const client = {
    id: 'page-1',
    url: 'http://localhost:3080/c/new',
    frameType: 'top-level',
    navigate,
    postMessage: jest.fn(() => {
      if (answers) {
        listeners.message({ data: { type: 'LC_SW_PONG' }, source: { id: 'page-1' } });
      }
    }),
  };
  const scope = {
    addEventListener: (type: string, fn: Listener) => {
      listeners[type] = fn;
    },
    registration: { active: previous },
    clients: {
      claim: jest.fn(async () => undefined),
      matchAll: jest.fn(async () => [client]),
    },
  };
  installHealHandlers(scope);
  return { scope, listeners, client, navigate };
}

async function installThenActivate(listeners: Record<string, Listener>) {
  listeners.install({ waitUntil: () => undefined });
  let activation: Promise<unknown> | null = null;
  listeners.activate({
    waitUntil: (promise: Promise<unknown>) => {
      activation = promise;
    },
  });
  await jest.advanceTimersByTimeAsync(2000);
  return activation;
}

describe('service worker heal on activation', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('claims but pings and reloads nothing on a first install', async () => {
    const { scope, client, navigate, listeners } = fakeScope(null, false);
    await expect(installThenActivate(listeners)).resolves.toBeDefined();
    expect(scope.clients.claim).toHaveBeenCalled();
    expect(client.postMessage).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('reloads a page of the replaced build that cannot answer, and activation does not wait for it', async () => {
    const { navigate, listeners } = fakeScope({ state: 'activated' }, false);
    const activation = await installThenActivate(listeners);
    let settled = false;
    void Promise.resolve(activation).then(() => {
      settled = true;
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    expect(navigate).toHaveBeenCalledWith('http://localhost:3080/c/new');
  });

  it('leaves a page that answers the ping alone', async () => {
    const { navigate, listeners } = fakeScope({ state: 'activated' }, true);
    await installThenActivate(listeners);
    expect(navigate).not.toHaveBeenCalled();
  });
});

export {};
