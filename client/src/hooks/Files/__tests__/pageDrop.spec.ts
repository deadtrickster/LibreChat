import { fileFromImageUrl, inPageImageUrl, isOverComposer, usableDroppedFiles } from '../pageDrop';

const BASE = 'https://chat.example.test/c/abc';

const transfer = (data: Record<string, string>) => ({
  getData: (type: string) => data[type] ?? '',
});

describe('usableDroppedFiles', () => {
  it('keeps files with bytes and drops empty ones', () => {
    const full = new File(['abc'], 'a.png', { type: 'image/png' });
    const empty = new File([], 'b.png', { type: 'image/png' });
    expect(usableDroppedFiles([full, empty])).toEqual([full]);
    expect(usableDroppedFiles([])).toEqual([]);
    expect(usableDroppedFiles(undefined)).toEqual([]);
  });
});

describe('inPageImageUrl', () => {
  it('reads the image of a dragged <img> on this origin', () => {
    expect(
      inPageImageUrl(
        transfer({ 'text/html': '<img alt="x" src="/images/u1/cat.png?a=1&amp;b=2">' }),
        BASE,
      ),
    ).toBe('https://chat.example.test/images/u1/cat.png?a=1&b=2');
  });

  it('falls back to the uri list, skipping comments', () => {
    expect(
      inPageImageUrl(
        transfer({ 'text/uri-list': '# comment\nhttps://chat.example.test/i.png' }),
        BASE,
      ),
    ).toBe('https://chat.example.test/i.png');
  });

  it('accepts blob and data addresses', () => {
    expect(
      inPageImageUrl(transfer({ 'text/uri-list': 'blob:https://chat.example.test/1' }), BASE),
    ).toBe('blob:https://chat.example.test/1');
  });

  it('refuses another origin and a drag with nothing', () => {
    expect(
      inPageImageUrl(transfer({ 'text/uri-list': 'https://elsewhere.test/i.png' }), BASE),
    ).toBeNull();
    expect(inPageImageUrl(transfer({}), BASE)).toBeNull();
    expect(inPageImageUrl(undefined, BASE)).toBeNull();
  });
});

describe('isOverComposer', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('is true only inside the composer form', () => {
    document.body.innerHTML = '<form id="f"><div data-testid="composer-surface"></div></form>';
    const form = document.getElementById('f') as HTMLFormElement;
    form.getBoundingClientRect = () =>
      ({ left: 100, right: 500, top: 600, bottom: 700 }) as DOMRect;
    expect(isOverComposer({ x: 200, y: 650 })).toBe(true);
    expect(isOverComposer({ x: 200, y: 300 })).toBe(false);
    expect(isOverComposer(null)).toBe(false);
  });
});

describe('fileFromImageUrl', () => {
  const respond = (blob: Blob, ok = true) =>
    jest
      .fn()
      .mockResolvedValue({ ok, blob: () => Promise.resolve(blob) }) as unknown as typeof fetch;

  it('makes a named image file from the address', async () => {
    const file = await fileFromImageUrl(
      'https://chat.example.test/images/u1/cat',
      respond(new Blob(['png'], { type: 'image/png' })),
    );
    expect(file?.name).toBe('cat.png');
    expect(file?.type).toBe('image/png');
    expect(file?.size).toBe(3);
  });

  it('refuses what is not an image, or failed', async () => {
    expect(
      await fileFromImageUrl(
        'https://chat.example.test/x',
        respond(new Blob(['<html>'], { type: 'text/html' })),
      ),
    ).toBeNull();
    expect(
      await fileFromImageUrl(
        'https://chat.example.test/x.png',
        respond(new Blob(['png'], { type: 'image/png' }), false),
      ),
    ).toBeNull();
  });
});
