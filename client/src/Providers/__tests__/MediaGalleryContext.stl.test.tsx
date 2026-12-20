import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';
import { MediaGalleryProvider, useGalleryMedia, useGalleryOpenStl } from '../MediaGalleryContext';
import {
  clearStlThumbnails,
  setStlThumbnail,
} from '~/components/Chat/Messages/Content/Stl/thumbnails';

jest.mock('~/components/Chat/Messages/Content/Stl/StlModelDialog', () => ({
  __esModule: true,
  default: ({ file, open }: { file: { filename?: string } | null; open: boolean }) =>
    open && file ? <div data-testid="stl-model-dialog">{file.filename}</div> : null,
}));

jest.mock('~/utils/previewCache', () => ({ getCachedPreview: () => undefined }));
jest.mock('~/utils/media', () => ({ toAbsoluteFilePath: (path: string) => path }));
jest.mock('~/utils/stl', () => ({
  isStlFile: (file: { filename?: string }) => Boolean(file?.filename?.endsWith('.stl')),
}));

function GalleryProbe() {
  const items = useGalleryMedia();
  const openStl = useGalleryOpenStl();
  return (
    <div>
      {items.map((item) => (
        <button
          key={item.alt}
          onClick={() => item.stl && openStl(item.stl)}
          data-testid={`slide-${item.alt}`}
          data-src={item.src}
        >
          {item.alt}
        </button>
      ))}
    </div>
  );
}

const messages = [
  {
    messageId: 'u1',
    files: [
      { file_id: 'stl-1', filename: 'bracket.stl', type: 'application/octet-stream' },
      { file_id: 'png-1', filename: 'photo.png', type: 'image/png', filepath: '/images/p.png' },
    ],
  },
] as unknown as TMessage[];

beforeEach(() => {
  clearStlThumbnails();
});

describe('MediaGalleryProvider with an STL in the conversation', () => {
  it('puts a model slide in the gallery using the cached thumbnail', () => {
    setStlThumbnail('stl-1', 'data:image/png;base64,thumb');
    render(
      <MediaGalleryProvider messages={messages}>
        <GalleryProbe />
      </MediaGalleryProvider>,
    );

    expect(screen.getByTestId('slide-photo.png')).toHaveAttribute('data-src', '/images/p.png');
    expect(screen.getByTestId('slide-bracket.stl')).toHaveAttribute(
      'data-src',
      'data:image/png;base64,thumb',
    );
  });

  it('opens the 3D viewer for the model a slide stands for', async () => {
    render(
      <MediaGalleryProvider messages={messages}>
        <GalleryProbe />
      </MediaGalleryProvider>,
    );

    expect(screen.queryByTestId('stl-model-dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('slide-bracket.stl'));
    expect(await screen.findByTestId('stl-model-dialog')).toHaveTextContent('bracket.stl');
  });
});
