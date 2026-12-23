import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Download, Eye, MousePointerClick, Pencil, RefreshCw } from 'lucide-react';
import { Spinner } from '@librechat/client';
import { looksLikeDrawioStream, validateDrawioXml } from '~/utils/drawio';
import DrawioEditorDialog from './DrawioEditorDialog';
import DrawioViewer from './DrawioViewer';
import DrawioSelectView from './DrawioSelectView';
import type { DrawioSavedReport } from './DrawioSelectView';
import { isRouted } from '~/selection/store';
import { useMessageContext } from '~/Providers';
import { useLocalize } from '~/hooks';
import cn from '~/utils/cn';

const iconButton =
  'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-subtle';

interface DrawioCardProps {
  /** The diagram: an `<mxfile>` or a bare `<mxGraphModel>`. */
  xml: string;
  title?: string;
  /** The message that holds the diagram, when a save can write back into it. */
  messageId?: string;
  conversationId?: string | null;
  /** False for a diagram whose bytes are a file: a save has nowhere to write. */
  editable?: boolean;
  /** Saves a file-backed diagram's original file; a fence has none. */
  onDownload?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Fill the container (artifact panel) instead of a fixed-height card. */
  fillContainer?: boolean;
  height?: number;
}

/**
 * One draw.io diagram in a chat: the vendored viewer, zoom and pan, its source
 * on demand, and an Edit that opens the embedded editor on it.
 *
 * A diagram that is not valid draw.io XML says so and offers its source instead
 * of an empty frame; one that has not finished streaming shows the source
 * without calling it broken.
 */
