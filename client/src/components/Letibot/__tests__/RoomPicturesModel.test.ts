import { fitWithin, jpegName, sendsAsIs, wordsWithoutPictures } from '../Rooms/pictureModel';

const ID = 'c'.repeat(64);
const OTHER = 'd'.repeat(64);
const picture = { id: ID, mime: 'image/png', name: 'x.png', bytes: 1 };

test('a picture is fitted on its longest side and never made larger', () => {
  expect(fitWithin(4032, 3024, 2560)).toEqual({ w: 2560, h: 1920 });
  expect(fitWithin(3024, 4032, 2560)).toEqual({ w: 1920, h: 2560 });
  expect(fitWithin(800, 600, 2560)).toEqual({ w: 800, h: 600 });
  expect(fitWithin(0, 600, 2560)).toEqual({ w: 0, h: 0 });
});

test('only a kind the room stores, under its cap, goes up as it is', () => {
  expect(sendsAsIs({ type: 'image/jpeg', size: 3_000_000 })).toBe(true);
  expect(sendsAsIs({ type: 'image/jpeg', size: 12_000_000 })).toBe(false);
  expect(sendsAsIs({ type: 'image/heic', size: 1_000 })).toBe(false);
  expect(jpegName('IMG_0001.HEIC')).toBe('IMG_0001.jpg');
  expect(jpegName('')).toBe('picture.jpg');
});

test('the words drop the references to the line’s own pictures and keep any other', () => {
  const text = `look\n![x.png](blob:${ID})\n![y](blob:${OTHER})`;
  expect(wordsWithoutPictures(text, [picture])).toBe(`look\n![y](blob:${OTHER})`);
  expect(wordsWithoutPictures(`![x.png](blob:${ID})`, [picture])).toBe('');
  expect(wordsWithoutPictures(text, [])).toBe(text);
});
