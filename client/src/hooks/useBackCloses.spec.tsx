import { act, renderHook, waitFor } from '@testing-library/react';
import useBackCloses, { overlayMark, overlayYieldsEntry } from './useBackCloses';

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

  it('an entry handed to a navigation stays put for it', async () => {
    const closeTo = jest.fn();
    const { rerender } = renderHook(({ depth }) => useBackCloses('drawer', depth, closeTo), {
      initialProps: { depth: 0 },
    });
    rerender({ depth: 1 });
    expect(overlayMark(window.history.state)?.depth).toBe(1);
    const length = window.history.length;

    let pops = 0;
    const count = () => {
      pops += 1;
    };
    window.addEventListener('popstate', count);

    /* A row tapped inside the overlay hands its entry to the navigation that follows, which writes
       over it. Their order is not fixed — a cached conversation navigates before the overlay's own
       close lands — and pulling the entry back is what puts the person on the screen they were
       leaving, so a handover means no traversal at all. */
    overlayYieldsEntry('drawer');
    rerender({ depth: 0 });
    await waitFor(() => expect(pops).toBe(0));
    expect(window.history.length).toBe(length);
    window.removeEventListener('popstate', count);

    // The navigation takes it: the same entry, the same length, no overlay left in it.
    act(() => window.history.replaceState({ idx: 4, key: 'k4' }, '', '/c/other'));
    expect(overlayMark(window.history.state)).toBeNull();
    expect(window.history.length).toBe(length);
    expect(closeTo).not.toHaveBeenCalled();
  });

  it('a handover the navigation never used does not outlive the overlay', async () => {
    const closeTo = jest.fn();
    const { rerender } = renderHook(({ depth }) => useBackCloses('drawer', depth, closeTo), {
      initialProps: { depth: 0 },
    });
    rerender({ depth: 1 });
    overlayYieldsEntry('drawer');
    rerender({ depth: 0 });
    // Nothing navigated, so the entry is still the overlay's.
    expect(overlayMark(window.history.state)?.depth).toBe(1);
    // Opening again clears the unused handover, so the next close takes its entry back.
    let pops = 0;
    const count = () => {
      pops += 1;
    };
    window.addEventListener('popstate', count);
    rerender({ depth: 1 });
    rerender({ depth: 0 });
    await waitFor(() => expect(pops).toBeGreaterThanOrEqual(1));
    window.removeEventListener('popstate', count);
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
