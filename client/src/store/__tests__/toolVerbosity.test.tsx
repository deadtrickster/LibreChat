import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { Provider, createStore } from 'jotai';
import {
  toolVerbosityByChatAtom,
  toolVerbosityDefaultAtom,
  useToolVerbosityControl,
  useToolVerbosityOf,
} from '~/store/toolVerbosity';

function wrapperFor(store: ReturnType<typeof createStore>) {
  return ({ children }: { children: React.ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
}

beforeEach(() => localStorage.clear());

describe('tool verbosity', () => {
  it('starts at native, the default out of the box', () => {
    const store = createStore();
    const { result } = renderHook(() => useToolVerbosityOf('c-1'), { wrapper: wrapperFor(store) });
    expect(result.current).toBe('native');
  });

  it("keeps a saved chat's level to that chat", () => {
    const store = createStore();
    const { result } = renderHook(
      () => ({ one: useToolVerbosityControl('c-1'), two: useToolVerbosityOf('c-2') }),
      { wrapper: wrapperFor(store) },
    );
    act(() => result.current.one.setLevel('raw'));
    expect(result.current.one.level).toBe('raw');
    expect(result.current.two).toBe('native');
    expect(store.get(toolVerbosityByChatAtom)).toEqual({ 'c-1': 'raw' });
  });

  it('drops the entry when a chat goes back to the default', () => {
    const store = createStore();
    const { result } = renderHook(() => useToolVerbosityControl('c-1'), {
      wrapper: wrapperFor(store),
    });
    act(() => result.current.setLevel('detailed'));
    act(() => result.current.setLevel('native'));
    expect(store.get(toolVerbosityByChatAtom)).toEqual({});
  });

  it('moves the default from a chat that has no id yet, and every chat without its own follows', () => {
    const store = createStore();
    const { result } = renderHook(
      () => ({ fresh: useToolVerbosityControl('new'), saved: useToolVerbosityOf('c-3') }),
      { wrapper: wrapperFor(store) },
    );
    act(() => result.current.fresh.setLevel('detailed'));
    expect(store.get(toolVerbosityDefaultAtom)).toBe('detailed');
    expect(result.current.saved).toBe('detailed');
  });

  it('reads a stored value it does not know as the default', () => {
    const store = createStore();
    store.set(toolVerbosityByChatAtom, { 'c-1': 'loud' as never });
    const { result } = renderHook(() => useToolVerbosityOf('c-1'), { wrapper: wrapperFor(store) });
    expect(result.current).toBe('native');
  });
});
