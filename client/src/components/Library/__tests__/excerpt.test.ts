import { excerpt, pagesOf, queryWords } from '../excerpt';

const join = (parts: { text: string }[]) => parts.map((p) => p.text).join('');

test('query words: three letters and up, any script, once each', () => {
  expect(queryWords('How TALL is a giraffe, жираф? giraffe')).toEqual([
    'how',
    'tall',
    'giraffe',
    'жираф',
  ]);
});

test('the heading line of a chunk goes when it repeats the title', () => {
  const parts = excerpt(
    'Giraffe > Appearance\n\nGiraffes stand 4.3–5.7 m tall.',
    'tall',
    'Giraffe',
  );
  expect(join(parts)).toBe('Giraffes stand 4.3–5.7 m tall.');
  expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['tall']);
  expect(join(excerpt('a > b holds\nnext', 'holds', 'Giraffe'))).toBe('a > b holds next');
  expect(join(excerpt('Giraffes eat leaves.\nMore', 'eat', 'Giraffe'))).toBe(
    'Giraffes eat leaves. More',
  );
});

test('a long hit is cut around its first word, at word edges, with ellipses', () => {
  const text = `${'lorem ipsum '.repeat(60)}the giraffe is tall ${'dolor sit '.repeat(60)}`;
  const out = join(excerpt(text, 'giraffe', '', 120));
  expect(out.startsWith('… ')).toBe(true);
  expect(out.endsWith(' …')).toBe(true);
  expect(out).toContain('the giraffe is tall');
  expect(out.length).toBeLessThan(130);
});

test('no words to mark is one plain part', () => {
  expect(excerpt('Short text.', 'a b')).toEqual([{ text: 'Short text.', hit: false }]);
});

test('pages from characters', () => {
  expect(pagesOf(633550)).toBe(352);
  expect(pagesOf(10)).toBe(1);
  expect(pagesOf(undefined)).toBeNull();
});
