import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Download, FileImage, FileCode2, Save, X } from 'lucide-react';
import { OGDialog, OGDialogContent, OGDialogTitle, ThemeContext, isDark } from '@librechat/client';
import { drawioEditorUrl, validateDrawioXml } from '~/utils/drawio';
import { useSaveDrawioDiagram } from '~/data-provider';
import { useLocalize } from '~/hooks';
import cn from '~/utils/cn';

/** What the embedded editor says, on drawio's own embed protocol. */
interface EditorMessage {
  event?: string;
  xml?: string;
  format?: string;
  data?: string;
  message?: unknown;
}

type ExportFormat = 'png' | 'svg' | 'xmlpng' | 'xmlsvg';

const button =
  'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors';
const headerButton = cn(
  button,
  'text-text-secondary hover:bg-surface-hover hover:text-text-primary',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-subtle',
);

function downloadUrl(href: string, filename: string) {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function downloadXml(xml: string, filename: string) {
  const url = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
  downloadUrl(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const safeName = (title: string) => (title.trim() || 'diagram').replace(/[\\/:*?"<>|]+/g, '-');

interface DrawioEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The diagram as the message holds it: what the editor loads and what a save replaces. */
  xml: string;
  title?: string;
  conversationId?: string;
  messageId?: string;
  onSaved?: (xml: string) => void;
}

/**
 * The draw.io editor, embedded, in a dialog that fills the window.
 *
 * The editor is a whole application with its own keyboard handling and undo
 * stack, so it is framed same-origin rather than rebuilt here, and it talks
 * drawio's embed protocol: it announces init, this side answers with the
 * diagram, and it volunteers every change as autosave (which is the document a
 * save here writes back into the message). Export is drawio's own, done in the
 * page from the diagram it holds, so it needs no server and no network.
 */
export default function DrawioEditorDialog({
  open,
  onOpenChange,
  xml,
  title,
  conversationId,
  messageId,
  onSaved,
}: DrawioEditorDialogProps) {
  const localize = useLocalize();
  const { theme } = useContext(ThemeContext);
  const dark = isDark(theme);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = useState(false);
  const [latest, setLatest] = useState(xml);
  const [error, setError] = useState<string | null>(null);
  const [pendingExport, setPendingExport] = useState<ExportFormat | null>(null);
  const latestRef = useRef(xml);
  latestRef.current = latest;
  const exportRef = useRef<ExportFormat | null>(null);
  exportRef.current = pendingExport;

  const save = useSaveDrawioDiagram();
  const canSave = Boolean(conversationId && messageId);
  const displayTitle = title || localize('com_ui_drawio_diagram');

  useEffect(() => {
    if (!open) {
      return;
    }
    setReady(false);
    setLatest(xml);
    setError(null);
    setPendingExport(null);
    latestRef.current = xml;
  }, [open, xml]);

  const post = useCallback((msg: Record<string, unknown>) => {
    frameRef.current?.contentWindow?.postMessage(JSON.stringify(msg), '*');
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    function onMessage(event: MessageEvent) {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) {
        return;
      }
      const data = event.data;
      if (typeof data !== 'string' || data.length === 0) {
        return;
      }
      let msg: EditorMessage;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg.event === 'init') {
        post({ action: 'load', autosave: 1, xml: latestRef.current });
        setReady(true);
        return;
      }
      /* `load` is the editor's echo of what it parsed. Only `autosave` is an
       * edit, and only an edit is worth writing - the echo read as a change
       * would save every diagram the moment anybody opened it. */
      if (msg.event === 'autosave' && typeof msg.xml === 'string') {
        setLatest(msg.xml);
        return;
      }
      if (msg.event === 'exit') {
        onOpenChange(false);
        return;
      }
      if (msg.event === 'export') {
        const format = exportRef.current ?? (msg.format as ExportFormat | undefined);
        if (msg.data && format) {
          const extension = format.startsWith('png') || format === 'xmlpng' ? 'png' : 'svg';
          downloadUrl(msg.data, `${safeName(displayTitle)}.${extension}`);
        }
        setPendingExport(null);
        return;
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [open, post, onOpenChange, displayTitle]);

  const handleSave = useCallback(async () => {
    if (!conversationId || !messageId) {
      return;
    }
    const check = validateDrawioXml(latestRef.current);
    if (!check.ok) {
      setError(check.message);
      return;
    }
    setError(null);
    try {
      await save.mutateAsync({
        conversationId,
        messageId,
        previous: xml,
        xml: latestRef.current,
      });
      onSaved?.(latestRef.current);
      onOpenChange(false);
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message
          ? failure.message
          : localize('com_ui_drawio_save_failed'),
      );
    }
  }, [conversationId, messageId, xml, save, onSaved, onOpenChange, localize]);

  const exportAs = useCallback(
    (format: ExportFormat) => {
      setError(null);
      setPendingExport(format);
      post({ action: 'export', format, xml: latestRef.current });
    },
    [post],
  );

  return (
    <OGDialog open={open} onOpenChange={onOpenChange}>
      <OGDialogContent
        className="flex h-[100dvh] max-h-[100dvh] w-full max-w-full flex-col overflow-hidden p-0"
        showCloseButton={false}
      >
        <OGDialogTitle className="sr-only">{displayTitle}</OGDialogTitle>
        <div className="border-border-light flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={displayTitle}>
            {displayTitle}
          </span>
          {error != null && (
            <span className="text-text-destructive text-xs" role="alert">
              {error}
            </span>
          )}
          <button
            type="button"
            className={headerButton}
            onClick={() => exportAs('xmlpng')}
            disabled={pendingExport != null}
            data-testid="drawio-export-png"
          >
            <FileImage className="size-4" aria-hidden="true" />
            {localize('com_ui_export_png')}
          </button>
          <button
            type="button"
            className={headerButton}
            onClick={() => exportAs('xmlsvg')}
            disabled={pendingExport != null}
            data-testid="drawio-export-svg"
          >
            <FileCode2 className="size-4" aria-hidden="true" />
            {localize('com_ui_export_svg')}
          </button>
          <button
            type="button"
            className={headerButton}
            onClick={() => downloadXml(latestRef.current, `${safeName(displayTitle)}.drawio`)}
            data-testid="drawio-export-xml"
          >
            <Download className="size-4" aria-hidden="true" />
            {localize('com_ui_drawio_download')}
          </button>
          {canSave && (
            <button
              type="button"
              className={cn(
                button,
                'bg-surface-submit text-text-inverted hover:bg-surface-submit-hover',
              )}
              onClick={handleSave}
              disabled={save.isLoading}
              data-testid="drawio-save"
            >
              <Save className="size-4" aria-hidden="true" />
              {localize('com_ui_save')}
            </button>
          )}
          <button
            type="button"
            className={headerButton}
            onClick={() => onOpenChange(false)}
            aria-label={localize('com_ui_close')}
            title={localize('com_ui_close')}
            data-testid="drawio-close"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        <div className="relative min-h-0 flex-1">
          {open && (
            <iframe
              ref={frameRef}
              title={localize('com_ui_drawio_editor')}
              src={drawioEditorUrl(dark)}
              className="h-full w-full border-0"
              data-testid="drawio-editor-frame"
              data-ready={ready ? 'yes' : 'no'}
            />
          )}
        </div>
      </OGDialogContent>
    </OGDialog>
  );
}
