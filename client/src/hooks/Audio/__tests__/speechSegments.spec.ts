import {
  splitSpeechSegments,
  FIRST_SEGMENT_CHARS,
  NEXT_SEGMENT_CHARS,
} from '../speechSegments';

describe('splitSpeechSegments', () => {
  it('returns nothing for empty or whitespace text', () => {
    expect(splitSpeechSegments('')).toEqual([]);
    expect(splitSpeechSegments('   \n\t ')).toEqual([]);
  });

  it('keeps a short reply in one segment', () => {
    expect(splitSpeechSegments('Hello there.')).toEqual(['Hello there.']);
  });

  it('starts with a short segment and keeps the sentence order in the rest', () => {
    const first =
      'The opening sentence is long enough to fill the first segment on its own when it carries a few more words.';
    const second = 'The second sentence follows it and lands in the next, larger segment of the queue.';
    const third = 'And the third sentence closes the reply without changing the order.';
    const segments = splitSpeechSegments(`${first} ${second} ${third}`);

    expect(segments).toEqual([first, `${second} ${third}`]);
    expect(segments[0].length).toBeLessThanOrEqual(FIRST_SEGMENT_CHARS);
    expect(segments[1].length).toBeLessThanOrEqual(NEXT_SEGMENT_CHARS);
    expect(segments.join(' ')).toBe(`${first} ${second} ${third}`);
  });

  it('breaks a sentence longer than a segment at a space, keeping every word whole', () => {
    const sentence = `${'word '.repeat(120).trim()}.`;
    const segments = splitSpeechSegments(sentence);
    const words = sentence.split(' ');

    expect(segments.length).toBeGreaterThan(1);
    expect(segments.every((segment) => segment.length <= NEXT_SEGMENT_CHARS)).toBe(true);
    expect(segments.join(' ')).toBe(sentence);
    expect(segments.every((segment) => segment.split(' ').every((word) => words.includes(word)))).toBe(
      true,
    );
  });

  it('normalizes whitespace without dropping punctuation', () => {
    expect(splitSpeechSegments('One.   Two!\n\nThree?')).toEqual(['One. Two! Three?']);
  });
});
