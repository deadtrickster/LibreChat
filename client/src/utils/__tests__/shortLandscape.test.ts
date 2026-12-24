import { isShortLandscapeViewport, SHORT_LANDSCAPE_MAX_HEIGHT } from '../breakpoints';

/** The queries the page was asked, answered as a viewport of the given size would. */
function viewport(width: number, height: number) {
  const asked: string[] = [];
  window.matchMedia = ((query: string) => {
    asked.push(query);
    const maxHeight = Number(/max-height: ([\d.]+)px/.exec(query)?.[1] ?? Infinity);
    const landscape = query.includes('orientation: landscape') ? width > height : true;
    return { matches: height <= maxHeight && landscape } as MediaQueryList;
  }) as typeof window.matchMedia;
  return asked;
}

describe('isShortLandscapeViewport', () => {
  const original = window.matchMedia;
  afterEach(() => {
    window.matchMedia = original;
  });

  it.each([
    [882, 344, true],
    [915, 412, true],
    [844, 390, true],
    [1440, 900, false],
    [390, 844, false],
    [1024, 768, false],
  ])('%ix%i is a phone held sideways: %s', (width, height, short) => {
    viewport(width, height);
    expect(isShortLandscapeViewport()).toBe(short);
  });

  it('asks in the page rem, like the drawer breakpoint', () => {
    const asked = viewport(882, 344);
    isShortLandscapeViewport();
    expect(asked[0]).toContain(`max-height: ${SHORT_LANDSCAPE_MAX_HEIGHT}px`);
  });
});
