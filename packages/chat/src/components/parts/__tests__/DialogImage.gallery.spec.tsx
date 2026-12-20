/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import DialogImage from '../DialogImage';

jest.mock('@librechat/client', () => {
  const actual = jest.requireActual<typeof import('@librechat/client')>('@librechat/client');
  return {
    ...actual,
    useLocalize: () => (key: string) => key,
    useRemScale: () => 1,
    useMediaQuery: (query: string) =>
      Boolean((globalThis as { reduceMotion?: boolean }).reduceMotion) &&
      String(query).includes('prefers-reduced-motion'),
  };
});

const items = [
  { src: '/images/one.png', alt: 'one' },
  { src: '/images/two.png', alt: 'two' },
  { src: '/images/three.png', alt: 'three' },
];

function renderGallery(index = 0) {
  const onIndexChange = jest.fn();
  const view = render(
    <DialogImage
      isOpen
      onOpenChange={jest.fn()}
      items={items}
      index={index}
      onIndexChange={onIndexChange}
      downloadImage={jest.fn()}
    />,
  );
  return { ...view, onIndexChange };
}

function slideImages(): HTMLImageElement[] {
  return screen
    .getAllByTestId('dialog-image-slide')
    .map((slide) => slide.querySelector('img'))
    .filter((img): img is HTMLImageElement => img != null);
}

function slideSrcs(): (string | null)[] {
  return slideImages().map((img) => img.getAttribute('src'));
}

function currentSlide(): HTMLElement {
  const slide = screen.getByTestId('dialog-image-surface').querySelector('[data-current="true"]');
  if (!(slide instanceof HTMLElement)) {
    throw new Error('no current slide');
  }
  return slide;
}

function currentSrc(): string | null {
  return currentSlide().querySelector('img')?.getAttribute('src') ?? null;
}

function track(): HTMLElement {
  return screen.getByTestId('media-gallery-track');
}

/** jsdom lays nothing out, so the slide animation needs a stage width to move across. */
function withStageWidth(px: number) {
  return jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(px as never);
}

describe('DialogImage gallery', () => {
  it('opens at the clicked index and shows a position counter', () => {
    renderGallery(1);

    expect(currentSrc()).toBe('/images/two.png');
    expect(screen.getByTestId('media-gallery-counter')).toHaveTextContent('2 / 3');
  });

  it('moves to the next and previous image with the buttons', () => {
    const { onIndexChange } = renderGallery(1);

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_next' }));
    expect(onIndexChange).toHaveBeenLastCalledWith(2);
    expect(currentSrc()).toBe('/images/three.png');
    expect(screen.getByTestId('media-gallery-counter')).toHaveTextContent('3 / 3');

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_prev' }));
    expect(onIndexChange).toHaveBeenLastCalledWith(1);
    expect(currentSrc()).toBe('/images/two.png');
  });

  it('moves with the arrow keys and stops at both ends', () => {
    const { onIndexChange } = renderGallery(0);

    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    expect(onIndexChange).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(currentSrc()).toBe('/images/two.png');

    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(currentSrc()).toBe('/images/three.png');

    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(onIndexChange).toHaveBeenLastCalledWith(2);
    expect(currentSrc()).toBe('/images/three.png');
    expect(screen.getByTestId('media-gallery-counter')).toHaveTextContent('3 / 3');
  });

  it('disables the buttons at the ends of the gallery', () => {
    renderGallery(0);
    expect(screen.getByRole('button', { name: 'com_ui_prev' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'com_ui_next' })).not.toBeDisabled();
  });

  it('moves on a horizontal swipe and ignores a short or vertical drag', () => {
    const { onIndexChange } = renderGallery(1);
    const surface = screen.getByTestId('dialog-image-surface');

    const swipe = (from: [number, number], to: [number, number]) => {
      const fromTouch = { clientX: from[0], clientY: from[1] };
      const toTouch = { clientX: to[0], clientY: to[1] };
      fireEvent.touchStart(surface, {
        touches: [fromTouch],
        targetTouches: [fromTouch],
        changedTouches: [fromTouch],
      });
      fireEvent.touchEnd(surface, {
        touches: [],
        targetTouches: [],
        changedTouches: [toTouch],
      });
    };

    swipe([220, 100], [100, 104]);
    expect(currentSrc()).toBe('/images/three.png');

    swipe([100, 100], [220, 100]);
    expect(currentSrc()).toBe('/images/two.png');

    const calls = onIndexChange.mock.calls.length;
    swipe([200, 100], [185, 100]);
    swipe([200, 100], [202, 300]);
    expect(onIndexChange).toHaveBeenCalledTimes(calls);
    expect(currentSrc()).toBe('/images/two.png');
  });

  it('shows no navigation for a single image', () => {
    render(
      <DialogImage
        isOpen
        onOpenChange={jest.fn()}
        src="/images/one.png"
        downloadImage={jest.fn()}
      />,
    );

    expect(screen.queryByTestId('media-gallery-counter')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_next' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_prev' })).not.toBeInTheDocument();
  });

  it('downloads the image the gallery is showing', () => {
    const downloadImage = jest.fn();
    render(
      <DialogImage
        isOpen
        onOpenChange={jest.fn()}
        items={[
          { src: '/images/one.png', download: jest.fn() },
          { src: '/images/two.png', download: downloadImage },
        ]}
        index={1}
        onIndexChange={jest.fn()}
        downloadImage={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_download' }));
    expect(downloadImage).toHaveBeenCalledTimes(1);
  });
});

