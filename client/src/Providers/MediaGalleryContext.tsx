import { Suspense, lazy, createContext, useCallback, useContext, useMemo, useState } from 'react';
import { apiBaseUrl } from 'librechat-data-provider';
import type { TFile, TMessage } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { GalleryMediaItem } from '~/utils/mediaGallery';
import {
  getStlThumbnail,
  stlThumbnailKey,
} from '~/components/Chat/Messages/Content/Stl/thumbnails';
import { collectGalleryMedia } from '~/utils/mediaGallery';
import { getCachedPreview } from '~/utils/previewCache';
import { toAbsoluteFilePath } from '~/utils/media';

/** Only a reader who opens a model slide pays for the viewer's imports. */
const StlModelDialog = lazy(() => import('~/components/Chat/Messages/Content/Stl/StlModelDialog'));

const EMPTY_GALLERY: GalleryMediaItem[] = [];
const noopOpen = () => undefined;

const MediaGalleryContext = createContext<GalleryMediaItem[]>(EMPTY_GALLERY);
/** Opens one model from the gallery in the app's 3D viewer. */
const GalleryStlContext = createContext<(file: Partial<TFile>) => void>(noopOpen);

/** The images of one conversation, in message order, for the lightbox gallery.
 *  Mounted over the message list; images outside it fall back to a one-image gallery. */
export function MediaGalleryProvider({
  messages,
  children,
}: {
  messages: readonly TMessage[] | null | undefined;
  children: ReactNode;
}) {
  const [stlFile, setStlFile] = useState<Partial<TFile> | null>(null);
  const items = useMemo(
    () =>
      collectGalleryMedia(messages, {
        resolve: (src) => toAbsoluteFilePath(src, apiBaseUrl()),
        previewFor: (fileId) => (fileId ? getCachedPreview(fileId) : undefined),
        stlPosterFor: (file) => getStlThumbnail(stlThumbnailKey(file)) ?? undefined,
      }),
    [messages],
  );
  const openStl = useCallback((file: Partial<TFile>) => setStlFile(file), []);
  const handleOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setStlFile(null);
    }
  }, []);

  return (
    <MediaGalleryContext.Provider value={items}>
      <GalleryStlContext.Provider value={openStl}>
        {children}
        {stlFile && (
          <Suspense fallback={null}>
            <StlModelDialog file={stlFile} open onOpenChange={handleOpenChange} />
          </Suspense>
        )}
      </GalleryStlContext.Provider>
    </MediaGalleryContext.Provider>
  );
}

/** The conversation's gallery items, or an empty list outside a conversation. */
export function useGalleryMedia(): GalleryMediaItem[] {
  return useContext(MediaGalleryContext);
}

/** Opens a model slide's STL in the viewer; a no-op outside the gallery. */
export function useGalleryOpenStl(): (file: Partial<TFile>) => void {
  return useContext(GalleryStlContext);
}
