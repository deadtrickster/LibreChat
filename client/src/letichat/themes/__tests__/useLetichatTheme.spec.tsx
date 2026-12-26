import { renderHook } from '@testing-library/react';
import { LOOK_CACHE_KEY, readCachedLook, useLetichatTheme } from '../useLetichatTheme';

let mockAnswer: { choice: string; roleDefault: string | null } | undefined;
const mockEnabled = jest.fn();

jest.mock('../api', () => ({
  useThemeQuery: (enabled: boolean) => {
    mockEnabled(enabled);
    return { data: enabled ? mockAnswer : undefined };
  },
}));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  mockAnswer = undefined;
  mockEnabled.mockReset();
});

describe('useLetichatTheme', () => {
  it('asks nothing and paints nothing while signed out', () => {
    const { result } = renderHook(() => useLetichatTheme(undefined));
    expect(mockEnabled).toHaveBeenLastCalledWith(false);
    expect(result.current).toBeUndefined();
  });

  it('applies the role default for a kid who has not picked, and caches it', () => {
    mockAnswer = { choice: 'auto', roleDefault: 'bananas' };
    const { result } = renderHook(() => useLetichatTheme('u1'));
    expect(result.current?.id).toBe('bananas');
    expect(result.current?.definition?.name).toBe('letichat-bananas');
    expect(JSON.parse(localStorage.getItem(LOOK_CACHE_KEY)!)).toEqual({
      owner: 'u1',
      id: 'bananas',
    });
  });

  it('keeps adults on the stock look', () => {
    mockAnswer = { choice: 'auto', roleDefault: null };
    const { result } = renderHook(() => useLetichatTheme('u2'));
    expect(result.current?.id).toBe('default');
    expect(result.current?.definition).toBeUndefined();
  });

  it('paints the cached look for the same owner before the server answers', () => {
    localStorage.setItem(LOOK_CACHE_KEY, JSON.stringify({ owner: 'u1', id: 'dinos' }));
    expect(renderHook(() => useLetichatTheme('u1')).result.current?.id).toBe('dinos');
    expect(renderHook(() => useLetichatTheme('u3')).result.current).toBeUndefined();
  });

  it('reads the tab owner on a reload, before the session is back', () => {
    localStorage.setItem(LOOK_CACHE_KEY, JSON.stringify({ owner: 'u1', id: 'race-cars' }));
    expect(readCachedLook(undefined)).toBeUndefined();
    sessionStorage.setItem('deployment-theme-owner', 'u1');
    expect(readCachedLook(undefined)?.id).toBe('race-cars');
  });

  it('ignores a broken or unknown cache entry', () => {
    localStorage.setItem(LOOK_CACHE_KEY, '{not json');
    expect(readCachedLook('u1')).toBeUndefined();
    localStorage.setItem(LOOK_CACHE_KEY, JSON.stringify({ owner: 'u1', id: 'unicorns' }));
    expect(readCachedLook('u1')).toBeUndefined();
  });
});