describe('DialogImage gallery slides', () => {
  afterEach(() => {
    delete (globalThis as { reduceMotion?: boolean }).reduceMotion;
    delete (HTMLImageElement.prototype as { decode?: unknown }).decode;
  });

  it('keeps three slides mounted, one per previous, current and next image', () => {
    renderGallery(1);

    expect(slideSrcs()).toEqual(['/images/one.png', '/images/two.png', '/images/three.png']);
    expect(currentSrc()).toBe('/images/two.png');
    expect(currentSlide()).toHaveAttribute('data-src', '/images/two.png');
  });

  it('reuses the next slide element as the current one instead of recreating it', () => {
    renderGallery(1);
    const nextImage = slideImages().find((img) => img.getAttribute('src') === '/images/three.png');
    expect(nextImage).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_next' }));

    expect(currentSrc()).toBe('/images/three.png');
    expect(currentSlide().querySelector('img')).toBe(nextImage);
    expect(nextImage?.getAttribute('src')).toBe('/images/three.png');
    expect(slideSrcs()).toEqual(['/images/two.png', '/images/three.png']);
  });

  it('holds the old frame until the next image has decoded', async () => {
    const pending: (() => void)[] = [];
    Object.defineProperty(HTMLImageElement.prototype, 'decode', {
      configurable: true,
      value: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            pending.push(resolve);
          }),
      ),
    });
    const { onIndexChange } = renderGallery(0);

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_next' }));
    expect(currentSrc()).toBe('/images/one.png');
    expect(screen.getByTestId('media-gallery-counter')).toHaveTextContent('1 / 3');
    expect(onIndexChange).not.toHaveBeenCalled();

    await act(async () => {
      pending.splice(0).forEach((resolve) => resolve());
      await Promise.resolve();
    });

    expect(currentSrc()).toBe('/images/two.png');
    expect(screen.getByTestId('media-gallery-counter')).toHaveTextContent('2 / 3');
    expect(onIndexChange).toHaveBeenLastCalledWith(1);
  });

  it('drags the track with the finger and slides to the neighbour on release', () => {
    const { onIndexChange } = renderGallery(1);
    const surface = screen.getByTestId('dialog-image-surface');
    const start = { clientX: 220, clientY: 100 };
    const moved = { clientX: 150, clientY: 104 };

    fireEvent.touchStart(surface, {
      touches: [start],
      targetTouches: [start],
      changedTouches: [start],
    });
    fireEvent.touchMove(surface, {
      touches: [moved],
      targetTouches: [moved],
      changedTouches: [moved],
    });
    expect(track().style.transform).toContain('-70px');

    fireEvent.touchEnd(surface, {
      touches: [],
      targetTouches: [],
      changedTouches: [{ clientX: 150, clientY: 104 }],
    });
    expect(currentSrc()).toBe('/images/three.png');
    expect(onIndexChange).toHaveBeenLastCalledWith(2);
  });

  it('slides the track to the neighbour and re-centres it', async () => {
    withStageWidth(600);
    renderGallery(1);

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_next' }));
    expect(track().style.transform).toContain('600px');
    expect(currentSrc()).toBe('/images/three.png');

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });

    expect(track().style.transform).toContain('0px');
    expect(track().className).toContain('transition-transform');
  });

  it('moves without animating when the reader prefers reduced motion', () => {
    withStageWidth(600);
    (globalThis as { reduceMotion?: boolean }).reduceMotion = true;
    renderGallery(1);

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_next' }));

    expect(currentSrc()).toBe('/images/three.png');
    expect(track().style.transform).toContain('0px');
    expect(track().style.transform).not.toContain('600px');
    expect(track().className).toContain('transition-none');
  });
});
