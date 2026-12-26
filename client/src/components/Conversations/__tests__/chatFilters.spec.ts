import { createStore } from 'jotai';
import type { TConversationTag } from 'librechat-data-provider';
import {
  chatFilterCountAtom,
  chatFilterStatusAtom,
  chatFilterTagsAtom,
  chatSortAtom,
  chatsPageSizeAtom,
  DEFAULT_CHAT_SORT,
  DEFAULT_CHATS_PAGE_SIZE,
  resetChatFiltersAtom,
  selectableBookmarks,
  showProjectChatsAtom,
} from '../chatFilters';

describe('chatFilterCountAtom', () => {
  it('counts nothing while every property is at its default', () => {
    expect(createStore().get(chatFilterCountAtom)).toBe(0);
  });

  it('counts bookmarks once, however many are selected', () => {
    const store = createStore();
    store.set(chatFilterTagsAtom, ['work', 'travel', 'ideas']);
    expect(store.get(chatFilterCountAtom)).toBe(1);
  });

  it('adds the archived view to the bookmark group', () => {
    const store = createStore();
    store.set(chatFilterTagsAtom, ['work', 'travel']);
    store.set(chatFilterStatusAtom, 'archived');
    expect(store.get(chatFilterCountAtom)).toBe(2);
  });
});

describe('chatSortAtom', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('orders by most recent activity by default', () => {
    expect(DEFAULT_CHAT_SORT).toEqual({ field: 'updatedAt', direction: 'desc' });
    expect(createStore().get(chatSortAtom)).toEqual(DEFAULT_CHAT_SORT);
  });

  it('keeps a chosen importance direction', () => {
    const store = createStore();
    store.set(chatSortAtom, { field: 'importance', direction: 'asc' });
    expect(store.get(chatSortAtom)).toEqual({ field: 'importance', direction: 'asc' });
    expect(store.get(chatFilterCountAtom)).toBe(1);
  });

  it('resets to the default order when filters are reset', () => {
    const store = createStore();
    store.set(chatSortAtom, { field: 'title', direction: 'asc' });
    store.set(resetChatFiltersAtom);
    expect(store.get(chatSortAtom)).toEqual(DEFAULT_CHAT_SORT);
  });
});

describe('chatsPageSizeAtom', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('bounds the sidebar list to 30 chats by default', () => {
    expect(DEFAULT_CHATS_PAGE_SIZE).toBe(30);
    expect(createStore().get(chatsPageSizeAtom)).toBe(30);
  });

  it('accepts the offered page sizes and falls back for anything else', () => {
    const store = createStore();
    store.set(chatsPageSizeAtom, 50);
    expect(store.get(chatsPageSizeAtom)).toBe(50);
    store.set(chatsPageSizeAtom, 17);
    expect(store.get(chatsPageSizeAtom)).toBe(30);
  });
});

describe('showProjectChatsAtom', () => {
  afterEach(() => {
    localStorage.clear();
  });

  it('keeps project chats out of Chats by default', () => {
    expect(createStore().get(showProjectChatsAtom)).toBe(false);
  });

  it('counts listing them as one change the menu badge and Reset own', () => {
    const store = createStore();
    store.set(showProjectChatsAtom, true);
    expect(store.get(chatFilterCountAtom)).toBe(1);

    store.set(resetChatFiltersAtom);
    expect(store.get(showProjectChatsAtom)).toBe(false);
    expect(store.get(chatFilterCountAtom)).toBe(0);
  });

  /** Storage is read once, when the module loads, which is what a new visit does. */
  const onNextVisit = (stored: unknown): boolean => {
    localStorage.setItem('chatListShowProjectChats', JSON.stringify(stored));
    let value: boolean | undefined;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const filters = require('../chatFilters') as typeof import('../chatFilters');
      value = createStore().get(filters.showProjectChatsAtom);
    });
    return value as boolean;
  };

  it('keeps the choice to list them across visits', () => {
    expect(onNextVisit(true)).toBe(true);
  });

  it('reads a stored value that is not a boolean as the default', () => {
    expect(onNextVisit('yes')).toBe(false);
  });
});

describe('selectableBookmarks', () => {
  const tag = (name: string, count: number): TConversationTag => ({
    _id: name,
    user: 'user',
    tag: name,
    count,
    position: 0,
    createdAt: '',
    updatedAt: '',
  });

  it('offers the bookmarks some chat carries', () => {
    const choices = selectableBookmarks([tag('work', 2), tag('unused', 0)], []);
    expect(choices.map((choice) => choice.tag)).toEqual(['work']);
  });

  it('keeps a selected bookmark no chat carries any more', () => {
    const choices = selectableBookmarks([tag('work', 2), tag('unused', 0)], ['unused']);
    expect(choices.map((choice) => choice.tag)).toEqual(['work', 'unused']);
  });

  it('keeps a selected bookmark that was deleted', () => {
    expect(selectableBookmarks([tag('work', 2)], ['gone'])).toEqual([
      tag('work', 2),
      { tag: 'gone', count: 0 },
    ]);
  });
});
