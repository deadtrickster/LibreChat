import { useEffect, useState } from 'react';
import { Film } from 'lucide-react';
import type { LetibotMediaItem } from 'librechat-data-provider';
import { mediaRefusal, MediaBusy, MediaRefusal } from './MediaStatus';
import { useMediaItem } from './useMediaItem';

/**
 * A clip as the browser's own player. The fence names no size for a video, so the box is a fixed
 * 16:9 that waits for the bytes: the player never pushes the row around when it arrives.
 */
export function MediaVideo({
  item,
  endpoint,
  model,
  active,
}: {
  item: LetibotMediaItem;
  endpoint: string;
  model: string;
  active: boolean;
}) {
  const load = useMediaItem(endpoint, model, item, active);
  const url = load.status === 'ready' ? load.url : undefined;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  const refusal = mediaRefusal(load, failed, item);
  if (refusal) {
    return <MediaRefusal item={item} code={refusal.code} message={refusal.message} />;
  }

  return (
    <div
      data-testid="letibot-media-video"
      data-media-id={item.id}
      data-status={load.status}
      className="border-border-light bg-surface-secondary relative aspect-video w-full max-w-lg min-w-0 overflow-hidden rounded-lg border"
    >
      {url ? (
        <video
          controls
          preload="metadata"
          playsInline
          src={url}
          aria-label={item.name}
          className="focus-visible:ring-text-primary focus-visible:ring-offset-surface-primary block h-full w-full object-contain focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden"
          onError={() => setFailed(true)}
        >
          <track kind="captions" srcLang="en" label={item.name} />
        </video>
      ) : (
        <span
          className="text-text-secondary absolute inset-0 flex items-center justify-center"
          aria-hidden="true"
        >
          <Film className="size-8" />
        </span>
      )}
      {!url && load.status === 'loading' && (
        <MediaBusy className="bg-surface-secondary/80 absolute inset-0" />
      )}
    </div>
  );
}
