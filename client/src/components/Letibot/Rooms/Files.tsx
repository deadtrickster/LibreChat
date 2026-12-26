import { useState } from 'react';
import { FileText } from 'lucide-react';
import { request } from 'librechat-data-provider';
import {
  OGDialog,
  OGDialogContent,
  OGDialogDescription,
  OGDialogHeader,
  OGDialogTitle,
} from '@librechat/client';
import { useLocalize } from '~/hooks';
import { formatFileSize } from '~/utils/files';
import { letibotRoomBlobUrl } from '~/data-provider/Letibot/rooms';
import type { LetibotRoomAttachment } from '~/data-provider/Letibot/rooms';

/** Text the room carries opens in the viewer; anything else is offered as a download. */
const TEXT_MIME = /^text\//i;

async function readBlob(endpoint: string, file: LetibotRoomAttachment): Promise<Blob> {
  const response = await request.getResponse<Blob>(letibotRoomBlobUrl(endpoint, file.id), {
    responseType: 'blob',
  });
  return response.data;
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name || 'file';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function FileChip({ endpoint, file }: { endpoint: string; file: LetibotRoomAttachment }) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const name = file.name || localize('com_ui_letibot_rooms_file');
  const isText = TEXT_MIME.test(file.mime);

  const activate = async () => {
    setFailed(false);
    try {
      const blob = await readBlob(endpoint, file);
      if (!isText) {
        save(blob, name);
        return;
      }
      setText(await blob.text());
      setOpen(true);
    } catch {
      setFailed(true);
    }
  };

  return (
    <>
      <button
        type="button"
        data-testid="letibot-room-filechip"
        data-blob={file.id}
        data-mime={file.mime}
        onClick={() => void activate()}
        aria-label={localize(
          isText ? 'com_ui_letibot_rooms_filechip_open' : 'com_ui_letibot_rooms_file_download',
          { name },
        )}
        className="border-border-light bg-surface-secondary hover:bg-surface-hover focus-visible:ring-text-primary touch:min-h-10 flex max-w-full min-w-0 items-center gap-2 rounded-xl border px-2.5 py-1.5 text-start outline-hidden focus-visible:ring-2"
      >
        <FileText className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
        <span
          className="min-w-0 truncate text-sm"
          title={name}
          data-testid="letibot-room-filechip-name"
        >
          {name}
        </span>
        <span
          className="text-text-secondary shrink-0 text-xs"
          data-testid="letibot-room-filechip-size"
        >
          {failed ? localize('com_ui_letibot_rooms_filechip_failed') : formatFileSize(file.bytes)}
        </span>
      </button>
      {isText && (
        <OGDialog open={open} onOpenChange={setOpen}>
          <OGDialogContent
            data-testid="letibot-room-filechip-viewer"
            className="flex max-h-[85vh] w-11/12 max-w-3xl flex-col gap-3 p-5"
          >
            <OGDialogHeader className="space-y-0 pe-10">
              <OGDialogTitle className="truncate text-start text-sm font-medium">
                {name}
              </OGDialogTitle>
              <OGDialogDescription className="sr-only">
                {formatFileSize(file.bytes)}
              </OGDialogDescription>
            </OGDialogHeader>
            <pre className="border-border-light bg-surface-secondary min-h-0 flex-1 overflow-auto rounded-lg border p-3 font-mono text-xs break-words whitespace-pre-wrap">
              {text}
            </pre>
            <div className="flex justify-end">
              <button
                type="button"
                data-testid="letibot-room-filechip-download"
                onClick={() => text != null && save(new Blob([text], { type: file.mime }), name)}
                className="border-border-medium hover:bg-surface-hover rounded-lg border px-3 py-1.5 text-sm"
              >
                {localize('com_ui_download')}
              </button>
            </div>
          </OGDialogContent>
        </OGDialog>
      )}
    </>
  );
}

/** The files a room line carries that are not pictures: one chip each, name and size. */
export default function RoomFiles({
  endpoint,
  files,
}: {
  endpoint: string;
  files: LetibotRoomAttachment[];
}) {
  return (
    <div
      data-testid="letibot-room-filechips"
      className="mt-1 flex w-full max-w-[320px] flex-col gap-1"
    >
      {files.map((file, at) => (
        <FileChip key={file.id + at} endpoint={endpoint} file={file} />
      ))}
    </div>
  );
}
