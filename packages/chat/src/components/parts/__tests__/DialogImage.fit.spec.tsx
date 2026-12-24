/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import DialogImage, { fitWidth } from '../DialogImage';

jest.mock('@librechat/client', () => {
  const actual = jest.requireActual<typeof import('@librechat/client')>('@librechat/client');
  return {
    ...actual,
    useLocalize: () => (key: string) => key,
    useRemScale: () => 1,
    useMediaQuery: () => false,
  };
});

describe('DialogImage fit and details', () => {
  it('fits an image of any size to the stage by its aspect', () => {
    expect(fitWidth(96, 64)).toBe('min(100%, calc(85vh * 1.5))');
    expect(fitWidth(0, 64)).toBeUndefined();
  });

  it('sizes a loaded image to the stage instead of its natural size', () => {
    render(
      <DialogImage isOpen onOpenChange={jest.fn()} src="/small.png" downloadImage={jest.fn()} />,
    );
    const img = document.querySelector('[data-current="true"] img') as HTMLImageElement;
    Object.defineProperty(img, 'naturalWidth', { value: 96 });
    Object.defineProperty(img, 'naturalHeight', { value: 64 });
    fireEvent.load(img);
    /* jsdom folds the calc: 85vh x 1.5. */
    expect(img.style.width).toBe('min(100%, 127.5vh)');
  });

  it('keeps the closed details panel out of reach, so one details toggle is tabbable', () => {
    render(
      <DialogImage isOpen onOpenChange={jest.fn()} src="/small.png" downloadImage={jest.fn()} />,
    );
    const panel = document.querySelector('[data-side-panel]') as HTMLElement;
    expect(panel.className).toContain('invisible');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_show_image_details' }));
    expect(panel.className).not.toContain('invisible');
  });
});
