import React from 'react';
import { render as rtlRender, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TMessage } from 'librechat-data-provider';
import { MediaGalleryProvider } from '~/Providers/MediaGalleryContext';
import Image, { _resetImageCaches } from '../Image';

const idleQueries = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
const render = (ui: React.ReactElement) =>
  rtlRender(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={idleQueries}>{children}</QueryClientProvider>
    ),
  });

jest.mock('~/utils', () => ({
  cn: (...classes: (string | boolean | undefined | null)[]) =>
    classes
      .flat(Infinity)
      .filter((c): c is string => typeof c === 'string' && c.length > 0)
      .join(' '),
  toAbsoluteFilePath:
    jest.requireActual<typeof import('~/utils/media')>('~/utils/media').toAbsoluteFilePath,
  getCachedPreview: () => undefined,
}));

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  apiBaseUrl: () => '',
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    key === 'com_ui_view_image_in_dialog' ? `View ${values?.[0]} in dialog` : key,
  Skeleton: ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div data-testid="skeleton" className={className} {...props} />
  ),
}));

/* The gallery belongs to a picture in a chat; elsewhere the package image draws it. */
jest.mock('~/selection/store', () => ({
  ...jest.requireActual('~/selection/store'),
  isRouted: () => true,
}));

jest.mock('@librechat/chat/components', () => ({
  ...jest.requireActual('@librechat/chat/components'),
  DialogImage: ({
    isOpen,
    src,
    items,
    index = 0,
  }: {
    isOpen: boolean;
    src?: string;
    items?: { src: string }[];
    index?: number;
  }) =>
    isOpen ? (
      <div
        data-testid="dialog-image"
        data-src={items?.[index]?.src ?? src}
        data-index={String(index)}
        data-count={String(items?.length ?? 1)}
      />
    ) : null,
}));

const messages = [
  {
    messageId: 'u1',
    isCreatedByUser: true,
    files: [
      { file_id: 'f1', filename: 'a.png', type: 'image/png', filepath: '/images/a.png' },
      { file_id: 'f2', filename: 'b.png', type: 'image/png', filepath: '/images/b.png' },
    ],
  },
  {
    messageId: 'a1',
    attachments: [
      { file_id: 'f3', filename: 'c.png', filepath: '/images/c.png', toolCallId: 'tc1' },
    ],
  },
] as unknown as TMessage[];

describe('Image gallery', () => {
  beforeEach(() => {
    _resetImageCaches();
  });

  it("opens the gallery at the clicked image's position", () => {
    render(
      <MediaGalleryProvider messages={messages}>
        <Image imagePath="/images/a.png" altText="a" />
        <Image imagePath="/images/c.png" altText="c" />
      </MediaGalleryProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'View c in dialog' }));

    const dialog = screen.getByTestId('dialog-image');
    expect(dialog).toHaveAttribute('data-src', '/images/c.png');
    expect(dialog).toHaveAttribute('data-index', '2');
    expect(dialog).toHaveAttribute('data-count', '3');
  });

  it('opens the first gallery image when the image is outside the conversation', () => {
    render(<Image imagePath="/images/standalone.png" altText="standalone" />);

    fireEvent.click(screen.getByRole('button', { name: 'View standalone in dialog' }));

    const dialog = screen.getByTestId('dialog-image');
    expect(dialog).toHaveAttribute('data-src', '/images/standalone.png');
    expect(dialog).toHaveAttribute('data-index', '0');
    expect(dialog).toHaveAttribute('data-count', '1');
  });
});
