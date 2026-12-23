import { useCallback, useMemo, useState } from 'react';
import { DialogImage } from '@librechat/chat/components';
import type { DialogImageEntry } from '@librechat/chat/components';
import type { LetibotMediaContract, LetibotMediaItem } from 'librechat-data-provider';
import { useInView } from '~/components/Chat/Messages/Content/Stl/useInView';
import { triggerDownload } from '~/utils';
import { MediaImage } from './MediaImage';
import type { MediaReady } from './MediaImage';
import { MediaFile } from './MediaFile';
import { MediaModel, isDrawableModel } from './MediaModel';
import { MediaVideo } from './MediaVideo';

/**
 * The media fence under a tool row: pictures as thumbnails that open the gallery, a model in the
 * 3D viewer, a video, a file as a download row. Nothing is fetched until the row scrolls into
 * view, and a refusal is one quiet line where the item would be. The pictures of one row share
 * the lightbox, so it pages between them.
 */
export default function MediaCard({
  media,
  endpoint,
  model,
}: {
  media: LetibotMediaContract;
  endpoint: string;
  model: string;
}) {
  const [ref, inView] = useInView<HTMLDivElement>('300px');
  const [ready, setReady] = useState<Record<string, MediaReady>>({});
  const [opened, setOpened] = useState<string | null>(null);

  const register = useCallback((id: string, value: MediaReady | null) => {
    setReady((prev) => {
      if (prev[id] === value || (!value && !prev[id])) {
        return prev;
      }
      const next = { ...prev };
      if (value) {
        next[id] = value;
      } else {
        delete next[id];
      }
      return next;
    });
  }, []);

  const images = useMemo(() => media.items.filter((item) => item.kind === 'image'), [media.items]);
  const entries = useMemo<DialogImageEntry[]>(
    () =>
      images.flatMap((item) => {
        const found = ready[item.id];
        return found
          ? [
              {
                src: found.url,
                alt: item.name,
                download: () => downloadBlobUrl(found.url, item.name),
              },
            ]
          : [];
      }),
    [images, ready],
  );
  const index = opened ? entries.findIndex((entry) => entry.src === ready[opened]?.url) : -1;

  if (media.items.length === 0) {
    return null;
  }

  return (
    <div
      ref={ref}
      data-testid="letibot-media"
      data-call-id={media.call_id}
      data-in-view={inView ? 'true' : 'false'}
      className="not-prose flex max-w-full min-w-0 flex-wrap items-start gap-2"
    >
      {media.items.map((item, position) => (
        <MediaItem
          key={`${item.id}-${position}`}
          item={item}
          endpoint={endpoint}
          model={model}
          active={inView}
          register={item.kind === 'image' ? register : undefined}
          onOpen={item.kind === 'image' ? () => setOpened(item.id) : undefined}
        />
      ))}
      <DialogImage
        isOpen={index >= 0}
        onOpenChange={(open) => {
          if (!open) {
            setOpened(null);
          }
        }}
        src={index >= 0 ? entries[index].src : undefined}
        title={index >= 0 ? entries[index].alt : undefined}
        downloadImage={() => {
          if (index >= 0) {
            entries[index].download?.();
          }
        }}
        items={entries}
        index={Math.max(index, 0)}
      />
    </div>
  );
}

function MediaItem({
  item,
  endpoint,
  model,
  active,
  register,
  onOpen,
}: {
  item: LetibotMediaItem;
  endpoint: string;
  model: string;
  active: boolean;
  register?: (id: string, value: MediaReady | null) => void;
  onOpen?: () => void;
}) {
  switch (item.kind) {
    case 'image':
      return (
        <MediaImage
          item={item}
          endpoint={endpoint}
          model={model}
          active={active}
          register={register}
          onOpen={onOpen}
        />
      );
    case 'video':
      return <MediaVideo item={item} endpoint={endpoint} model={model} active={active} />;
    case 'model':
      return isDrawableModel(item) ? (
        <MediaModel item={item} endpoint={endpoint} model={model} active={active} />
      ) : (
        <MediaFile item={item} endpoint={endpoint} model={model} />
      );
    default:
      return <MediaFile item={item} endpoint={endpoint} model={model} />;
  }
}

/** A blob URL is saved under its own name, and the copy the browser took is released after it. */
async function downloadBlobUrl(src: string, filename: string): Promise<void> {
  const copy = URL.createObjectURL(await (await fetch(src)).blob());
  triggerDownload(copy, filename);
}
