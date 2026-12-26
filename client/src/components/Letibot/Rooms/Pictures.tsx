import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { DialogImage, useInView } from '@librechat/chat/components';
import type { DialogImageEntry } from '@librechat/chat/components';
import { cn, Skeleton } from '@librechat/client';
import { useLocalize } from '~/hooks';
import { useMediaSrc } from '~/hooks/useMediaSrc';
import { letibotRoomBlobUrl } from '~/data-provider/Letibot/rooms';
import type { LetibotRoomAttachment } from '~/data-provider/Letibot/rooms';

function download(src: string, name: string) {
  const link = document.createElement('a');
  link.href = src;
  link.download = name || 'picture';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/** One thumbnail. Its bytes are asked for once it nears the screen, and its box is held by the
 *  shape the store measured, so a picture landing does not move the lines under it. */
function Picture({
  endpoint,
  picture,
  onSrc,
  onOpen,
  single,
}: {
  endpoint: string;
  picture: LetibotRoomAttachment;
  onSrc: (id: string, src: string) => void;
  onOpen: () => void;
  /** One picture keeps its shape; several share a grid of squares. */
  single: boolean;
}) {
  const localize = useLocalize();
  const [ref, inView] = useInView<HTMLButtonElement>('300px');
  const { src, failed } = useMediaSrc(letibotRoomBlobUrl(endpoint, picture.id), inView);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (src !== '') {
      onSrc(picture.id, src);
    }
  }, [src, picture.id, onSrc]);
  const name = picture.name || localize('com_ui_letibot_rooms_picture');
  const ratio = picture.w && picture.h ? `${picture.w} / ${picture.h}` : '4 / 3';
  return (
    <figure className="m-0 flex min-w-0 flex-col gap-0.5">
      <button
        ref={ref}
        type="button"
        data-testid="letibot-room-picture"
        data-blob={picture.id}
        onClick={onOpen}
        disabled={failed}
        aria-haspopup="dialog"
        aria-label={localize('com_ui_letibot_rooms_picture_open', { name })}
        style={single ? ({ '--room-picture-ratio': ratio } as CSSProperties) : undefined}
        className={cn(
          'border-border-light bg-surface-secondary focus-visible:ring-text-primary relative block w-full min-w-10 overflow-hidden rounded-xl border outline-hidden focus-visible:ring-2',
          single ? 'aspect-[var(--room-picture-ratio)] max-h-80' : 'aspect-square',
        )}
      >
        {!loaded && !failed && <Skeleton className="absolute inset-0" aria-hidden="true" />}
        {failed ? (
          <span className="text-text-secondary flex size-full items-center justify-center p-1 text-xs break-all">
            {localize('com_ui_letibot_rooms_picture_failed')}
          </span>
        ) : (
          <img
            alt={name}
            src={src || undefined}
            onLoad={() => setLoaded(true)}
            className="relative block size-full object-cover"
          />
        )}
      </button>
      <figcaption
        data-testid="letibot-room-picture-name"
        title={name}
        className="text-text-secondary text-2xs truncate"
      >
        {name}
      </figcaption>
    </figure>
  );
}

/**
 * The pictures one room line carries, as thumbnails under its words. A tap opens them in the
 * app's own full-screen viewer, on the one tapped, with the line's other pictures a swipe away.
 */
export default function RoomPictures({
  endpoint,
  pictures,
}: {
  endpoint: string;
  pictures: LetibotRoomAttachment[];
}) {
  const [srcs, setSrcs] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const onSrc = useCallback(
    (id: string, src: string) => setSrcs((was) => (was[id] === src ? was : { ...was, [id]: src })),
    [],
  );
  const items = useMemo<DialogImageEntry[]>(
    () =>
      pictures.map((picture) => ({
        src: srcs[picture.id] ?? '',
        alt: picture.name,
        download: srcs[picture.id] ? () => download(srcs[picture.id], picture.name) : null,
      })),
    [pictures, srcs],
  );
  const active = items[index];
  return (
    <div
      data-testid="letibot-room-pictures"
      className={cn(
        'mt-1 grid w-full gap-1.5',
        pictures.length === 1 ? 'max-w-[280px] grid-cols-1' : 'max-w-[320px] grid-cols-2',
      )}
    >
      {pictures.map((picture, at) => (
        <Picture
          key={picture.id + at}
          endpoint={endpoint}
          picture={picture}
          onSrc={onSrc}
          single={pictures.length === 1}
          onOpen={() => {
            setIndex(at);
            setOpen(true);
          }}
        />
      ))}
      {open && (
        <DialogImage
          isOpen={open}
          onOpenChange={setOpen}
          src={active?.src ?? ''}
          title={active?.alt}
          showDetails={false}
          downloadImage={() => active?.src && download(active.src, active.alt ?? '')}
          items={items}
          index={index}
          onIndexChange={setIndex}
          surface="media"
        />
      )}
    </div>
  );
}
