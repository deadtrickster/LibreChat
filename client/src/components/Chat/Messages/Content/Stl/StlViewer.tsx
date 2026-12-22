import { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { mountModelViewer } from '@letibot/model-viewer';
import type { ModelViewerHandle } from '@letibot/model-viewer';
import type { StlBounds } from '~/utils/stlScene';
import { useLocalize } from '~/hooks';

export interface StlViewerProps {
  /** Nine floats per triangle, in millimetres. */
  positions: Float32Array;
  bounds: StlBounds;
  wireframe?: boolean;
  className?: string;
  /** The first painted frame as a PNG data URL, or null when the canvas cannot be read. */
  onThumbnail?: (dataUrl: string | null) => void;
  /** `webgl` when the browser refused a context, `lost` when it dropped one. */
  onUnavailable?: (reason: 'webgl' | 'lost') => void;
}

/**
 * The React half of the STL card: mounts the shared framework-free viewer and
 * keeps the reset button, wireframe prop and unavailable notice in React.
 */
export default function StlViewer({
  positions,
  bounds,
  wireframe = false,
  className,
  onThumbnail,
  onUnavailable,
}: StlViewerProps) {
  const localize = useLocalize();
  const hostRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<ModelViewerHandle | null>(null);
  const thumbnailRef = useRef(onThumbnail);
  const unavailableRef = useRef(onUnavailable);
  const [isUnavailable, setIsUnavailable] = useState(false);
  thumbnailRef.current = onThumbnail;
  unavailableRef.current = onUnavailable;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    let reported = false;
    let handle: ModelViewerHandle;
    try {
      handle = mountModelViewer(host, {
        positions,
        bounds,
        wireframe,
        canvasClass: 'block h-full w-full touch-none',
        onThumbnail: (dataUrl) => thumbnailRef.current?.(dataUrl),
        onUnavailable: (reason) => {
          reported = true;
          setIsUnavailable(true);
          unavailableRef.current?.(reason);
        },
      });
    } catch {
      setIsUnavailable(true);
      if (!reported) {
        unavailableRef.current?.('webgl');
      }
      return;
    }
    setIsUnavailable(false);
    handleRef.current = handle;

    return () => {
      handle.dispose();
      handleRef.current = null;
    };
    // `wireframe` is applied below without rebuilding the scene.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions, bounds]);

  useEffect(() => {
    handleRef.current?.setWireframe(wireframe);
  }, [wireframe]);

  return (
    <div className={['relative', className].filter(Boolean).join(' ')}>
      <div
        ref={hostRef}
        data-testid="stl-viewer"
        data-wireframe={String(wireframe)}
        className="h-full w-full"
      />
      {!isUnavailable && (
        <button
          type="button"
          data-testid="stl-reset-view"
          aria-label={localize('com_ui_stl_reset_view')}
          title={localize('com_ui_stl_reset_view')}
          onClick={() => handleRef.current?.reset()}
          className="bg-surface-secondary/80 text-text-secondary hover:text-text-primary absolute top-2 right-2 flex items-center gap-1 rounded px-2 py-1 text-xs max-md:min-h-10"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          {localize('com_ui_stl_reset_view')}
        </button>
      )}
      {isUnavailable && (
        <div
          data-testid="stl-unavailable"
          className="text-text-secondary flex h-full w-full items-center justify-center p-4 text-center text-sm"
        >
          {localize('com_ui_stl_unavailable')}
        </div>
      )}
    </div>
  );
}
