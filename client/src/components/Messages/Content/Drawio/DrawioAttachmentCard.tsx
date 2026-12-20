import { Download, FileWarning } from 'lucide-react';
import { Spinner } from '@librechat/client';
import type { TAttachment, TFile } from 'librechat-data-provider';
import { displayFilename } from '@librechat/chat/components';
import { useAttachmentLink } from '~/components/Chat/Messages/Content/Parts/LogLink';
import DrawioCard from './DrawioCard';
import { useDrawioFile } from './useDrawioFile';
import { useLocalize } from '~/hooks';

const CARD =
  'border-border-light bg-surface-secondary my-2 w-full max-w-2xl overflow-hidden rounded-lg border';
const ICON_BUTTON =
  'text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-focus-subtle flex size-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:ring-2 focus-visible:outline-hidden';

/**
 * A draw.io file in a message: a `.drawio`, whose text is the diagram, or a
 * `.drawio.svg` / `.drawio.png` export that carries it.
 *
 * The card is the diagram's own viewer; the Edit dialog is not offered here
 * because a file's bytes are the file - the message-part path is where an edit
 * has somewhere to be written.
 */
export default function DrawioAttachmentCard({
  attachment,
}: {
  attachment: TAttachment | Partial<TFile>;
}) {
  const localize = useLocalize();
  const file = attachment as Partial<TFile>;
  const { handleDownload } = useAttachmentLink({
    href: file.filepath ?? '',
    filename: file.filename ?? '',
    file_id: file.file_id,
    user: file.user,
    source: file.source,
  });
  const state = useDrawioFile(file);
  const visibleFilename = displayFilename(file.filename) || localize('com_ui_drawio_diagram');

  const download = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    handleDownload(event);
  };

  if (state.status === 'loading') {
    return (
      <div className={CARD} data-testid="drawio-attachment">
        <div className="text-text-secondary flex items-center gap-2 px-3 py-2 text-xs">
          <Spinner className="size-3.5" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{visibleFilename}</span>
        </div>
      </div>
    );
  }

  if (state.status === 'error') {
    return (
      <div className={CARD} data-testid="drawio-attachment">
        <div className="flex items-center gap-2 px-3 py-2">
          <FileWarning className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={visibleFilename}>
            {visibleFilename}
          </span>
          <button
            type="button"
            aria-label={`${localize('com_ui_download')} ${visibleFilename}`}
            title={localize('com_ui_download')}
            onClick={download}
            className={ICON_BUTTON}
          >
            <Download className="size-4" aria-hidden="true" />
          </button>
        </div>
        <p className="text-text-secondary border-border-light border-t px-3 py-2 text-xs">
          {localize('com_ui_drawio_invalid')}
        </p>
      </div>
    );
  }

  if (state.status === 'image') {
    return (
      <div className={CARD} data-testid="drawio-attachment">
        <div className="flex items-center gap-2 px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={visibleFilename}>
            {visibleFilename}
          </span>
          <button
            type="button"
            aria-label={`${localize('com_ui_download')} ${visibleFilename}`}
            title={localize('com_ui_download')}
            onClick={download}
            className={ICON_BUTTON}
          >
            <Download className="size-4" aria-hidden="true" />
          </button>
        </div>
        <img src={state.src} alt={visibleFilename} className="block h-auto w-full" />
      </div>
    );
  }

  return (
    <div className="w-full max-w-2xl" data-testid="drawio-attachment">
      <DrawioCard xml={state.xml} title={visibleFilename} editable={false} onDownload={download} />
    </div>
  );
}
