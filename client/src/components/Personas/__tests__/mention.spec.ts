import { findMentionQuery, applyMention, matchPersonas } from '../mention';

describe('persona mentions', () => {
  test('finds the @word at the caret after a space', () => {
    expect(findMentionQuery('hey @tri', 8)).toEqual({ start: 4, query: 'tri' });
    expect(findMentionQuery('hey @', 5)).toEqual({ start: 4, query: '' });
    expect(findMentionQuery('mail a@b', 8)).toBeNull();
    expect(findMentionQuery('hey @tri more', 13)).toBeNull();
  });

  test('leaves an @ at the start of the composer to the model switcher', () => {
    expect(findMentionQuery('@tri', 4)).toBeNull();
  });

  test('replaces the partial name and puts the caret after it', () => {
    expect(applyMention('hey @tri, ok', 4, 8, 'Trinity')).toEqual({
      text: 'hey @Trinity , ok',
      caret: 13,
    });
    expect(applyMention('hey @tr', 4, 7, 'Trinity')).toEqual({ text: 'hey @Trinity ', caret: 13 });
  });

  test('prefix matches sort first', () => {
    const list = [{ name: 'Morpheus' }, { name: 'Neo' }, { name: 'Oracle' }];
    expect(matchPersonas(list, 'or').map((p) => p.name)).toEqual(['Oracle', 'Morpheus']);
  });
});
