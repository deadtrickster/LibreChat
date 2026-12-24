import { resolveSendOnRelease } from '../pushToTalk';

describe('resolveSendOnRelease', () => {
  it('defaults off on every device', () => {
    expect(resolveSendOnRelease(null)).toBe(false);
    expect(resolveSendOnRelease(undefined)).toBe(false);
  });

  it('keeps an explicit choice', () => {
    expect(resolveSendOnRelease(false)).toBe(false);
    expect(resolveSendOnRelease(true)).toBe(true);
  });
});
