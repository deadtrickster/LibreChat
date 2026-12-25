import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { Skeleton } from '@librechat/client';
import { apiBaseUrl } from 'librechat-data-provider';
import { DialogImage, useInView } from '@librechat/chat/components';
import type { DialogImageEntry } from '@librechat/chat/components';
import type { TFile } from 'librechat-data-provider';
import type { GalleryMediaItem } from '~/utils/mediaGallery';
import { useGalleryMedia, useGalleryOpenStl } from '~/Providers/MediaGalleryContext';
import { cn, toAbsoluteFilePath } from '~/utils';
import { isAuthenticatedMediaPath, useMediaSrc } from '~/hooks/useMediaSrc';
import useLocalize from '~/hooks/useLocalize';
import { useImageSelection } from '~/selection/image/useImageSelection';
import type { ImageSelectionView } from '~/selection/image/useImageSelection';
import { useMessageContext } from '~/Providers/MessageContext';
import { isRouted } from '~/selection/store';

/** Max display height for chat images (Tailwind JIT class) */
export const IMAGE_MAX_H = 'max-h-[45vh]' as const;
/** Matches the `max-w-lg` Tailwind class on the wrapper button (32rem = 512px at 16px base) */
const IMAGE_MAX_W_PX = 512;

/** Caches image dimensions by src so remounts can reserve space */
const dimensionCache = new Map<string, { width: number; height: number }>();
/** Tracks URLs that have been fully painted — skip skeleton on remount */
const paintedUrls = new Set<string>();

/** Test-only: resets module-level caches */
export function _resetImageCaches(): void {
  dimensionCache.clear();
  paintedUrls.clear();
}

function computeHeightStyle(w: number, h: number): React.CSSProperties {
  return { height: `min(45vh, ${(h / w) * 100}vw, ${(h / w) * IMAGE_MAX_W_PX}px)` };
}

type ImageProps = {
  imagePath: string;
  altText: string;
  className?: string;
  alignRight?: boolean;
  args?: {
    prompt?: string;
    quality?: 'low' | 'medium' | 'high';
    size?: string;
    style?: string;
    [key: string]: unknown;
  };
  width?: number;
  height?: number;
  /** The stored file behind the picture: its id names it as selectable content. */
  fileId?: string;
  /** The bytes could not be read: the caller says so in the item's place. */
  onError?: () => void;
};

const NO_SELECTION: ImageSelectionView = {
  enabled: false,
  displaySrc: '',
  outlines: null,
  selectButton: null,
  strip: null,
  editor: null,
  onImageClick: () => false,
  onImageLoad: () => undefined,
  tapSelects: false,
};

/** A picture in a chat can be selected; one anywhere else (a composer preview) cannot. */
const Image = (props: ImageProps) => {
  const { conversationId } = useMessageContext();
  return isRouted(conversationId) ? (
    <SelectableImage {...props} />
  ) : (
    <ImageView {...props} selectable={NO_SELECTION} />
  );
};

/** A picture read with the app's credentials is selected on its object URL, read once on screen. */
function SelectableImage(props: ImageProps) {
  const [seen, setSeen] = useState(false);
  const path = useMemo(() => toAbsoluteFilePath(props.imagePath, apiBaseUrl()), [props.imagePath]);
  const authenticated = isAuthenticatedMediaPath(path);
  const { src: readSrc } = useMediaSrc(path, authenticated && seen);
  const src = authenticated ? readSrc : path;
  const selectable = useImageSelection({ src, alt: props.altText, fileId: props.fileId });
  return <ImageView {...props} selectable={selectable} onSeen={() => setSeen(true)} />;
}

