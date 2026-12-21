/**
 * Keeps an open page on the deployed build: asks the service worker for a new one on a timer and
 * on focus, follows the takeover, and reloads — unless the composer holds unsent text, in which
 * case the caller is told an update is ready and the reload waits for the draft to be sent.
 */

/** How often an installed PWA that just sits there asks for a newer deploy. */
export const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
/** A focus burst (tab switching, window activation) asks at most this often. */
export const UPDATE_CHECK_THROTTLE_MS = 60 * 1000;
/** A waiting worker that does not take over on its own still gets the page reloaded onto the new
 *  shell, which is served fresh and loads the new build's chunks from the network. */
export const WAITING_RELOAD_FALLBACK_MS = 2000;

const SKIP_WAITING = { type: 'SKIP_WAITING' };

/** The parts of `ServiceWorker`/`ServiceWorkerRegistration` this module reads. */
export interface WorkerLike extends EventTarget {
  state: string;
  postMessage: (message: unknown) => void;
}

export interface RegistrationLike extends EventTarget {
  waiting: WorkerLike | null;
  installing: WorkerLike | null;
  update: () => Promise<unknown>;
}

export interface ContainerLike extends EventTarget {
  controller: unknown | null;
  ready: Promise<RegistrationLike>;
}

export interface UpdateControllerOptions {
  container: ContainerLike;
  /** True while the composer holds text the user has not sent yet. */
  hasDraft: () => boolean;
  /** The reload is deferred: say so, once, in the app's own UI. */
  onUpdateReady: () => void;
  reload: () => void;
  now?: () => number;
  intervalMs?: number;
  throttleMs?: number;
  waitingFallbackMs?: number;
}

export interface UpdateController {
  /** Reload now, or defer until the draft is sent. Also the entry point for an update the app
   *  knows about without the worker (the server reports a build the page is not running). */
  requestUpdate: () => void;
  /** Called when the composer empties: performs a reload that was deferred for a draft. */
  flushPending: () => void;
  stop: () => void;
}

export function startUpdateController({
  container,
  hasDraft,
  onUpdateReady,
  reload,
  now = Date.now,
  intervalMs = UPDATE_CHECK_INTERVAL_MS,
  throttleMs = UPDATE_CHECK_THROTTLE_MS,
  waitingFallbackMs = WAITING_RELOAD_FALLBACK_MS,
}: UpdateControllerOptions): UpdateController {
  /* A page that had no worker at load is claimed by the build it is already running: that first
   * controllerchange is not an update and must not reload it. The NEXT one is a takeover. */
  let seenController = container.controller != null;

  let stopped = false;
  let reloading = false;
  let pending = false;
  /** When a focus or visibility trigger last asked; the load-time check does not count, so
   *  coming back to a tab that was opened a moment ago still asks for the new deploy. */
  let lastCheck = 0;
  let registration: RegistrationLike | null = null;
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let fallbackId: ReturnType<typeof setTimeout> | null = null;
  let watchedWorker: WorkerLike | null = null;

  const finish = () => {
    if (stopped || reloading) {
      return;
    }
    if (hasDraft()) {
      if (!pending) {
        pending = true;
        onUpdateReady();
      }
      return;
    }
    reloading = true;
    reload();
  };

  const flushPending = () => {
    if (stopped || reloading || !pending || hasDraft()) {
      return;
    }
    reloading = true;
    reload();
  };

  const clearWaitingFallback = () => {
    if (fallbackId !== null) {
      clearTimeout(fallbackId);
      fallbackId = null;
    }
  };

  const nudge = (worker: WorkerLike | null, withFallback: boolean) => {
    if (!worker) {
      return;
    }
    try {
      worker.postMessage(SKIP_WAITING);
    } catch {
      /* a worker that is already activating refuses the message; the takeover still happens */
    }
    if (withFallback && fallbackId === null) {
      fallbackId = setTimeout(() => {
        fallbackId = null;
        finish();
      }, waitingFallbackMs);
    }
  };

  const onWorkerStateChange = (worker: WorkerLike) => {
    if (worker.state !== 'installed' || container.controller == null) {
      return;
    }
    /* Another worker still controls this page, so this one would sit in `waiting` until every
     * tab closes unless it is told to take over. */
    nudge(worker, false);
  };

  const watchWorker = (worker: WorkerLike | null) => {
    if (!worker || worker === watchedWorker) {
      return;
    }
    watchedWorker = worker;
    worker.addEventListener('statechange', () => onWorkerStateChange(worker));
    if (worker.state === 'installed') {
      onWorkerStateChange(worker);
    }
  };

  const checkForUpdate = () => {
    if (stopped || !registration) {
      return;
    }
    if (registration.waiting) {
      /* A newer build installed but never took over — an earlier shell without skipWaiting, or
       * an activation still pending. Ask it to, and reload anyway if it cannot. */
      nudge(registration.waiting, true);
    }
    if (registration.installing) {
      watchWorker(registration.installing);
    }
    try {
      const result = registration.update();
      if (result && typeof result.catch === 'function') {
        result.catch(() => undefined);
      }
    } catch {
      /* offline, or the registration was removed: the next trigger tries again */
    }
  };

  const checkSoon = () => {
    if (stopped || now() - lastCheck < throttleMs) {
      return;
    }
    lastCheck = now();
    checkForUpdate();
  };

  const onFocus = () => checkSoon();
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      checkSoon();
    }
  };
  const onControllerChange = () => {
    if (!seenController) {
      seenController = true;
      return;
    }
    clearWaitingFallback();
    finish();
  };

  container.addEventListener('controllerchange', onControllerChange);
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onFocus);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  void container.ready.then(
    (reg) => {
      if (stopped) {
        return;
      }
      registration = reg;
      reg.addEventListener('updatefound', () => watchWorker(reg.installing));
      watchWorker(reg.installing);
      if (reg.waiting) {
        nudge(reg.waiting, container.controller != null);
      }
      checkForUpdate();
      intervalId = setInterval(checkForUpdate, intervalMs);
    },
    () => undefined,
  );

  return {
    requestUpdate: () => finish(),
    flushPending,
    stop: () => {
      if (stopped) {
        return;
      }
      stopped = true;
      clearWaitingFallback();
      if (intervalId !== null) {
        clearInterval(intervalId);
        intervalId = null;
      }
      container.removeEventListener('controllerchange', onControllerChange);
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    },
  };
}
