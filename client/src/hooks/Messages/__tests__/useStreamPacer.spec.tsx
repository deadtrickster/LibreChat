import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { Provider as JotaiProvider, createStore } from 'jotai';
import useStreamPacer from '~/hooks/Messages/useStreamPacer';

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <JotaiProvider store={createStore()}>{children}</JotaiProvider>
);

describe('useStreamPacer', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('passes the text through when inactive', () => {
    const { result } = renderHook(() => useStreamPacer('hello world', false), { wrapper });
    expect(result.current).toBe('hello world');
  });

  it('shows the first arrival at once, then releases a burst over time', () => {
    const { result, rerender } = renderHook(
      ({ text }: { text: string }) => useStreamPacer(text, true),
      { wrapper, initialProps: { text: '' } },
    );
    rerender({ text: 'First words' });
    expect(result.current).toBe('First words');

    const burst = 'First words' + ' and many more words after them'.repeat(8);
    rerender({ text: burst });
    act(() => {
      jest.advanceTimersByTime(100);
    });
    expect(result.current.length).toBeGreaterThan('First words'.length);
    expect(result.current.length).toBeLessThan(burst.length);
    expect(burst.startsWith(result.current)).toBe(true);

    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(burst);
  });

  it('shows everything the moment it stops being active', () => {
    const { result, rerender } = renderHook(
      ({ text, active }: { text: string; active: boolean }) => useStreamPacer(text, active),
      { wrapper, initialProps: { text: 'Start', active: true } },
    );
    const long = 'Start' + ' streamed text'.repeat(40);
    rerender({ text: long, active: true });
    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(result.current.length).toBeLessThan(long.length);
    rerender({ text: long, active: false });
    expect(result.current).toBe(long);
  });
});