const ImageView = ({
  imagePath,
  altText,
  className,
  alignRight = false,
  args,
  width,
  height,
  onError,
  selectable,
  onSeen,
}: ImageProps & { selectable: ImageSelectionView; onSeen?: () => void }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [galleryIndex, setGalleryIndex] = useState(0);
  /** Bumped when this instance's picture lands: the painted set is a cache, so the box has to hear
   *  it or the skeleton would sit over the picture until the next render. */
  const [, setPainted] = useState(0);
  /** The picture is asked for once it comes near the viewport; the button keeps its box until then. */
  const [triggerRef, inView] = useInView<HTMLButtonElement>('300px');
  const gallery = useGalleryMedia();
  const openStl = useGalleryOpenStl();
  const localize = useLocalize();

  /** Root-relative server paths (`/images/...` static, `/api/...` downloads and
   *  share routes) are resolved against the API base so they load under a
   *  subpath deployment. */
  const absoluteImageUrl = useMemo(() => toAbsoluteFilePath(imagePath, apiBaseUrl()), [imagePath]);

  /** The URL the browser loads: a picture the app must read with its own credentials arrives as an
   *  object URL once it is on screen, anything the browser may read as it stands is its own URL. */
  const { src, failed: refused } = useMediaSrc(absoluteImageUrl, inView);
  /** A read the app's own client refused is the caller's to say, in the item's own place. */
  useEffect(() => {
    if (refused) {
      onError?.();
    }
  }, [refused, onError]);
  useEffect(() => {
    if (inView) {
      onSeen?.();
    }
  }, [inView, onSeen]);

  const downloadSrc = useCallback(async (url: string, filename: string) => {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch image: ${response.status}`);
      }

      const blob = await response.blob();
      const objectUrl = window.URL.createObjectURL(blob);

      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename || 'image.png';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      window.URL.revokeObjectURL(objectUrl);
    } catch (error) {
      console.error('Download failed:', error);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename || 'image.png';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  }, []);

  /** A stored edit's version wins; else the bytes as read, once they are here. */
  const shownUrl = selectable.displaySrc || src;

  const downloadImage = () => downloadSrc(shownUrl || absoluteImageUrl, altText);

  /** The clicked image opens the conversation's gallery; an image outside a
   *  conversation (composer, preview) opens alone. */
  const galleryPosition = useMemo(
    () => gallery.findIndex((item) => item.src === absoluteImageUrl),
    [gallery, absoluteImageUrl],
  );
  const dialogItems = useMemo(() => {
    const entries: GalleryMediaItem[] =
      galleryPosition >= 0 ? gallery : [{ src: absoluteImageUrl, alt: altText }];
    return entries.map<DialogImageEntry>((item) => ({
      src: item.src === absoluteImageUrl && shownUrl ? shownUrl : item.src,
      alt: item.src === absoluteImageUrl ? altText : item.alt,
      /* A model slide's picture is its thumbnail: the viewer carries the real download. */
      download: item.stl
        ? null
        : () =>
            downloadSrc(
              item.src === absoluteImageUrl && shownUrl ? shownUrl : item.src,
              item.alt || altText,
            ),
      args: item.src === absoluteImageUrl ? args : undefined,
      action: item.stl
        ? {
            label: localize('com_ui_stl_open_viewer'),
            onClick: () => openStl(item.stl as Partial<TFile>),
          }
        : undefined,
    }));
  }, [
    gallery,
    galleryPosition,
    absoluteImageUrl,
    shownUrl,
    altText,
    args,
    downloadSrc,
    localize,
    openStl,
  ]);

  const openGallery = () => {
    setGalleryIndex(galleryPosition >= 0 ? galleryPosition : 0);
    setIsOpen(true);
  };

  useEffect(() => {
    if (width && height && absoluteImageUrl) {
      dimensionCache.set(absoluteImageUrl, { width, height });
    }
  }, [absoluteImageUrl, width, height]);

  const dims = width && height ? { width, height } : dimensionCache.get(absoluteImageUrl);
  const hasDimensions = !!(dims?.width && dims?.height);
  const heightStyle = hasDimensions ? computeHeightStyle(dims.width, dims.height) : undefined;
  const showSkeleton = hasDimensions && (!inView || !paintedUrls.has(absoluteImageUrl));

  return (
    <div className={alignRight ? 'ms-auto' : undefined} data-testid="chat-image">
      <div className="group relative w-full max-w-lg">
        <button
          ref={triggerRef}
          type="button"
          aria-label={`View ${altText} in dialog`}
          aria-haspopup="dialog"
          onClick={(event) => {
            if (!selectable.onImageClick(event)) {
              openGallery();
            }
          }}
          className={cn(
            'border-border-light text-text-secondary-alt relative mt-1 w-full max-w-lg cursor-pointer overflow-hidden rounded-lg border shadow-md transition-shadow',
            /* An outline, not a ring: the ring's shadow merged into the card's own and did not show. */
            'focus-visible:outline-text-primary focus:outline-hidden focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-solid',
            className,
          )}
          style={heightStyle}
        >
          {showSkeleton && <Skeleton className="absolute inset-0" aria-hidden="true" />}
          <span className={cn('relative block', hasDimensions ? 'size-full' : 'w-fit max-w-full')}>
            <img
              alt={altText}
              src={inView && shownUrl ? shownUrl : undefined}
              onLoad={(event) => {
                paintedUrls.add(absoluteImageUrl);
                setPainted((count) => count + 1);
                selectable.onImageLoad(event);
              }}
              onError={onError}
              className={cn(
                'relative block text-transparent',
                hasDimensions
                  ? 'size-full object-contain'
                  : cn('h-auto w-auto max-w-full', IMAGE_MAX_H),
              )}
            />
            {selectable.outlines}
          </span>
        </button>
        {selectable.selectButton}
      </div>
      {selectable.strip}
      <DialogImage
        isOpen={isOpen}
        onOpenChange={setIsOpen}
        src={shownUrl || absoluteImageUrl}
        downloadImage={downloadImage}
        args={args}
        triggerRef={triggerRef}
        items={dialogItems}
        index={galleryIndex}
      />
      {selectable.editor}
    </div>
  );
};

export default Image;
