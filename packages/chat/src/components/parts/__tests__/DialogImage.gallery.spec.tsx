/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import DialogImage from '../DialogImage';

jest.mock('@librechat/client', () => {
  const actual = jest.requireActual<typeof import('@librechat/client')>('@librechat/client');
  return {
    ...actual,
    useLocalize: () => (key: string) => key,
    useRemScale: () => 1,
    useMediaQuery: () => false,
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

function currentSrc(): string | null {
  return (
    screen.getByTestId('dialog-image-surface').querySelector('img')?.getAttribute('src') ?? null
  );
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
