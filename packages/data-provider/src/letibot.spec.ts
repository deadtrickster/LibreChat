import {
  LETIBOT_MODES,
  formatLetibotBytes,
  formatLetibotChipBytes,
  formatLetibotTokens,
  letibotCachedPct,
  letibotCtxShare,
  letibotModeLabel,
  noticePayload,
} from './letibot';
import type { LetibotNotice } from './letibot';

const notice: LetibotNotice = {
  version: 1,
  level: 'warn',
  kind: '',
  text: 'The provider has not answered for 2 minutes',
  since_ms: 0,
  model: 'glm',
  follow: null,
};

describe('noticePayload', () => {
  test("a notice's since_ms is an age read against when it was read; zero is no time at all", () => {
    const read = 1_800_000_000_000;
    const aged = { ...notice, kind: 'stall', since_ms: 120_000 } as LetibotNotice;
    expect(noticePayload(aged, read).sinceMs).toBe(read - 120_000);
    /* Stored text has no read time: an age alone says nothing, and nothing is shown. */
    expect(noticePayload(aged)).not.toHaveProperty('sinceMs');
    expect(noticePayload({ ...aged, since_ms: 0 }, read)).not.toHaveProperty('sinceMs');
    expect(noticePayload({ ...aged, since_ms: -5 }, read)).not.toHaveProperty('sinceMs');
    /* An epoch stamp is still a stamp. */
    expect(noticePayload({ ...aged, since_ms: 1734567890000 }, read).sinceMs).toBe(1734567890000);
  });
});

describe('formatLetibotTokens', () => {
  test('a window reads the way head-api names it, in thousands', () => {
    expect(formatLetibotTokens(262144)).toBe('262k');
    expect(formatLetibotTokens(41234)).toBe('41k');
    expect(formatLetibotTokens(999)).toBe('999');
    expect(formatLetibotTokens(0)).toBe('0');
  });

  test('a million or more reads in millions with one decimal when it needs one', () => {
    expect(formatLetibotTokens(1_048_576)).toBe('1M');
    expect(formatLetibotTokens(1_250_000)).toBe('1.3M');
    expect(formatLetibotTokens(12_345_678)).toBe('12M');
  });

  test('nothing reported reads as an empty string, never as 0k', () => {
    expect(formatLetibotTokens(null)).toBe('');
    expect(formatLetibotTokens(undefined)).toBe('');
    expect(formatLetibotTokens(Number.NaN)).toBe('');
    expect(formatLetibotTokens(-5)).toBe('');
  });
});

describe('formatLetibotChipBytes', () => {
  test('a size reads in words, a thousand to the kilobyte', () => {
    expect(formatLetibotChipBytes(18)).toBe('18 B');
    expect(formatLetibotChipBytes(999)).toBe('999 B');
    expect(formatLetibotChipBytes(1000)).toBe('1 KB');
    expect(formatLetibotChipBytes(10900)).toBe('11 KB');
    expect(formatLetibotChipBytes(12000)).toBe('12 KB');
    expect(formatLetibotChipBytes(18412)).toBe('18 KB');
  });

  test('a million or more reads in megabytes with one decimal when it needs one', () => {
    expect(formatLetibotChipBytes(1_250_000)).toBe('1.3 MB');
    expect(formatLetibotChipBytes(12_345_678)).toBe('12 MB');
  });

  test('nothing reported reads as an empty string, never as 0 B', () => {
    expect(formatLetibotChipBytes(null)).toBe('');
    expect(formatLetibotChipBytes(undefined)).toBe('');
    expect(formatLetibotChipBytes(Number.NaN)).toBe('');
  });
});

describe('formatLetibotBytes', () => {
  test('a size reads the way the fence fallback writes it, in binary units', () => {
    expect(formatLetibotBytes(0)).toBe('0 B');
    expect(formatLetibotBytes(332)).toBe('332 B');
    expect(formatLetibotBytes(18412)).toBe('17 KiB');
    expect(formatLetibotBytes(1536)).toBe('1.5 KiB');
    expect(formatLetibotBytes(128 * 1024)).toBe('128 KiB');
    expect(formatLetibotBytes(3 * 1024 * 1024 + 350 * 1024)).toBe('3.3 MiB');
    expect(formatLetibotBytes(67108864)).toBe('64 MiB');
  });

  test('a size the head could not measure reads as empty, never as 0 B', () => {
    expect(formatLetibotBytes(null)).toBe('');
    expect(formatLetibotBytes(undefined)).toBe('');
    expect(formatLetibotBytes(-1)).toBe('');
  });
});

describe('letibotModeLabel', () => {
  test('a known mode reads in words, and an unknown one as its id', () => {
    expect(LETIBOT_MODES.map((mode) => mode.id)).toEqual([
      'default',
      'writes-allowed',
      'allow-all',
    ]);
    expect(letibotModeLabel('allow-all')).toBe('Allow all');
    expect(letibotModeLabel('future-mode')).toBe('future-mode');
  });
});

describe('letibotCtxShare', () => {
  const ctx = (resident: number, window: number, cached_pct = 0) => ({
    resident,
    window,
    cached_pct,
  });

  test('the resident share of the window, as a whole percent', () => {
    expect(letibotCtxShare(ctx(41234, 262144))).toBe(16);
    expect(letibotCtxShare(ctx(210000, 262144))).toBe(80);
    expect(letibotCtxShare(ctx(250000, 262144))).toBe(95);
    expect(letibotCtxShare(ctx(262144, 262144))).toBe(100);
  });

  test('nothing measured is no share, not an empty bar', () => {
    /* head-api answers zero for a session that never ran a turn. */
    expect(letibotCtxShare(ctx(0, 0))).toBeNull();
    expect(letibotCtxShare(ctx(0, 262144))).toBe(0);
    expect(letibotCtxShare(null)).toBeNull();
    expect(letibotCtxShare(undefined)).toBeNull();
  });

  test('a reading that overflows the window is clamped, not drawn past full', () => {
    expect(letibotCtxShare(ctx(300000, 262144))).toBe(100);
  });
});

describe('letibotCachedPct', () => {
  const ctx = (resident: number, cached_pct: number) => ({
    resident,
    window: 262144,
    cached_pct,
  });

  test('a real reading reads as a whole percent', () => {
    expect(letibotCachedPct(ctx(41234, 92))).toBe(92);
    expect(letibotCachedPct(ctx(41234, 92.4))).toBe(92);
    expect(letibotCachedPct(ctx(41234, 0))).toBe(0);
  });

  test('no measurement is no figure: `0% cached` would be a claim about a turn that never ran', () => {
    expect(letibotCachedPct(ctx(0, 0))).toBeNull();
    expect(letibotCachedPct(null)).toBeNull();
    expect(letibotCachedPct(undefined)).toBeNull();
    expect(letibotCachedPct({ resident: 41234, window: 262144 } as never)).toBeNull();
  });

  test('a reading above a hundred is head-api being wrong, so it is no reading either', () => {
    expect(letibotCachedPct(ctx(41234, 140))).toBeNull();
    expect(letibotCachedPct(ctx(41234, 100))).toBe(100);
    expect(letibotCachedPct(ctx(41234, -3))).toBe(0);
  });
});
