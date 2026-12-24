import { memo, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Minus, Plus, Scan } from 'lucide-react';
import { ThemeContext, isDark } from '@librechat/client';
import { drawioViewerUrl } from '~/utils/drawio';
import { useLocalize } from '~/hooks';
import cn from '~/utils/cn';

/** What the vendored viewer page says back. */
interface ViewerMessage {
  source?: string;
  type?: string;
  scale?: number;
  message?: string;
  deltaX?: number;
  deltaY?: number;
}

/** What the viewer reports while cells can be selected; `x`/`y` are page coordinates. */
export type DrawioSelectEvent =
  | { type: 'pick'; id: string | null; additive: boolean; touch: boolean }
  | { type: 'context'; id: string | null; x: number; y: number; touch: boolean }
  | { type: 'key'; key: string }
  | { type: 'drag'; ids: string[]; dx: number; dy: number }
  | { type: 'model'; xml: string };

export interface DrawioViewerSelection {
  /** Taps and keys select instead of only panning. */
  mode: boolean;
  /** The cells drawn outlined. */
  ids: string[];
  onEvent: (event: DrawioSelectEvent) => void;
  /** Bumped to put back shapes a failed drag left where they were dropped. */
  resetDrag?: number;
}

function selectEvent(
  msg: Record<string, unknown>,
  frame: HTMLIFrameElement,
): DrawioSelectEvent | null {
  const id = typeof msg.id === 'string' ? msg.id : null;
  const box = frame.getBoundingClientRect();
  switch (msg.type) {
    case 'pick':
      return { type: 'pick', id, additive: msg.additive === true, touch: msg.touch === true };
    case 'context':
      return {
        type: 'context',
        id,
        x: box.left + Number(msg.x ?? 0),
        y: box.top + Number(msg.y ?? 0),
        touch: msg.touch === true,
      };
    case 'key':
      return typeof msg.key === 'string' ? { type: 'key', key: msg.key } : null;
    case 'drag':
      return Array.isArray(msg.ids) && Number.isFinite(msg.dx) && Number.isFinite(msg.dy)
        ? { type: 'drag', ids: msg.ids.map(String), dx: Number(msg.dx), dy: Number(msg.dy) }
        : null;
    case 'model':
      return typeof msg.xml === 'string' ? { type: 'model', xml: msg.xml } : null;
    default:
      return null;
  }
}

