import type { LetibotSeatTodo } from '~/data-provider/Letibot/seats';
import {
  QUIET_AFTER_MS,
  ageWords,
  boardCounts,
  clip,
  defaultFilter,
  rowIsQuiet,
  rowTimeMs,
  rowWords,
  sessionStartMs,
  shortId,
  sortRows,
  visibleRows,
  waitChip,
} from '../Boards/rows';

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function row(over: Partial<LetibotSeatTodo> = {}): LetibotSeatTodo {
  return { content: 'a row', status: 'pending', by: 'model', when: null, needs: [], ...over };
}

test('a row splits at the TUI separator into a title and a detail', () => {
  expect(rowWords('Ship it — after the gate, with notes')).toEqual({
    title: 'Ship it',
    detail: 'after the gate, with notes',
  });
  expect(rowWords('plain row - with a hyphen')).toEqual({
    title: 'plain row - with a hyphen',
    detail: '',
  });
});

test('a session id carries its start in nanoseconds; anything else carries none', () => {
  const at = sessionStartMs('s-1798018507693923190');
  expect(at).toBe(Math.floor(Number('1798018507693923190') / 1e6));
  expect(sessionStartMs('box1/s-1798018507693923190')).toBe(at);
  expect(sessionStartMs('s-head-seats')).toBeNull();
  expect(sessionStartMs('s-12')).toBeNull();
});

test('a row is quiet when nothing it waits on moved in a day, and never while it is worked on', () => {
  const old = NOW - 3 * DAY;
  const external = row({
    needs: [{ kind: 'external', content: 'cc@dead reports', since_ms: old }],
  });
  expect(rowTimeMs(external)).toBe(old);
  expect(rowIsQuiet(external, NOW)).toBe(true);
  expect(rowIsQuiet({ ...external, status: 'in_progress' }, NOW)).toBe(false);
  expect(rowIsQuiet(row(), NOW)).toBe(false);
  const fresh = row({
    needs: [{ kind: 'external', content: 'x', since_ms: NOW - QUIET_AFTER_MS + 1000 }],
  });
  expect(rowIsQuiet(fresh, NOW)).toBe(false);
  const asking = row({
    needs: [
      { kind: 'external', content: 'x', since_ms: old },
      { kind: 'operator', content: 'go?', options: ['yes'] },
    ],
  });
  expect(rowIsQuiet(asking, NOW)).toBe(false);
});

test('reading order: questions, work in progress, then the newest open rows first', () => {
  const rows = [
    row({ content: 'oldest' }),
    row({ content: 'doing', status: 'in_progress' }),
    row({ content: 'asks', needs: [{ kind: 'operator', content: 'go?' }] }),
    row({ content: 'aside', status: 'postponed' }),
    row({ content: 'newest' }),
  ];
  expect(sortRows(rows).map((r) => r.content)).toEqual([
    'asks',
    'doing',
    'newest',
    'oldest',
    'aside',
  ]);
});

test('each view counts its rows, and the board opens on the questions when there are any', () => {
  const rows = [
    row({ content: 'a', needs: [{ kind: 'operator', content: 'go?' }] }),
    row({ content: 'b', status: 'in_progress' }),
    row({ content: 'c', by: 'operator' }),
    row({ content: 'd', status: 'completed' }),
    row({ content: 'e', needs: [{ kind: 'external', content: 'x', since_ms: NOW - 5 * DAY }] }),
  ];
  const counts = boardCounts(rows, NOW);
  expect(counts).toEqual({ for_you: 1, doing: 1, open: 4, mine: 1, quiet: 1, done: 1 });
  expect(defaultFilter(counts)).toBe('for_you');
  expect(defaultFilter({ ...counts, for_you: 0 })).toBe('open');
  expect(visibleRows(rows, 'open', 'C', NOW).map((r) => r.content)).toEqual(['c']);
  expect(visibleRows(rows, 'open', 'x', NOW).map((r) => r.content)).toEqual(['e']);
});

test('a wait becomes a chip that says what it is and where it leads', () => {
  expect(
    waitChip(
      { kind: 'child', content: 's-1798018507693923190', ref: 's-1798018507693923190' },
      NOW,
    ),
  ).toMatchObject({ label: 's-…3190', target: { type: 'session', id: 's-1798018507693923190' } });
  expect(waitChip({ kind: 'row', content: 'Land the stack — then deploy' }, NOW)).toMatchObject({
    label: 'Land the stack',
    target: { type: 'row', content: 'Land the stack — then deploy' },
  });
  expect(
    waitChip({ kind: 'todo', content: 'write the golden', seat: 'cc@box2' }, NOW),
  ).toMatchObject({
    label: 'cc: write the golden',
    target: { type: 'seat', seat: 'cc@box2' },
  });
  expect(
    waitChip({ kind: 'external', content: 'cc@dead reports', since_ms: NOW - 2 * DAY }, NOW),
  ).toMatchObject({ label: 'cc@dead reports', ageMs: 2 * DAY, target: null });
  expect(waitChip({ kind: 'queue', content: 'm-4211', ref: 'm-4211' }, NOW)).toMatchObject({
    label: 'm-4211',
    target: null,
  });
});

test('ages, ids and long words are cut to what a chip can hold', () => {
  expect(ageWords(30_000)).toBe('30s');
  expect(ageWords(5 * 60_000)).toBe('5m');
  expect(ageWords(3 * 3_600_000)).toBe('3h');
  expect(ageWords(4 * DAY)).toBe('4d');
  expect(shortId('box1/s-1798018507693923190')).toBe('s-…3190');
  expect(shortId('m-4211')).toBe('m-4211');
  expect(clip('operator answers the R729 rollout question (fuse 479 books)', 30)).toBe(
    'operator answers the R729…',
  );
});
