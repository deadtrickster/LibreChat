import { act, renderHook } from '@testing-library/react';
import type { EModelEndpoint } from 'librechat-data-provider';
import useSelectorEffects, { conversationForSelector } from '../useSelectorEffects';

describe('conversationForSelector', () => {
  it('follows a conversation that names a model while its endpoint is still unknown', () => {
    expect(conversationForSelector({ model: 'notes@host' })).toEqual({ model: 'notes@host' });
  });

  it('follows nothing for a conversation with neither an endpoint nor a model', () => {
    expect(conversationForSelector({})).toBeNull();
    expect(conversationForSelector(null)).toBeNull();
    expect(conversationForSelector(undefined)).toBeNull();
  });
});

describe('useSelectorEffects', () => {
  it('hands the selector the model of a conversation whose endpoint is not resolved yet', () => {
    jest.useFakeTimers();
    const setSelectedValues = jest.fn();
    renderHook(() =>
      useSelectorEffects({
        conversation: conversationForSelector({ model: 'notes@host' }),
        setSelectedValues,
      }),
    );
    act(() => {
      jest.advanceTimersByTime(150);
    });
    expect(setSelectedValues).toHaveBeenCalledWith({
      endpoint: '',
      model: 'notes@host',
      modelSpec: '',
    });
    jest.useRealTimers();
  });

  it('syncs an endpoint conversation as before', () => {
    jest.useFakeTimers();
    const setSelectedValues = jest.fn();
    renderHook(() =>
      useSelectorEffects({
        conversation: conversationForSelector({
          endpoint: 'letibot' as EModelEndpoint,
          model: 'notes@host',
          spec: 's',
        }),
        setSelectedValues,
      }),
    );
    act(() => {
      jest.advanceTimersByTime(150);
    });
    expect(setSelectedValues).toHaveBeenCalledWith({
      endpoint: 'letibot',
      model: 'notes@host',
      modelSpec: 's',
    });
    jest.useRealTimers();
  });
});
