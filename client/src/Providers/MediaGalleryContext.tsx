import { createContext, useContext, useMemo } from 'react';
import { apiBaseUrl } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { collectGalleryMedia } from '~/utils/mediaGallery';
import type { GalleryMediaItem } from '~/utils/mediaGallery';
import { getCachedPreview } from '~/utils/previewCache';
import { toAbsoluteFilePath } from '~/utils/media';

const EMPTY_GALLERY: GalleryMediaItem[] = [];

const MediaGalleryContext = createContext<GalleryMediaItem[]>(EMPTY_GALLERY);

/** The images of one conversation, in message order, for the lightbox gallery.
 *  Mounted over the message list; images outside it fall back to a one-image gallery. */
export function MediaGalleryProvider({
  messages,
  children,
}: {
  messages: readonly TMessage[] | null | undefined;
  children: ReactNode;
}) {
  const items = useMemo(
    () =>
      collectGalleryMedia(messages, {
        resolve: (src) => toAbsoluteFilePath(src, apiBaseUrl()),
        previewFor: (fileId) => (fileId ? getCachedPreview(fileId) : undefined),
      }),
    [messages],
  );
  return <MediaGalleryContext.Provider value={items}>{children}</MediaGalleryContext.Provider>;
}

/** The conversation's gallery items, or an empty list outside a conversation. */
export function useGalleryMedia(): GalleryMediaItem[] {
  return useContext(MediaGalleryContext);
}