/** The nearest ancestor the page scrolls in, so a plain wheel over the frame scrolls the chat. */
function scrollAncestor(node: HTMLElement | null): HTMLElement | null {
  let current = node?.parentElement ?? null;
  while (current != null) {
    const { overflowY } = window.getComputedStyle(current);
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      current.scrollHeight > current.clientHeight
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

const iconButton =
  'flex items-center justify-center rounded-md p-1 text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-subtle max-md:min-h-10 max-md:min-w-10';

interface DrawioViewerProps {
  xml: string;
  /** Card height; a panel or a dialog lets the frame fill what it is given. */
  height?: number;
  fillContainer?: boolean;
  className?: string;
  onError?: (message: string) => void;
  /** Set where the diagram's cells can be selected. */
  selection?: DrawioViewerSelection;
}

/**
 * A draw.io diagram drawn by the vendored viewer page
 * (client/public/drawio/viewer.html) in a same-origin frame.
 *
 * The frame is a whole application with its own stylesheet, so it is framed
 * rather than inlined; zoom and pan are handled inside it (pointer events over
 * an iframe never reach this document), and the buttons here drive it over the
 * same postMessage seam it draws through. Nothing leaves the origin.
 */
const DrawioViewer = memo(function DrawioViewer({
  xml,
  height = 320,
  fillContainer = false,
  className,
  onError,
  selection,
}: DrawioViewerProps) {
  const localize = useLocalize();
  const { theme } = useContext(ThemeContext);
  const dark = isDark(theme);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [ready, setReady] = useState(false);
  const [scale, setScale] = useState(1);
  const [failed, setFailed] = useState<string | null>(null);
  const [rendered, setRendered] = useState(0);
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const selectRef = useRef(selection);
  selectRef.current = selection;
  const drawnRef = useRef(false);

  const post = useCallback((msg: Record<string, unknown>) => {
    frameRef.current?.contentWindow?.postMessage(
      JSON.stringify({ source: 'librechat', ...msg }),
      '*',
    );
  }, []);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) {
        return;
      }
      const data = event.data;
      if (typeof data !== 'string' || data.length === 0) {
        return;
      }
      let msg: ViewerMessage;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      if (msg.source !== 'drawio-viewer') {
        return;
      }
      const picked = selectRef.current
        ? selectEvent(msg as Record<string, unknown>, frameRef.current)
        : null;
      if (picked) {
        selectRef.current?.onEvent(picked);
        return;
      }
      if (msg.type === 'ready') {
        setReady(true);
        return;
      }
      if (msg.type === 'rendered') {
        setFailed(null);
        setRendered((n) => n + 1);
        return;
      }
      if (msg.type === 'scale' && typeof msg.scale === 'number') {
        setScale(msg.scale);
        return;
      }
      if (msg.type === 'error') {
        const message = msg.message ?? 'the diagram did not render';
        setFailed(message);
        errorRef.current?.(message);
        return;
      }
      if (msg.type === 'wheel' && typeof msg.deltaY === 'number') {
        /* The frame swallows the wheel; a plain one is the page's, not ours. */
        const target = scrollAncestor(frameRef.current);
        target?.scrollBy(msg.deltaX ?? 0, msg.deltaY);
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  /* The document is sent once the frame announces it is listening, and again
   * whenever a save replaces it. The frame is already up after the first one. */
  useEffect(() => {
    if (!ready) {
      return;
    }
    /* A selectable diagram keeps its zoom across a save, so a drag does not jump the view. */
    const keep = selectRef.current != null && drawnRef.current;
    post(keep ? { type: 'load', xml, dark, keep: true } : { type: 'load', xml, dark });
    drawnRef.current = true;
  }, [ready, xml, dark, post]);

  const selecting = selection != null;
  const mode = selection?.mode === true;
  const ids = (selection?.ids ?? []).join('\n');
  useEffect(() => {
    if (ready && selecting) {
      post({ type: 'select', on: mode });
    }
  }, [ready, selecting, mode, rendered, post]);
  useEffect(() => {
    if (ready && selecting) {
      post({ type: 'highlight', ids: ids ? ids.split('\n') : [] });
    }
  }, [ready, selecting, ids, rendered, post]);
  const resetDrag = selection?.resetDrag ?? 0;
  useEffect(() => {
    if (ready && resetDrag > 0) {
      post({ type: 'resetDrag' });
    }
  }, [ready, resetDrag, post]);

  const zoom = useCallback(
    (action: 'in' | 'out' | 'reset') => {
      post({ type: 'zoom', action });
    },
    [post],
  );

  return (
    <div
      className={cn(
        'border-border-light bg-surface-primary relative w-full overflow-hidden rounded-lg border',
        fillContainer && 'flex h-full min-h-0 flex-col rounded-xl',
        className,
      )}
      data-testid="drawio-viewer"
    >
      <div
        className={cn('relative w-full', fillContainer && 'min-h-0 flex-1')}
        style={fillContainer ? undefined : { height: `${height}px` }}
      >
        <iframe
          ref={frameRef}
          title={localize('com_ui_drawio_diagram')}
          src={drawioViewerUrl()}
          className="h-full w-full border-0 bg-transparent"
          data-testid="drawio-frame"
          data-select-mode={mode ? 'true' : undefined}
        />
        {failed != null && (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center"
            role="alert"
          >
            <span className="text-text-destructive text-xs">{failed}</span>
          </div>
        )}
      </div>
      <div className="bg-surface-primary-alt flex shrink-0 items-center justify-end gap-1 px-2 py-1.5">
        <span className="text-text-tertiary text-2xs me-auto" data-testid="drawio-zoom-level">
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          aria-label={localize('com_ui_zoom_out')}
          title={localize('com_ui_zoom_out')}
          onClick={() => zoom('out')}
          className={iconButton}
          data-testid="drawio-zoom-out"
        >
          <Minus className="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={localize('com_ui_zoom_in')}
          title={localize('com_ui_zoom_in')}
          onClick={() => zoom('in')}
          className={iconButton}
          data-testid="drawio-zoom-in"
        >
          <Plus className="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={localize('com_ui_reset_zoom')}
          title={localize('com_ui_reset_zoom')}
          onClick={() => zoom('reset')}
          className={iconButton}
          data-testid="drawio-zoom-reset"
        >
          <Scan className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
});

export default DrawioViewer;
