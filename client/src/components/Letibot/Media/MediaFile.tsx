import { useState } from 'react';
import { Cuboid, Download, FileText, Film, Image as ImageIcon, Loader2 } from 'lucide-react';
import { formatLetibotBytes } from 'librechat-data-provider';
import type { LetibotMediaItem, LetibotMediaKind } from 'librechat-data-provider';
import { useLetibotMediaQuery, LetibotMediaError } from '~/data-provider/Letibot/media';
import { useLocalize } from '~/hooks';
import { triggerDownload } from '~/utils';
import { MediaRefusal } from './MediaStatus';

const ICON = {
  image: ImageIcon,
  model: Cuboid,
  video: Film,
  file: FileText,
} satisfies Record<LetibotMediaKind, typeof FileText>;

/**
 * A file the row cannot draw - a PDF the call read, a model the viewer has no reader for - as one
 * named row with its size in words. Nothing is fetched until the download is asked for; the bytes
 * come through the same route as every item's and are saved under the fence's own name.
 */
export function MediaFile({
  item,
  endpoint,
  model,
}: {
  item: LetibotMediaItem;
  endpoint: string;
  model: string;
}) {
  const localize = useLocalize();
  const query = useLetibotMediaQuery(endpoint, model, item.id, false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ code: string; message: string } | null>(null);
  const Icon = ICON[item.kind];
  const size = formatLetibotBytes(item.bytes);

  const download = async () => {
    setBusy(true);
    setRefusal(null);
    try {
      const result = await query.refetch();
      if (result.isError || !result.data) {
        const cause = result.error ?? new Error('no bytes');
        throw cause instanceof LetibotMediaError
          ? cause
          : new LetibotMediaError(0, 'head_failed', cause.message);
      }
      triggerDownload(URL.createObjectURL(result.data.blob), item.name);
    } catch (error) {
      const cause =
        error instanceof LetibotMediaError
          ? error
          : new LetibotMediaError(0, 'head_failed', error instanceof Error ? error.message : '');
      setRefusal({ code: cause.code, message: cause.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="flex w-full max-w-2xl min-w-0 flex-col gap-1"
      data-testid="letibot-media-file"
      data-media-id={item.id}
      data-kind={item.kind}
    >
      <div className="border-border-light bg-surface-secondary flex w-full min-w-0 items-center gap-2 rounded-lg border px-2 py-1">
        <Icon className="text-text-secondary size-5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={item.name} dir="auto">
          {item.name}
        </span>
        <span
          data-testid="letibot-media-size"
          className="text-text-secondary shrink-0 text-xs tabular-nums"
        >
          {size !== '' ? size : localize('com_ui_letibot_media_size_unknown')}
        </span>
        <button
          type="button"
          onClick={download}
          aria-label={`${localize('com_ui_download')} ${item.name}`}
          title={localize('com_ui_download')}
          aria-busy={busy}
          className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-focus-subtle flex size-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-hidden max-md:size-10"
        >
          {busy ? (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="size-4" aria-hidden="true" />
          )}
        </button>
      </div>
      {refusal && <MediaRefusal item={item} code={refusal.code} message={refusal.message} />}
    </div>
  );
}
