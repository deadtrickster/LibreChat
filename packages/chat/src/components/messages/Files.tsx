import { Fragment, memo, useMemo, useRef, useState, useCallback } from 'react';
import { useLocalize } from '@librechat/client';
import type { TAttachment, TFile, TMessage } from 'librechat-data-provider';
import type { MouseEvent, NamedExoticComponent } from 'react';
import { hydrateFileDeliveryMetadata, usesImagePreview } from '../../core/files';
import { renderImage as defaultRenderImage } from '../renderers';
import { parseImageDimensions } from '../../core/dimensions';
import FileContainer from '../composer/files/FileContainer';
import { getCachedPreview } from '../../core/previewCache';
import { useMessagePartsHost } from '../../react/host';
import { useFilesHost } from '../../react/files';

type FilesProps = {
  files?: TMessage['files'];
  onOpen?: (file: Partial<TFile>, event: MouseEvent<HTMLButtonElement>) => void;
};

const MessageFiles: NamedExoticComponent<FilesProps> = memo(function MessageFiles({
  files,
  onOpen,
}: FilesProps) {
  const localize = useLocalize();
  const {
    useShare,
    useFileMap,
    renderFilePreview,
    renderImage = defaultRenderImage,
  } = useMessagePartsHost();
  const { classifyUpload, renderAttachmentArtifact } = useFilesHost();
  const fileMap = useFileMap();
  const { shareId } = useShare();
  const hydratedFiles = useMemo(
    () => hydrateFileDeliveryMetadata(files, undefined, shareId ? undefined : fileMap),
    [files, fileMap, shareId],
  );
  const imageFiles = useMemo(() => hydratedFiles?.filter(usesImagePreview) ?? [], [hydratedFiles]);
  const otherFiles = useMemo(
    () => hydratedFiles?.filter((file) => !usesImagePreview(file)) ?? [],
    [hydratedFiles],
  );
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<Partial<TFile> | null>(null);
  const handleClose = useCallback((open: boolean) => {
    if (!open) {
      setSelectedFile(null);
    }
  }, []);

  return (
    <>
      {otherFiles.map((file) => {
        /* A file the host has an inline viewer for (a 3D model) is a card, not a chip. */
        const artifact = classifyUpload(file);
        if (artifact != null) {
          return (
            <Fragment key={file.file_id}>
              {renderAttachmentArtifact({ attachment: file as TAttachment, artifact })}
            </Fragment>
          );
        }
        return (
          <FileContainer
            key={file.file_id}
            file={file}
            buttonClassName="border-surface-user-message max-w-full bg-transparent"
            containerClassName="max-w-full"
            onClick={(event) => {
              if (onOpen) {
                onOpen(file, event);
                return;
              }
              trigger.current = event.currentTarget;
              setSelectedFile(file);
            }}
          />
        );
      })}
      {imageFiles.map((file) => {
        const dims = parseImageDimensions(file.width, file.height);
        /** The picture the sender's own browser already holds. The server's address for the same
         *  file arrives late and can change (a signed one is renewed), each time a new download. */
        const local = file.file_id && !shareId ? getCachedPreview(file.file_id) : undefined;
        const stored = file.preview ?? file.filepath ?? '';
        return (
          <Fragment key={file.file_id}>
            {renderImage({
              alignRight: true,
              className: 'border-surface-user-message mt-0 shadow-none',
              imagePath: local ?? stored,
              fallbackPath: local && stored,
              height: dims?.height,
              width: dims?.width,
              altText: file.filename ?? localize('com_ui_attached_image'),
              ...(file.file_id ? { fileId: file.file_id } : {}),
            })}
          </Fragment>
        );
      })}
      {otherFiles.length > 0 &&
        renderFilePreview({
          open: selectedFile !== null,
          onOpenChange: handleClose,
          triggerRef: trigger,
          fileName: selectedFile?.filename ?? '',
          fileId: selectedFile?.file_id,
          filePath: selectedFile?.filepath,
          fileType: selectedFile?.type ?? undefined,
          fileSource: selectedFile?.source,
          fileSize: selectedFile?.bytes,
          deliveryPath: selectedFile?.llmDeliveryPath,
        })}
    </>
  );
});

export default MessageFiles;
