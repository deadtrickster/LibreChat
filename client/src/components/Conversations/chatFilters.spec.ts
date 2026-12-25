import { createStore } from 'jotai';
import {
  CHAT_SORT_STORAGE_KEY,
  DEFAULT_CHAT_SORT,
  chatFilterStatusAtom,
  chatSortAtom,
  readLegacyChatSort,
  setChatFilterStatusAtom,
} from './chatFilters';

describe('chat filter status changes', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('normalizes a malformed persisted sort before switching status', () => {
    localStorage.setItem(CHAT_SORT_STORAGE_KEY, 'null');
    const store = createStore();

    expect(() => store.set(setChatFilterStatusAtom, 'archived')).not.toThrow();
    expect(store.get(chatFilterStatusAtom)).toBe('archived');
    expect(store.get(chatSortAtom)).toEqual(DEFAULT_CHAT_SORT);
  });

  it('carries a chosen order over from the old key, but not the old importance default', () => {
    localStorage.setItem('chatListSort', JSON.stringify({ field: 'title', direction: 'asc' }));
    expect(readLegacyChatSort()).toEqual({ field: 'title', direction: 'asc' });
    localStorage.setItem(
      'chatListSort',
      JSON.stringify({ field: 'importance', direction: 'desc' }),
    );
    expect(readLegacyChatSort()).toEqual(DEFAULT_CHAT_SORT);
    localStorage.setItem('chatListSort', '{bad');
    expect(readLegacyChatSort()).toEqual(DEFAULT_CHAT_SORT);
  });
});
