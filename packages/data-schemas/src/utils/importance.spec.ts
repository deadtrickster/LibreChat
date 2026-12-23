import {
  IMPORTANCE_HALF_LIFE_DAYS,
  NEW_CHAT_BAND_RANK,
  NEW_CHAT_USER_TURNS,
  QUIET_CONVERSATION_MAX_USER_TURNS,
  computeImportanceRank,
  computeImportanceScore,
  messageCharLength,
} from './importance';

const NOW = new Date('2026-03-15T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

describe('computeImportanceScore', () => {
  it('ranks a longer conversation above a one-question chat', () => {
    const quick = computeImportanceScore(
      { userTurnCount: 1, totalCharCount: 40, updatedAt: NOW },
      NOW,
    );
    const long = computeImportanceScore(
      { userTurnCount: 8, totalCharCount: 6000, updatedAt: NOW },
      NOW,
    );
    expect(long).toBeGreaterThan(quick);
  });

  it('raises the score for attachments, bookmarks, a share and a pin', () => {
    const base = { userTurnCount: 2, totalCharCount: 500, updatedAt: NOW };
    const plain = computeImportanceScore(base, NOW);
    expect(computeImportanceScore({ ...base, attachmentCount: 2 }, NOW)).toBeGreaterThan(plain);
    expect(computeImportanceScore({ ...base, tagCount: 2 }, NOW)).toBeGreaterThan(plain);
    expect(computeImportanceScore({ ...base, shared: true }, NOW)).toBeGreaterThan(plain);
    expect(computeImportanceScore({ ...base, pinned: true }, NOW)).toBeGreaterThan(plain);
  });

  it('is monotonic in user turns and characters', () => {
    const oneTurn = computeImportanceScore({ userTurnCount: 1, updatedAt: NOW }, NOW);
    const twoTurns = computeImportanceScore({ userTurnCount: 2, updatedAt: NOW }, NOW);
    const threeTurns = computeImportanceScore({ userTurnCount: 3, updatedAt: NOW }, NOW);
    expect(twoTurns).toBeGreaterThan(oneTurn);
    expect(threeTurns).toBeGreaterThan(twoTurns);

    const short = computeImportanceScore(
      { userTurnCount: 1, totalCharCount: 10, updatedAt: NOW },
      NOW,
    );
    const medium = computeImportanceScore(
      { userTurnCount: 1, totalCharCount: 1000, updatedAt: NOW },
      NOW,
    );
    const long = computeImportanceScore(
      { userTurnCount: 1, totalCharCount: 100000, updatedAt: NOW },
      NOW,
    );
    expect(medium).toBeGreaterThan(short);
    expect(long).toBeGreaterThan(medium);
  });

  it('halves the score every half-life so old chats sink', () => {
    const inputs = {
      userTurnCount: 4,
      totalCharCount: 2000,
      updatedAt: daysAgo(IMPORTANCE_HALF_LIFE_DAYS),
    };
    const fresh = computeImportanceScore({ ...inputs, updatedAt: NOW }, NOW);
    const decayed = computeImportanceScore(inputs, NOW);
    expect(decayed).toBeCloseTo(fresh / 2, 4);
  });

  it('lets a fresh one-question chat outrank an old long one', () => {
    const oldLong = computeImportanceScore(
      { userTurnCount: 6, totalCharCount: 4000, updatedAt: daysAgo(21) },
      NOW,
    );
    const freshQuick = computeImportanceScore(
      { userTurnCount: 1, totalCharCount: 60, updatedAt: NOW },
      NOW,
    );
    expect(freshQuick).toBeGreaterThan(oldLong);
  });

  it('does not inflate a conversation whose timestamp is in the future', () => {
    const future = new Date(NOW.getTime() + 5 * 86_400_000);
    const inputs = { userTurnCount: 2, totalCharCount: 300, updatedAt: future };
    expect(computeImportanceScore(inputs, NOW)).toBeCloseTo(
      computeImportanceScore({ ...inputs, updatedAt: NOW }, NOW),
      4,
    );
  });

  it('treats missing counters as zero', () => {
    expect(computeImportanceScore({ updatedAt: NOW }, NOW)).toBe(
      computeImportanceScore({ userTurnCount: 0, totalCharCount: 0, updatedAt: NOW }, NOW),
    );
  });

  it('keeps quiet chats at one user turn', () => {
    expect(QUIET_CONVERSATION_MAX_USER_TURNS).toBe(1);
  });
});

describe('computeImportanceRank', () => {
  const scoreOf = (userTurnCount: number, totalCharCount: number) =>
    computeImportanceScore({ userTurnCount, totalCharCount, updatedAt: NOW }, NOW);

  it('holds the new band at three user turns', () => {
    expect(NEW_CHAT_USER_TURNS).toBe(3);
  });

  it('keeps a chat in the new band until its third user turn', () => {
    for (const userTurnCount of [0, 1, 2]) {
      const importanceScore = scoreOf(userTurnCount, 80);
      expect(computeImportanceRank({ userTurnCount, importanceScore })).toBe(NEW_CHAT_BAND_RANK);
    }
    const importanceScore = scoreOf(3, 120);
    expect(computeImportanceRank({ userTurnCount: 3, importanceScore })).toBe(importanceScore);
  });

  it('reads a chat whose counters are not written yet as new', () => {
    expect(computeImportanceRank({})).toBe(NEW_CHAT_BAND_RANK);
    expect(computeImportanceRank({ userTurnCount: null, importanceScore: null })).toBe(
      NEW_CHAT_BAND_RANK,
    );
  });

  it('pages the new band above every score the ranking can produce', () => {
    const longest = scoreOf(5000, 25_000_000);
    expect(longest).toBeGreaterThan(15_000);
    expect(computeImportanceRank({ userTurnCount: 3, importanceScore: longest })).toBeLessThan(
      NEW_CHAT_BAND_RANK,
    );
  });

  it('gives every chat in the band the same key, so activity alone orders it', () => {
    const oneTurn = computeImportanceRank({ userTurnCount: 1, importanceScore: 12 });
    const twoTurns = computeImportanceRank({ userTurnCount: 2, importanceScore: 20 });
    expect(oneTurn).toBe(twoTurns);
  });

  it('clamps a score that would reach the band', () => {
    expect(computeImportanceRank({ userTurnCount: 10, importanceScore: NEW_CHAT_BAND_RANK })).toBe(
      NEW_CHAT_BAND_RANK - 1,
    );
  });
});

describe('messageCharLength', () => {
  it('reads the text field first', () => {
    expect(messageCharLength({ text: 'hello', content: [{ type: 'text', text: 'hello' }] })).toBe(
      5,
    );
  });

  it('falls back to the content parts', () => {
    expect(messageCharLength({ content: [{ type: 'text', text: 'hi' }] })).toBeGreaterThan(0);
  });

  it('reads an empty or missing message as zero', () => {
    expect(messageCharLength(null)).toBe(0);
    expect(messageCharLength({})).toBe(0);
  });
});
