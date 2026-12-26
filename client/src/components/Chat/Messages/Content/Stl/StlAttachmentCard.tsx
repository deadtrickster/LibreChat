import { useState } from 'react';
import { Cuboid, Download, Grid3x3, Maximize2 } from 'lucide-react';
import { OGDialog, OGDialogContent, OGDialogDescription, OGDialogTitle } from '@librechat/client';
import type { TAttachment, TFile } from 'librechat-data-provider';
import { formatStlDimensions } from '~/utils/stl';
import { displayFilename } from '@librechat/chat/components';
import { useAttachmentLink } from '~/components/Chat/Messages/Content/Parts/LogLink';
import { StlModelStage } from './StlModelStage';
import { useStlModel } from './useStlModel';
import { useInView } from './useInView';
import { useLocalize } from '~/hooks';

// A phone finger needs 40px where a pointer needs 28.
export const ICON_BUTTON_CLASS =
  'text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-focus-subtle flex size-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-hidden max-md:size-10';
const PRESSED_ICON_BUTTON_CLASS =
  'bg-surface-tertiary text-text-primary hover:bg-surface-hover focus-visible:ring-focus-subtle flex size-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-hidden max-md:size-10';

/**
 * An STL in a message: bounding box in millimetres, triangles, wireframe,
 * download and a full-screen view, with three.js loaded only once the model
 * is on screen. A malformed or oversized file shows why, and never reaches
 * the renderer.
 */
export default function StlAttachmentCard({
  attachment,
  bytes,
}: {
  attachment: TAttachment | Partial<TFile>;
  /** The card's bytes from somewhere other than the file route - a letibot media item - with that
   *  route's own download; the file route is then never asked. */
  bytes?: { load: () => Promise<Blob>; download: () => void };
}) {
  const localize = useLocalize();
  const file = attachment as Partial<TFile>;
  const link = useAttachmentLink({
    href: file.filepath ?? '',
    filename: file.filename ?? '',
    file_id: file.file_id,
    user: file.user,
    source: file.source,
  });
  const handleDownload = bytes ? () => bytes.download() : link.handleDownload;
  const { state, model, bounds, thumbnail, handleThumbnail } = useStlModel(file, bytes?.load);
  const [wireframe, setWireframe] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [stageRef, inView] = useInView<HTMLDivElement>('200px');

  const visibleFilename = displayFilename(file.filename) || localize('com_ui_file');
  const dimensions = model ? formatStlDimensions(model.size) : null;
  const triangleLabel = model
    ? localize('com_ui_stl_triangles', { 0: String(model.triangleCount) })
    : null;

  const wireframeButton = (
    <button
      type="button"
      aria-label={localize('com_ui_stl_wireframe')}
      aria-pressed={wireframe}
      title={localize('com_ui_stl_wireframe')}
      onClick={() => setWireframe((value) => !value)}
      className={wireframe ? PRESSED_ICON_BUTTON_CLASS : ICON_BUTTON_CLASS}
    >
      <Grid3x3 className="size-4" aria-hidden="true" />
    </button>
  );

  const downloadButton = (
    <button
      type="button"
      aria-label={`${localize('com_ui_download')} ${visibleFilename}`}
      title={localize('com_ui_download')}
      onClick={handleDownload}
      className={ICON_BUTTON_CLASS}
    >
      <Download className="size-4" aria-hidden="true" />
    </button>
  );

  return (
    <div
      data-testid="stl-card"
      className="border-border-light bg-surface-secondary my-2 flex w-full max-w-2xl flex-col overflow-hidden rounded-lg border"
    >
      {/* The row wraps rather than clips: a phone's card is narrower than the name, the
          millimetres and the three 40px controls together. The readout and the controls move as
          one group, so the name keeps its own line and nothing is cut off. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
        {thumbnail ? (
          <img
            data-testid="stl-thumbnail"
            src={thumbnail}
            alt=""
            className="border-border-light size-8 shrink-0 rounded border object-contain"
          />
        ) : (
          <span className="flex size-8 shrink-0 items-center justify-center" aria-hidden="true">
            <Cuboid className="text-text-secondary size-5" />
          </span>
        )}
        <span className="min-w-32 flex-1 truncate text-sm font-medium" title={visibleFilename}>
          {visibleFilename}
        </span>
        {/* No gaps on a phone: the 40px controls carry their own space around the icons. */}
        <span className="flex shrink-0 items-center gap-x-2 max-md:gap-x-0">
          {dimensions != null && (
            <span
              data-testid="stl-dimensions"
              title={localize('com_ui_stl_dimensions')}
              className="text-text-secondary text-xs tabular-nums"
            >
              {dimensions}
            </span>
          )}
          {triangleLabel != null && (
            <span
              data-testid="stl-triangles"
              className="text-text-secondary hidden shrink-0 text-xs tabular-nums sm:inline"
            >
              {triangleLabel}
            </span>
          )}
          {wireframeButton}
          <button
            type="button"
            aria-label={localize('com_ui_stl_fullscreen')}
            title={localize('com_ui_stl_fullscreen')}
            onClick={() => setIsFullscreen(true)}
            disabled={state.status !== 'ready'}
            className={ICON_BUTTON_CLASS}
          >
            <Maximize2 className="size-4" aria-hidden="true" />
          </button>
          {downloadButton}
        </span>
      </div>
      <div ref={stageRef} className="relative h-64 w-full sm:h-96">
        {/* One WebGL context at a time: the fullscreen dialog owns the viewer while it is open. */}
        <StlModelStage
          state={state}
          bounds={bounds}
          wireframe={wireframe}
          showViewer={inView && !isFullscreen}
          thumbnail={thumbnail}
          onThumbnail={handleThumbnail}
        />
      </div>
      <OGDialog open={isFullscreen} onOpenChange={setIsFullscreen}>
        <OGDialogContent
          className="flex w-full max-w-6xl flex-col overflow-hidden p-0"
          showCloseButton
        >
          <OGDialogTitle className="sr-only">{visibleFilename}</OGDialogTitle>
          <OGDialogDescription className="sr-only">{dimensions ?? ''}</OGDialogDescription>
          <div data-testid="stl-fullscreen" className="flex h-[75vh] flex-col">
            <div className="border-border-light flex items-center gap-2 border-b px-4 py-2">
              <span className="min-w-0 flex-1 truncate text-sm font-medium" title={visibleFilename}>
                {visibleFilename}
              </span>
              {dimensions != null && (
                <span className="text-text-secondary shrink-0 text-xs tabular-nums">
                  {dimensions}
                </span>
              )}
              {wireframeButton}
              {downloadButton}
            </div>
            <div className="relative min-h-0 flex-1">
              {isFullscreen && (
                <StlModelStage
                  state={state}
                  bounds={bounds}
                  wireframe={wireframe}
                  showViewer
                  thumbnail={thumbnail}
                  onThumbnail={handleThumbnail}
                />
              )}
            </div>
          </div>
        </OGDialogContent>
      </OGDialog>
    </div>
  );
}
