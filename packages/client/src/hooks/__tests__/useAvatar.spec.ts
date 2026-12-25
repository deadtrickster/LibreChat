import { renderHook } from '@testing-library/react';
import { createAvatar } from '@dicebear/core';
import type { TUser } from 'librechat-data-provider';
import useAvatar from '../useAvatar';

jest.mock('@dicebear/core', () => ({
  createAvatar: jest.fn(() => ({ toDataUri: () => 'data:image/svg+xml;utf8,<svg/>' })),
}));

describe('useAvatar', () => {
  it('draws initials in a sans-serif stack, so a device without Verdana does not fall to serif', () => {
    renderHook(() => useAvatar({ name: 'Alex Lee' } as TUser));
    const options = (createAvatar as jest.Mock).mock.calls[0][1] as { fontFamily: string[] };
    expect(options.fontFamily[0]).toBe('Verdana');
    expect(options.fontFamily[options.fontFamily.length - 1]).toBe('sans-serif');
  });

  it('keeps an uploaded avatar', () => {
    const { result } = renderHook(() =>
      useAvatar({ name: 'Sam Lee', avatar: '/images/a.png' } as TUser),
    );
    expect(result.current).toBe('/images/a.png');
  });
});
