import { renderHook } from '@testing-library/react';
import { useUserKeyQuery, useUpdateUserKeysMutation } from 'librechat-data-provider/react-query';
import useUserKey from '../useUserKey';

jest.mock('librechat-data-provider/react-query', () => ({
  useUserKeyQuery: jest.fn(),
  useUpdateUserKeysMutation: jest.fn(),
}));

jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: { letibot: { type: 'custom', userProvide: true } } }),
}));

const mockKeyQuery = (data: { expiresAt: string | null } | undefined) =>
  (useUserKeyQuery as jest.Mock).mockReturnValue({ data });

describe('useUserKey — what a stored key reports', () => {
  beforeEach(() => {
    (useUpdateUserKeysMutation as jest.Mock).mockReturnValue({ mutate: jest.fn() });
  });

  it('reports no expiry for a key the server says does not exist', () => {
    mockKeyQuery({ expiresAt: null });
    const { result } = renderHook(() => useUserKey('letibot'));

    expect(result.current.getExpiry()).toBeUndefined();
    expect(result.current.checkExpiry()).toBe(true);
  });

  it('reports `never` for a key saved without an expiry', () => {
    mockKeyQuery({ expiresAt: 'never' });
    const { result } = renderHook(() => useUserKey('letibot'));

    expect(result.current.getExpiry()).toBe('never');
    expect(result.current.checkExpiry()).toBe(true);
  });

  it('reports the stored expiry and whether it has passed', () => {
    mockKeyQuery({ expiresAt: '2026-08-11T12:00:00.000Z' });
    const { result } = renderHook(() => useUserKey('letibot'));

    expect(result.current.getExpiry()).toBe('2026-08-11T12:00:00.000Z');
    expect(result.current.checkExpiry()).toBe(false);
  });

  it('reports nothing while the key has not been read', () => {
    mockKeyQuery(undefined);
    const { result } = renderHook(() => useUserKey('letibot'));

    expect(result.current.getExpiry()).toBeUndefined();
  });
});
