import { act, renderHook, waitFor } from '@testing-library/react';
import useBackCloses, { overlayMark } from './useBackCloses';

function back() {
  window.history.back();
}

describe('useBackCloses', () => {
  beforeEach(() => {
    window.history.replaceState({ idx: 3, key: 'k' }, '', '/c/abc');
  });

  it('pushes one entry per level that keeps the router state and the address', () => {
    const before = window.history.length;
    const closeTo = jest.fn();
    const { rerender } = renderHook(({ depth }) => useBackCloses('room', depth, closeTo), {
      initialProps: { depth: 0 },
    });
    expect(window.history.length).toBe(before);
    rerender({ depth: 2 });
    expect(window.history.length).toBe(before + 2);
    expect(window.history.state).toMatchObject({ idx: 3, key: 'k' });
    expect(overlayMark(window.history.state)).toEqual({ id: 'room', depth: 2 });
    expect(window.location.pathname).toBe('/c/abc');
  });

  it('Back closes one level at a time', async () => {
    const closeTo = jest.fn();
    const { rerender } = renderHook(({ depth }) => useBackCloses('room', depth, closeTo), {
      initialProps: { depth: 0 },
    });
    rerender({ depth: 2 });
    act(back);
    await waitFor(() => expect(closeTo).toHaveBeenCalledWith(1));
    rerender({ depth: 1 });
    act(back);
    await waitFor(() => expect(closeTo).toHaveBeenLastCalledWith(0));
    expect(closeTo).toHaveBeenCalledTimes(2);
  });

  it('a close in the page takes its entry back off without closing twice', async () => {
    const closeTo = jest.fn();
    const { rerender } = renderHook(({ depth }) => useBackCloses('sheet', depth, closeTo), {
      initialProps: { depth: 0 },
    });
    rerender({ depth: 1 });
    expect(overlayMark(window.history.state)?.depth).toBe(1);
    rerender({ depth: 0 });
    await waitFor(() => expect(overlayMark(window.history.state)).toBeNull());
    expect(closeTo).not.toHaveBeenCalled();
  });

  it('an entry a navigation left under a new screen is stepped past', async () => {
    const closeTo = jest.fn();
    const { rerender } = renderHook(({ depth }) => useBackCloses('drawer', depth, closeTo), {
      initialProps: { depth: 0 },
    });
    rerender({ depth: 1 });
    expect(overlayMark(window.history.state)?.depth).toBe(1);
    // A chat tapped in the overlay pushes over its entry: the overlay closed by going, not by Back.
    act(() => window.history.pushState({ idx: 4, key: 'k4' }, '', '/c/other'));
    rerender({ depth: 0 });
    expect(overlayMark(window.history.state)).toBeNull();

    let pops = 0;
    const count = () => {
      pops += 1;
    };
    window.addEventListener('popstate', count);
    const popsBeforeBack = pops;
    act(back);
    // One pop lands on the entry left behind, and the absorb steps past it to the screen under it.
    await waitFor(() => expect(pops).toBeGreaterThanOrEqual(popsBeforeBack + 2));
    window.removeEventListener('popstate', count);
    expect(window.location.pathname).toBe('/c/abc');
    expect(overlayMark(window.history.state)).toBeNull();
    expect(closeTo).not.toHaveBeenCalled();
  });

  it('a remount over its own entry adopts it', () => {
    const closeTo = jest.fn();
    const first = renderHook(() => useBackCloses('room', 1, closeTo));
    const length = window.history.length;
    first.unmount();
    renderHook(() => useBackCloses('room', 1, closeTo));
    expect(window.history.length).toBe(length);
  });
});
