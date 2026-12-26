import type { BackgroundNote } from '../background';
import { backgroundRows, backgroundRuns, noteCounts, textKind } from '../background';

describe('background runs', () => {
  test('text is the model reply whatever it says; only an empty part is blank', () => {
    expect(textKind('Nothing pending.')).toBe('reply');
    expect(textKind('Standing by.')).toBe('reply');
    expect(textKind('Merged stack 9 and pushed it.')).toBe('reply');
    expect(textKind('  \n')).toBe('blank');
  });

  test('a run is notes and blanks; a reply ends it and is never folded', () => {
    expect(backgroundRuns(['note', 'blank', 'note', 'reply', 'note', 'note', 'other'])).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 5 },
    ]);
    expect(backgroundRuns(['note', 'reply', 'note', 'reply'])).toEqual([]);
  });

  test('a lone note is not folded, and a reply before any note is left alone', () => {
    expect(backgroundRuns(['reply', 'note', 'other'])).toEqual([]);
    expect(backgroundRuns(['note', 'blank'])).toEqual([]);
    expect(backgroundRuns(['note', 'reply'])).toEqual([]);
  });

  test('a wake turn folds whole, replies and notes, unless it holds anything else', () => {
    expect(backgroundRuns(['note', 'reply', 'note', 'blank'], true)).toEqual([
      { start: 0, end: 2 },
    ]);
    expect(backgroundRuns(['note', 'reply', 'other', 'note', 'note'], true)).toEqual([
      { start: 3, end: 4 },
    ]);
    expect(backgroundRuns(['reply'], true)).toEqual([]);
    expect(backgroundRuns(['reply', 'reply'], true)).toEqual([]);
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
