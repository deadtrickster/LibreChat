import { useEffect, useSyncExternalStore } from 'react';
import { shareFile, shareJob, shareUrl } from './api';
import type { ShareJob } from './api';

/**
 * Shares wait here until the library has them: a share made offline or while the server is away
 * stays queued in IndexedDB and goes out on the next `online` event or visit. Its client id makes
 * a resend the same job, so a share that did arrive is never ingested twice.
 */
export type QueuedShare = {
  id: string;
  kind: 'url' | 'file';
  url?: string;
  filename?: string;
  blob?: Blob;
  added: number;
  /** queued: not sent yet. Otherwise the library's job state. */
  status: string;
  summary?: string;
  job?: string;
  chunks?: number;
  error?: string;
};

const DB = 'letichat-library';
const STORE = 'shares';
const KEEP = 20;
const FINAL = new Set(['searchable', 'failed']);

let items: QueuedShare[] = [];
let loaded = false;
let flushing = false;
const listeners = new Set<() => void>();
const emit = () => {
  items = [...items];
  listeners.forEach((l) => l());
};

function idb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function persist(op: (s: IDBObjectStore) => void) {
  const db = await idb();
  if (!db) {
    return;
  }
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    op(tx.objectStore(STORE));
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

async function load() {
  if (loaded) {
    return;
  }
  loaded = true;
  const db = await idb();
  if (!db) {
    return;
  }
  const all = await new Promise<QueuedShare[]>((resolve) => {
    const req = db.transaction(STORE).objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result as QueuedShare[]);
    req.onerror = () => resolve([]);
  });
  db.close();
  const have = new Set(items.map((i) => i.id));
  items = [...items, ...all.filter((i) => !have.has(i.id))].sort((a, b) => b.added - a.added);
  emit();
}

function save(item: QueuedShare) {
  const { blob, ...rest } = item;
  /* The file is needed only until the library has it. */
  return persist((s) => s.put(item.job ? rest : { ...rest, blob }));
}

function update(id: string, patch: Partial<QueuedShare>) {
  const at = items.findIndex((i) => i.id === id);
  if (at < 0) {
    return;
  }
  items[at] = { ...items[at], ...patch };
  if (patch.job) {
    delete items[at].blob;
  }
  emit();
  void save(items[at]);
}

const fromJob = (j: ShareJob): Partial<QueuedShare> => ({
  job: j.job,
  status: j.status,
  summary: j.summary,
  chunks: j.chunks,
  error: j.error,
});

/** Offline, a refused gateway or a server that is away: keep it queued. Anything else is final. */
const transient = (e: unknown) => {
  const status =
    (e as { status?: number; response?: { status?: number } })?.status ??
    (e as { response?: { status?: number } })?.response?.status;
  return status == null || status === 502 || status === 503 || status === 504 || status === 429;
};

export async function flushShares() {
  if (flushing) {
    return;
  }
  flushing = true;
  try {
    await load();
    for (const item of items.filter((i) => !FINAL.has(i.status))) {
      try {
        if (!item.job) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            continue;
          }
          const j =
            item.kind === 'url'
              ? await shareUrl(item.url ?? '', item.id)
              : await shareFile(item.blob as Blob, item.filename ?? 'file', item.id);
          update(item.id, fromJob(j));
        } else {
          update(item.id, fromJob(await shareJob(item.job)));
        }
      } catch (e) {
        if (!transient(e)) {
          update(item.id, { status: 'failed', error: (e as Error)?.message ?? 'refused' });
        }
      }
    }
    for (const old of items.slice(KEEP)) {
      void persist((s) => s.delete(old.id));
    }
    items = items.slice(0, KEEP);
    emit();
  } finally {
    flushing = false;
  }
}

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export async function enqueueShare(share: { url?: string; file?: File }) {
  const item: QueuedShare = share.file
    ? {
        id: newId(),
        kind: 'file',
        filename: share.file.name,
        blob: share.file,
        added: Date.now(),
        status: 'queued',
      }
    : { id: newId(), kind: 'url', url: share.url, added: Date.now(), status: 'queued' };
  items = [item, ...items];
  emit();
  await save(item);
  await flushShares();
  return item.id;
}

/** Off this device's list; the library keeps what it already has. */
export async function removeShare(id: string) {
  items = items.filter((i) => i.id !== id);
  emit();
  await persist((s) => s.delete(id));
}

/** Whether a failed share can go again: a link always, a file while its bytes are still here. */
export const canRetry = (s: QueuedShare) =>
  s.status === 'failed' && (s.kind === 'url' ? !!s.url : !!s.blob);

/**
 * A failed share goes again as a new share: its old client id names the failed job, which the
 * library would hand back as it is.
 */
export async function retryShare(id: string) {
  const old = items.find((i) => i.id === id);
  if (!old || !canRetry(old)) {
    return null;
  }
  await removeShare(id);
  if (old.kind === 'url') {
    return enqueueShare({ url: old.url });
  }
  const file = new File([old.blob as Blob], old.filename ?? 'file', {
    type: (old.blob as Blob).type,
  });
  return enqueueShare({ file });
}

export const pendingShares = () => items.filter((i) => !FINAL.has(i.status)).length;

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const snapshot = () => items;

/** The share list, flushed on mount, on `online`, and every few seconds while one is in flight. */
export function useShareQueue() {
  const list = useSyncExternalStore(subscribe, snapshot, snapshot);
  const busy = list.some((i) => !FINAL.has(i.status));
  useEffect(() => {
    void flushShares();
    const onOnline = () => void flushShares();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);
  useEffect(() => {
    if (!busy) {
      return;
    }
    const t = window.setInterval(() => void flushShares(), 2500);
    return () => window.clearInterval(t);
  }, [busy]);
  return list;
}

/** Test seam: forget everything in memory. */
export function __resetShareQueue() {
  items = [];
  loaded = false;
  flushing = false;
}
