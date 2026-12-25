import type { BackgroundNote } from '../background';
import { backgroundRows, backgroundRuns, isNoopReply, noteCounts, textKind } from '../background';

describe('background runs', () => {
  test('no-op answers are short filler, anything else is a reply', () => {
    expect(isNoopReply('Nothing pending.')).toBe(true);
    expect(isNoopReply('Standing by.')).toBe(true);
    expect(isNoopReply('Nothing pending on my side.')).toBe(true);
    expect(isNoopReply('Merged stack 9 and pushed it.')).toBe(false);
    expect(isNoopReply('Standing by.\n\nAlso, I fixed the test.')).toBe(false);
    expect(textKind('  \n')).toBe('blank');
  });

  test('a run opens on a note and takes notes, no-ops and blanks', () => {
    expect(
      backgroundRuns(['note', 'blank', 'note', 'reply', 'note', 'reply', 'other', 'note']),
    ).toEqual([{ start: 0, end: 5 }]);
  });

  test('a lone note is not folded, and a reply before any note is left alone', () => {
    expect(backgroundRuns(['reply', 'note', 'other'])).toEqual([]);
    expect(backgroundRuns(['note', 'blank'])).toEqual([]);
    expect(backgroundRuns(['note', 'reply'])).toEqual([{ start: 0, end: 1 }]);
  });

  test('identical consecutive notes are one row with a count; counts by kind and daemon tag', () => {
    const join: BackgroundNote = {
      kind: 'room',
      label: '#letibot · alex@box',
      text: 'alex joined',
    };
    const rows = backgroundRows<BackgroundNote>([
      { type: 'note', note: join },
      { type: 'note', note: { ...join } },
      { type: 'reply', text: 'Standing by.' },
      { type: 'note', note: { kind: 'daemon', label: 'restart', text: 'back' } },
      { type: 'note', note: { kind: 'monitor', text: 'beyond the ask' } },
    ]);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ type: 'note', times: 2 });
    const notes = rows.flatMap((r) => (r.type === 'note' ? [r.note] : []));
    expect(noteCounts(notes)).toEqual([
      ['room', 1],
      ['restart', 1],
      ['monitor', 1],
    ]);
  });
});
