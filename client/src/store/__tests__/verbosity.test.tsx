import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { Provider, createStore } from 'jotai';
import { profileSet, withSwitch } from '@librechat/chat';
import {
  verbosityByChatAtom,
  verbosityDefaultAtom,
  useVerbosityControl,
  useVerbosityOf,
} from '~/store/verbosity';

function wrapperFor(store: ReturnType<typeof createStore>) {
  return ({ children }: { children: React.ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
}

beforeEach(() => localStorage.clear());

describe('verbosity', () => {
  it("starts at normal, the TUI's own start", () => {
    const store = createStore();
    const { result } = renderHook(() => useVerbosityOf('c-1'), { wrapper: wrapperFor(store) });
    expect(result.current).toEqual(profileSet('normal'));
  });

  it("keeps a saved chat's set to that chat", () => {
    const store = createStore();
    const { result } = renderHook(
      () => ({ one: useVerbosityControl('c-1'), two: useVerbosityOf('c-2') }),
      { wrapper: wrapperFor(store) },
    );
    act(() => result.current.one.setVisibility(profileSet('read-edits')));
    expect(result.current.one.visibility).toEqual(profileSet('read-edits'));
    expect(result.current.two).toEqual(profileSet('normal'));
    expect(store.get(verbosityByChatAtom)).toEqual({ 'c-1': 'read-edits' });
  });

  it('stores a custom set by the name the TUI writes', () => {
    const store = createStore();
    const { result } = renderHook(() => useVerbosityControl('c-1'), {
      wrapper: wrapperFor(store),
    });
    act(() => result.current.setVisibility(withSwitch(profileSet('normal'), 'tools', 'open')));
    expect(store.get(verbosityByChatAtom)).toEqual({ 'c-1': 'custom tools=open' });
    expect(result.current.visibility.tools).toBe('open');
  });

  it('drops the entry when a chat goes back to the default', () => {
    const store = createStore();
    const { result } = renderHook(() => useVerbosityControl('c-1'), {
      wrapper: wrapperFor(store),
    });
    act(() => result.current.setVisibility(profileSet('loud')));
    act(() => result.current.setVisibility(profileSet('normal')));
    expect(store.get(verbosityByChatAtom)).toEqual({});
  });

  it('moves the default from a chat that has no id yet, and every chat without its own follows', () => {
    const store = createStore();
    const { result } = renderHook(
      () => ({ fresh: useVerbosityControl('new'), saved: useVerbosityOf('c-3') }),
      { wrapper: wrapperFor(store) },
    );
    act(() => result.current.fresh.setVisibility(profileSet('terse')));
    expect(store.get(verbosityDefaultAtom)).toBe('terse');
    expect(result.current.saved).toEqual(profileSet('terse'));
  });

  it('reads a stored value it does not know as the default', () => {
    const store = createStore();
    store.set(verbosityByChatAtom, { 'c-1': 'raw', 'c-2': 'custom thinking=folded tools=hidden' });
    const { result } = renderHook(
      () => ({ one: useVerbosityOf('c-1'), two: useVerbosityOf('c-2') }),
      {
        wrapper: wrapperFor(store),
      },
    );
    expect(result.current.one).toEqual(profileSet('normal'));
    expect(result.current.two).toEqual(profileSet('normal'));
  });
});
