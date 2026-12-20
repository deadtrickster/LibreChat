import { useState } from 'react';
import { Download, Grid3x3 } from 'lucide-react';
import { OGDialog, OGDialogContent, OGDialogDescription, OGDialogTitle } from '@librechat/client';
import type { TFile } from 'librechat-data-provider';
import { formatStlDimensions } from '~/utils/stl';
import { displayFilename } from '@librechat/chat/components';
import { useAttachmentLink } from '~/components/Chat/Messages/Content/Parts/LogLink';
import { ICON_BUTTON_CLASS } from './StlAttachmentCard';
import { StlModelStage } from './StlModelStage';
import { useStlModel } from './useStlModel';
import { useLocalize } from '~/hooks';

/** One STL opened outside a message, from the conversation's media gallery. */
export default function StlModelDialog({
  file,
  open,
  onOpenChange,
}: {
  file: Partial<TFile> | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const localize = useLocalize();
  const { handleDownload } = useAttachmentLink({
    href: file?.filepath ?? '',
    filename: file?.filename ?? '',
    file_id: file?.file_id,
    user: file?.user,
    source: file?.source,
  });
  const { state, model, bounds, thumbnail, handleThumbnail } = useStlModel(file ?? {});
  const [wireframe, setWireframe] = useState(false);

  const visibleFilename = displayFilename(file?.filename) || localize('com_ui_file');
  const dimensions = model ? formatStlDimensions(model.size) : null;

  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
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
            <button
              type="button"
              aria-label={localize('com_ui_stl_wireframe')}
              aria-pressed={wireframe}
              title={localize('com_ui_stl_wireframe')}
              onClick={() => setWireframe((value) => !value)}
              className={ICON_BUTTON_CLASS}
            >
              <Grid3x3 className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={`${localize('com_ui_download')} ${visibleFilename}`}
              title={localize('com_ui_download')}
              onClick={handleDownload}
              className={ICON_BUTTON_CLASS}
            >
              <Download className="size-4" aria-hidden="true" />
            </button>
          </div>
          <div className="relative min-h-0 flex-1">
            {open && file && (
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
  );
}
