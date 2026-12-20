import { Component, Suspense, lazy } from 'react';
import { AlertTriangle, Box, Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { TranslationKeys } from '~/hooks';
import type { StlBounds } from '~/utils/stlScene';
import type { StlErrorCode } from '~/utils/stl';
import type { StlLoadState } from './useStlModel';
import { useLocalize } from '~/hooks';
import { logger } from '~/utils';

/** three.js is a separate chunk: a conversation with no STL never downloads it. */
const StlViewer = lazy(() => import('./StlViewer'));

export const STL_ERROR_KEYS: Record<StlErrorCode, TranslationKeys> = {
  too_large: 'com_ui_stl_too_large',
  too_many_triangles: 'com_ui_stl_too_many_triangles',
  empty: 'com_ui_stl_empty',
  malformed: 'com_ui_stl_malformed',
};

/** A chunk that fails to load or a renderer that throws stays inside the card. */
class StlViewerBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    logger.error('[StlViewer] the 3D viewer failed', error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function StageNotice({
  icon,
  text,
  testId,
  code,
}: {
  icon: ReactNode;
  text: string;
  testId: string;
  code?: StlErrorCode;
}) {
  return (
    <div
      data-testid={testId}
      data-code={code}
      role={code ? 'status' : undefined}
      className="text-text-secondary flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-sm"
    >
      {icon}
      <span>{text}</span>
    </div>
  );
}

export interface StlModelStageProps {
  state: StlLoadState;
  bounds: StlBounds | null;
  wireframe: boolean;
  /** Whether the 3D viewer may mount here; off screen or behind a dialog keeps the poster. */
  showViewer: boolean;
  thumbnail: string | null;
  onThumbnail?: (dataUrl: string | null) => void;
}

/** Loading, failure, poster or the lazy 3D viewer — one box for the card and its dialog. */
export function StlModelStage({
  state,
  bounds,
  wireframe,
  showViewer,
  thumbnail,
  onThumbnail,
}: StlModelStageProps) {
  const localize = useLocalize();
  const model = state.status === 'ready' ? state.model : null;

  return (
    <>
      {state.status === 'loading' && (
        <StageNotice
          testId="stl-loading"
          icon={<Loader2 className="size-5 animate-spin" aria-hidden="true" />}
          text={localize('com_ui_loading')}
        />
      )}
      {state.status === 'error' && (
        <StageNotice
          testId="stl-error"
          code={state.code}
          icon={<AlertTriangle className="size-5" aria-hidden="true" />}
          text={localize(STL_ERROR_KEYS[state.code])}
        />
      )}
      {model && bounds && showViewer && (
        <StlViewerBoundary
          fallback={
            <StageNotice
              testId="stl-viewer-failed"
              icon={<AlertTriangle className="size-5" aria-hidden="true" />}
              text={localize('com_ui_stl_unavailable')}
            />
          }
        >
          <Suspense
            fallback={
              <StageNotice
                testId="stl-viewer-loading"
                icon={<Loader2 className="size-5 animate-spin" aria-hidden="true" />}
                text={localize('com_ui_loading')}
              />
            }
          >
            <StlViewer
              positions={model.positions}
              bounds={bounds}
              wireframe={wireframe}
              className="h-full w-full"
              onThumbnail={onThumbnail}
            />
          </Suspense>
        </StlViewerBoundary>
      )}
      {model && !showViewer && (
        <div className="flex h-full w-full items-center justify-center">
          {thumbnail ? (
            <img src={thumbnail} alt="" className="max-h-full max-w-full object-contain" />
          ) : (
            <Box className="text-text-secondary size-10" aria-hidden="true" />
          )}
        </div>
      )}
    </>
  );
}