export default function DrawioCard({
  xml,
  title,
  messageId,
  conversationId,
  editable = true,
  onDownload,
  fillContainer = false,
  height = 320,
}: DrawioCardProps) {
  const localize = useLocalize();
  const context = useMessageContext();
  const [showSource, setShowSource] = useState(false);
  const [editing, setEditing] = useState(false);
  const [savedXml, setSavedXml] = useState<string | null>(null);

  const resolvedMessageId = messageId ?? context.messageId;
  const resolvedConversationId = conversationId ?? context.conversationId;
  /* The message's own copy is the truth after a save; the local one only
   * bridges the render between the response and the re-parsed markdown. */
  useEffect(() => {
    setSavedXml(null);
  }, [xml]);
  const current = savedXml ?? xml;

  const check = useMemo(() => validateDrawioXml(current), [current]);
  const streaming = !check.ok && looksLikeDrawioStream(current);
  const displayTitle = title || localize('com_ui_drawio_diagram');
  const canEdit = editable && check.ok && Boolean(resolvedMessageId && resolvedConversationId);
  /* A diagram in a message can have its cells selected and dragged (S3). */
  const selectable = canEdit && isRouted(resolvedConversationId);
  const [selectMode, setSelectMode] = useState(false);
  const reportRef = useRef<DrawioSavedReport | null>(null);

  const handleSaved = useCallback(
    (next: string) => {
      reportRef.current?.(current, next);
      setSavedXml(next);
    },
    [current],
  );

  const handleDownloadXml = useCallback(() => {
    const url = URL.createObjectURL(new Blob([current], { type: 'application/xml' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${(displayTitle.trim() || 'diagram').replace(/[\\/:*?"<>|]+/g, '-')}.drawio`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [current, displayTitle]);

  /** The card's own bar. A broken diagram puts its "show source" in the error
   *  block instead, so the same control is never on screen twice. */
  const renderHeader = (withSourceToggle: boolean) => (
    <div className="border-border-light bg-surface-secondary flex flex-wrap items-center gap-1 border-b px-3 py-2">
      <span
        className="text-text-secondary min-w-0 flex-1 truncate text-xs font-medium"
        title={displayTitle}
      >
        {displayTitle}
      </span>
      {selectable && !streaming && withSourceToggle && !showSource && (
        <button
          type="button"
          className={cn(
            iconButton,
            'max-md:min-h-10',
            selectMode && 'bg-surface-active text-text-primary',
          )}
          onClick={() => setSelectMode((on) => !on)}
          aria-pressed={selectMode}
          data-testid="drawio-select-toggle"
        >
          <MousePointerClick className="size-3.5" aria-hidden="true" />
          {localize('com_ui_selection_mode')}
        </button>
      )}
      {canEdit && (
        <button
          type="button"
          className={iconButton}
          onClick={() => setEditing(true)}
          data-testid="drawio-edit"
        >
          <Pencil className="size-3.5" aria-hidden="true" />
          {localize('com_ui_drawio_edit')}
        </button>
      )}
      <button
        type="button"
        className={iconButton}
        onClick={onDownload ?? handleDownloadXml}
        data-testid="drawio-download"
      >
        <Download className="size-3.5" aria-hidden="true" />
        {localize('com_ui_download')}
      </button>
      {!streaming && withSourceToggle && (
        <button
          type="button"
          className={iconButton}
          onClick={() => setShowSource((open) => !open)}
          aria-pressed={showSource}
          data-testid="drawio-toggle-source"
        >
          {showSource ? (
            <Eye className="size-3.5" aria-hidden="true" />
          ) : (
            <Code2 className="size-3.5" aria-hidden="true" />
          )}
          {showSource ? localize('com_ui_preview') : localize('com_ui_show_code')}
        </button>
      )}
    </div>
  );

  const source = (
    <pre
      className="bg-surface-primary-alt text-text-secondary max-h-[21.875rem] overflow-auto p-3 font-mono text-xs whitespace-pre-wrap"
      data-testid="drawio-source"
    >
      {current}
    </pre>
  );

  if (streaming) {
    return (
      <div
        className="border-border-light my-2 w-full overflow-hidden rounded-lg border"
        data-testid="drawio-card"
      >
        {renderHeader(false)}
        <div className="bg-surface-secondary text-text-secondary flex items-center gap-2 px-3 pt-3 text-xs">
          <Spinner className="size-3" aria-hidden="true" />
          <span>{localize('com_ui_drawio_drawing')}</span>
        </div>
        {source}
      </div>
    );
  }

  if (!check.ok) {
    return (
      <div
        className="border-border-light my-2 w-full overflow-hidden rounded-lg border"
        data-testid="drawio-card"
      >
        {renderHeader(false)}
        <div
          className="border-border-light bg-surface-tertiary flex flex-col gap-2 border-t p-3"
          role="alert"
        >
          <span className="text-text-destructive flex items-center gap-1.5 text-xs font-semibold">
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {localize('com_ui_drawio_invalid')}
          </span>
          <span className="text-text-secondary text-xs" data-testid="drawio-invalid-reason">
            {check.message}
          </span>
          <button
            type="button"
            className={cn(iconButton, 'self-start')}
            onClick={() => setShowSource((open) => !open)}
            aria-pressed={showSource}
            data-testid="drawio-toggle-source"
          >
            <Code2 className="size-3.5" aria-hidden="true" />
            {localize('com_ui_show_code')}
          </button>
        </div>
        {showSource ? source : null}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'border-border-light my-2 w-full overflow-hidden rounded-lg border',
        fillContainer && 'flex h-full min-h-0 flex-col rounded-xl',
      )}
      data-testid="drawio-card"
    >
      {renderHeader(true)}
      {showSource && source}
      {!showSource && selectable && resolvedConversationId && resolvedMessageId && (
        <DrawioSelectView
          xml={current}
          conversationId={resolvedConversationId}
          messageId={resolvedMessageId}
          partIndex={context.partIndex ?? 0}
          selectMode={selectMode}
          height={height}
          fillContainer={fillContainer}
          reportRef={reportRef}
          onXml={setSavedXml}
        />
      )}
      {!showSource && !selectable && (
        <DrawioViewer xml={current} fillContainer={fillContainer} height={height} />
      )}
      {editing && (
        <DrawioEditorDialog
          open={editing}
          onOpenChange={setEditing}
          xml={current}
          title={displayTitle}
          conversationId={resolvedConversationId ?? undefined}
          messageId={resolvedMessageId}
          onSaved={handleSaved}
        />
      )}
    </div>
  );
}
