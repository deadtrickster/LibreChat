import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type MutableRefObject,
} from 'react';
import { FileText, RotateCcw, TriangleAlert } from 'lucide-react';
import { Spinner } from '@librechat/client';
import {
  SandpackPreview,
  SandpackProvider,
  useSandpack,
} from '@codesandbox/sandpack-react/unstyled';
import type {
  SandpackProviderProps,
  SandpackPreviewRef,
} from '@codesandbox/sandpack-react/unstyled';
import type { SandpackStartupConfig } from '~/utils/artifacts';
import type { ArtifactFiles } from '~/common';
import { sharedFiles, buildSandpackOptions } from '~/utils/artifacts';
import { useLocalize } from '~/hooks';

/** How long the preview's sandbox host gets to answer before the pane says it did not. */
export const PREVIEW_TIMEOUT_MS = 15_000;

type PreviewState = 'loading' | 'ready' | 'failed';

const actionButton =
  'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-border-medium px-3 text-sm text-text-primary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary';

/** Opens the source as plain text, never as a page of this origin where its scripts would run. */
export function openRawSource(code: string, view: typeof window = window) {
  const url = view.URL.createObjectURL(new Blob([code], { type: 'text/plain;charset=utf-8' }));
  view.open(url, '_blank', 'noopener,noreferrer');
  view.setTimeout(() => view.URL.revokeObjectURL(url), 60_000);
}

/**
 * The preview frame's state, drawn over it. The client says `done` once its sandbox host has
 * answered; a host that never answers (offline, blocked, down) leaves a blank frame otherwise.
 */
function PreviewStatus({ rawCode, onRetry }: { rawCode: string; onRetry: () => void }) {
  const localize = useLocalize();
  const { listen, sandpack } = useSandpack();
  const [state, setState] = useState<PreviewState>('loading');
  const [box, setBox] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = setTimeout(
      () => setState((now) => (now === 'loading' ? 'failed' : now)),
      PREVIEW_TIMEOUT_MS,
    );
    /* A late answer still wins: a slow host is not a failed one. */
    const stop = listen((message) => {
      if (message.type === 'done') {
        clearTimeout(timer);
        setState('ready');
      }
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [listen]);

  useEffect(() => {
    if (sandpack.status === 'done') {
      setState('ready');
    }
  }, [sandpack.status]);

  if (state === 'ready') {
    return null;
  }
  if (state === 'loading') {
    return (
      <div
        className="bg-surface-primary text-text-secondary absolute inset-0 flex items-center justify-center gap-2 text-sm"
        role="status"
        data-testid="artifact-preview-loading"
      >
        <Spinner className="size-4" aria-hidden="true" />
        <span>{localize('com_ui_artifact_preview_loading')}</span>
      </div>
    );
  }
  return (
    <div
      ref={setBox}
      className="bg-surface-primary text-text-primary absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-auto p-6 text-center"
      role="alert"
      data-testid="artifact-preview-failed"
    >
      <TriangleAlert className="text-text-warning size-6 shrink-0" aria-hidden="true" />
      <p className="text-sm font-medium">{localize('com_ui_artifact_preview_failed')}</p>
      <p className="text-text-secondary max-w-sm text-xs">
        {localize('com_ui_artifact_preview_failed_info')}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <button
          type="button"
          className={actionButton}
          data-testid="artifact-preview-retry"
          onClick={onRetry}
        >
          <RotateCcw className="size-4" aria-hidden="true" />
          {localize('com_ui_retry')}
        </button>
        {rawCode !== '' && (
          <button
            type="button"
            className={actionButton}
            data-testid="artifact-preview-raw"
            onClick={() =>
              openRawSource(
                rawCode,
                (box?.ownerDocument.defaultView as typeof window | null) ?? window,
              )
            }
          >
            <FileText className="size-4" aria-hidden="true" />
            {localize('com_ui_artifact_preview_open_raw')}
          </button>
        )}
      </div>
    </div>
  );
}

export const ArtifactPreview = memo(function ({
  files,
  fileKey,
  template,
  sharedProps,
  previewRef,
  currentCode,
  startupConfig,
}: {
  files: ArtifactFiles;
  fileKey: string;
  template: SandpackProviderProps['template'];
  sharedProps: Partial<SandpackProviderProps>;
  previewRef: MutableRefObject<SandpackPreviewRef>;
  currentCode?: string;
  startupConfig?: SandpackStartupConfig;
}) {
  /* Retry builds the client again: a host that never answered leaves nothing to refresh. */
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const artifactFiles = useMemo(() => {
    if (Object.keys(files).length === 0) {
      return files;
    }
    const code = currentCode ?? '';
    if (!code) {
      return files;
    }
    return {
      ...files,
      [fileKey]: { code },
    };
  }, [currentCode, files, fileKey]);

  const options: SandpackProviderProps['options'] = useMemo(
    () => buildSandpackOptions(template, startupConfig),
    [startupConfig, template],
  );

  if (Object.keys(artifactFiles).length === 0) {
    return null;
  }

  const entry = artifactFiles[fileKey] as string | { code?: string } | undefined;
  const rawCode = typeof entry === 'string' ? entry : (entry?.code ?? '');

  return (
    <SandpackProvider
      key={attempt}
      files={{ ...artifactFiles, ...sharedFiles }}
      options={options}
      {...sharedProps}
      template={template}
    >
      <div className="relative flex h-full w-full grow flex-col">
        <SandpackPreview
          showOpenInCodeSandbox={false}
          showRefreshButton={false}
          tabIndex={0}
          ref={previewRef}
        />
        <PreviewStatus rawCode={rawCode} onRetry={retry} />
      </div>
    </SandpackProvider>
  );
});
