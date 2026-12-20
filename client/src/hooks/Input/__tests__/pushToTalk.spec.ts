import { resolveSendOnRelease } from '../pushToTalk';

describe('resolveSendOnRelease', () => {
  it('defaults on for touch screens and off for a mouse', () => {
    expect(resolveSendOnRelease(null, true)).toBe(true);
    expect(resolveSendOnRelease(null, false)).toBe(false);
  });

  it('keeps an explicit choice on any device', () => {
    expect(resolveSendOnRelease(false, true)).toBe(false);
    expect(resolveSendOnRelease(true, false)).toBe(true);
  });
});
