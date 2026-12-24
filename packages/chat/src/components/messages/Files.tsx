import { Fragment, memo, useMemo, useState, useCallback } from 'react';
import { useLocalize } from '@librechat/client';
import type { TAttachment, TFile, TMessage } from 'librechat-data-provider';
import type { NamedExoticComponent } from 'react';
import { hydrateFileDeliveryMetadata, usesImagePreview } from '../../core/files';
import FileContainer from '../composer/files/FileContainer';
import { useMessagePartsHost } from '../../react/host';
import { useFilesHost } from '../../react/files';

const MessageFiles: NamedExoticComponent<{ files?: TMessage['files'] }> = memo(
  function MessageFiles({ files }: { files?: TMessage['files'] }) {
    const localize = useLocalize();
    const { useFileMap, useShare, renderImage, renderFilePreview } = useMessagePartsHost();
    const { classifyUpload, renderAttachmentArtifact } = useFilesHost();
    const fileMap = useFileMap();
    const { shareId } = useShare();
    const hydratedFiles = useMemo(
      () => hydrateFileDeliveryMetadata(files, undefined, shareId ? undefined : fileMap),
      [files, fileMap, shareId],
    );
    const imageFiles = useMemo(
      () => hydratedFiles?.filter(usesImagePreview) ?? [],
      [hydratedFiles],
    );
    const otherFiles = useMemo(
      () => hydratedFiles?.filter((file) => !usesImagePreview(file)) ?? [],
      [hydratedFiles],
    );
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
              onClick={() => setSelectedFile(file)}
            />
          );
        })}
        {imageFiles.map((file) => (
          <Fragment key={file.file_id}>
            {renderImage({
              alignRight: true,
              className: 'border-surface-user-message mt-0 shadow-none',
              imagePath: file.preview ?? file.filepath ?? '',
              height: file.height ?? 1920,
              width: file.width ?? 1080,
              altText: file.filename ?? localize('com_ui_attached_image'),
              ...(file.file_id ? { fileId: file.file_id } : {}),
            })}
          </Fragment>
        ))}
        {otherFiles.length > 0 &&
          renderFilePreview({
            open: selectedFile !== null,
            onOpenChange: handleClose,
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
  },
);

export default MessageFiles;
