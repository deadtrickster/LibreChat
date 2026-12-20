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

function renderGallery(items: Parameters<typeof DialogImage>[0]['items'], index = 0) {
  return render(
    <DialogImage
      isOpen
      onOpenChange={jest.fn()}
      items={items}
      index={index}
      downloadImage={jest.fn()}
    />,
  );
}

describe('DialogImage slide actions', () => {
  it('draws a labelled action for the current slide and calls it', () => {
    const onClick = jest.fn();
    renderGallery(
      [
        { src: '/images/one.png', alt: 'one' },
        { src: '/images/model.png', alt: 'part.stl', action: { label: 'Open 3D viewer', onClick } },
      ],
      1,
    );

    const action = screen.getByRole('button', { name: 'Open 3D viewer' });
    fireEvent.click(action);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('hides the action on a slide that has none', () => {
    renderGallery(
      [
        { src: '/images/one.png', alt: 'one' },
        {
          src: '/images/model.png',
          alt: 'part.stl',
          action: { label: 'Open 3D viewer', onClick: jest.fn() },
        },
      ],
      0,
    );

    expect(screen.queryByRole('button', { name: 'Open 3D viewer' })).not.toBeInTheDocument();
  });

  it('hides the download button for a slide whose download is null', () => {
    renderGallery([{ src: '/images/model.png', alt: 'part.stl', download: null }]);

    expect(screen.queryByRole('button', { name: 'com_ui_download' })).not.toBeInTheDocument();
  });

  it('keeps the download button for an ordinary image', () => {
    const download = jest.fn();
    renderGallery([{ src: '/images/one.png', alt: 'one', download }]);

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_download' }));
    expect(download).toHaveBeenCalledTimes(1);
  });
});
