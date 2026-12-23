import { useMemo } from 'react';
import { Cuboid } from 'lucide-react';
import { isStlFile } from '~/utils/stl';
import type { LetibotMediaItem } from 'librechat-data-provider';
import StlAttachmentCard from '~/components/Chat/Messages/Content/Stl/StlAttachmentCard';
import { triggerDownload } from '~/utils';
import { MediaBusy, MediaRefusal } from './MediaStatus';
import { useMediaItem } from './useMediaItem';

/** Whether the 3D viewer can draw this model: an STL, by name or type. Anything else is a file row. */
export function isDrawableModel(item: LetibotMediaItem): boolean {
  return item.kind === 'model' && isStlFile({ filename: item.name, type: item.mime });
}

/**
 * A model in the existing 3D viewer card: the stage, the wireframe, the full-screen view and the
 * download, all reading the item's bytes from the media route. The viewer itself loads only once
 * the card is on screen, as it does for an attachment.
 */
export function MediaModel({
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
  const blob = load.status === 'ready' ? load.blob : undefined;
  const bytes = useMemo(
    () =>
      blob
        ? {
            load: async () => blob,
            download: () => triggerDownload(URL.createObjectURL(blob), item.name),
          }
        : undefined,
    [blob, item.name],
  );

  if (load.status === 'error') {
    return <MediaRefusal item={item} code={load.code} message={load.message} />;
  }
  if (!bytes) {
    return (
      <div
        data-testid="letibot-media-model"
        data-media-id={item.id}
        data-status={load.status}
        className="border-border-light bg-surface-secondary flex h-64 w-full max-w-2xl min-w-0 flex-col items-center justify-center gap-2 rounded-lg border sm:h-96"
      >
        <Cuboid className="text-text-secondary size-10" aria-hidden="true" />
        <span className="text-text-secondary max-w-full truncate px-3 text-sm" title={item.name}>
          {item.name}
        </span>
        {load.status === 'loading' && <MediaBusy />}
      </div>
    );
  }
  return (
    <div
      data-testid="letibot-media-model"
      data-media-id={item.id}
      data-status="ready"
      className="w-full max-w-2xl min-w-0"
    >
      <StlAttachmentCard
        attachment={{
          file_id: `letibot-media:${item.id}`,
          filename: item.name,
          type: item.mime,
          bytes: item.bytes ?? undefined,
        }}
        bytes={bytes}
      />
    </div>
  );
}
