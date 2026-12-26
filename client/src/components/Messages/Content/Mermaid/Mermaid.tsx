import React, {
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RefreshCw } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { NAV_CLEARANCE } from '@librechat/chat/components';
import { useRecoilValue, useSetRecoilState } from 'recoil';
import { Button, Spinner, ThemeContext } from '@librechat/client';
import { useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { pendingProposalEditsByConvoId } from '@librechat/chat/react';
import {
  containerKey,
  contentVersionText,
  dataService,
  mermaidHeading,
  messagePartText,
  QueryKeys,
  restoreLine,
} from 'librechat-data-provider';
import type { SelectionContainer, TMessage } from 'librechat-data-provider';
import type { ProcessedMermaidSvg } from '~/utils/diagram/export';
import { isStrictlyNewer } from '~/components/Chat/Messages/Content/Parts/claim';
import {
  annotateMermaidSvg,
  makeMermaidDoc,
  mermaidSelectable,
  SEL_PATH_ATTR,
} from '~/selection/adapters/mermaid';
import type { MermaidDoc } from '~/selection/adapters/mermaid';
import ElementList from '~/selection/ElementList';
import VersionStrip from '~/selection/VersionStrip';
import { reloadContentVersions, useMermaidVersions } from '~/selection/useContentVersions';
import {
  isRouted,
  SelectionMenu,
  useReanchor,
  useSelectableSurface,
  useSelection,
} from '~/selection';
import ArtifactRow from '~/components/Chat/Messages/Content/Parts/ArtifactRow';
import { MERMAID_ARTIFACT_TYPE, type Artifact } from '~/common/artifacts';
import { artifactRowKind } from '~/utils/artifacts';
import useSvgProcessing from './useSvgProcessing';
import { useMessageContext } from '~/Providers';
import useMermaidZoom from './useMermaidZoom';
import MermaidDialog from './MermaidDialog';
import MermaidHeader from './MermaidHeader';
import ZoomControls from './ZoomControls';
import { isArtifactRoute } from '~/utils';
import { useLocalize } from '~/hooks';
import cn from '~/utils/cn';
import store from '~/store';

interface MermaidProps {
  children: string;
  id?: string;
  theme?: string;
  artifact?: Artifact;
  /**
   * Saves the file a code-execution diagram came from. Once the diagram
   * collapses into its trigger row, the row owns this action the way every
   * other file-backed artifact row does, so the caller's own header can
   * step aside instead of repeating the filename beside it.
   */
  onDownload?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Reports whether the diagram is currently rendered as its trigger row. */
  onRowModeChange?: (isRow: boolean) => void;
  /**
   * Name to show on the trigger row, when the caller holds a friendlier one
   * than the artifact's raw title — a sandbox-generated `_.flow-abcdef.mmd`
   * reads as `.flow.mmd` through `displayFilename`, and the row (plus its
   * download button's accessible name) must not regress to the internal
   * filename the way it would by falling back to `artifact.title`.
   */
  rowTitle?: string;
}

interface MermaidRendererProps
  extends Omit<MermaidProps, 'artifact' | 'onDownload' | 'onRowModeChange' | 'rowTitle'> {
  fillContainer?: boolean;
  onExpand?: () => void;
  onExportReady?: (data: ProcessedMermaidSvg | null) => void;
  exportFilename: string;
  showExpandButton?: boolean;
  showHeader?: boolean;
  /** Where this diagram sits in its message; set, the diagram can be selected. */
  selectContainer?: SelectionContainer;
  /** The version on screen, for the selection's addresses. */
  version?: number;
  /** The version strip, drawn under the header. */
  versionBar?: React.ReactNode;
  /** Elements the newest edit changed, outlined for a moment. */
  echoPaths?: string[];
}

/** The attribute an element an edit just changed carries for a moment. */
export const SEL_ECHO_ATTR = 'data-sel-echo';
const ECHO_MS = 2600;
const NO_ECHO: string[] = [];
let restoreSeq = 0;

/** The attribute a selected element of the inline drawing carries. */
export const SEL_ON_ATTR = 'data-sel-on';

const parseSvg = (svg: string): Element | null => {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  return parsed.querySelector('parsererror') ? null : parsed.documentElement;
};

/** `mermaid-2` -> 2: the diagram's place among the part's mermaid fences. */
const blockIndex = (id?: string): number => {
  const match = /(\d+)$/.exec(id ?? '');
  return match ? Number(match[1]) : 0;
};

const DIAGRAM_FENCE = /```(?:mermaid|drawio|draw\.io)[^\n]*\n([\s\S]*?)```/g;

/**
 * The diagram's place among its part's diagram fences, read from the stored text: the render
 * count is off by one when a reply remounts, and then the fence digest the head maps by misses.
 */
function blockOfSource(part: string, source: string, fallback: number): number {
  const body = source.trim();
  const fences = [...part.matchAll(DIAGRAM_FENCE)].map((fence) => fence[1].trim());
  const at = fences.indexOf(body);
  return at >= 0 ? at : fallback;
}

const Mermaid: React.FC<MermaidProps> = memo((props) => {
  const {
    children,
    id,
    theme,
    artifact: artifactProp,
    onDownload,
    onRowModeChange,
    rowTitle,
  } = props;
  const localize = useLocalize();
  const location = useLocation();
  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const { messageId, partIndex, conversationId } = useMessageContext();
  const messageCache = useQueryClient();
  const block = useMemo(() => {
    const fallback = blockIndex(id);
    const message = messageCache
      .getQueryData<TMessage[]>([QueryKeys.messages, conversationId])
      ?.find((one) => one.messageId === messageId);
    return message
      ? blockOfSource(messagePartText(message, partIndex ?? 0), String(children), fallback)
      : fallback;
  }, [messageCache, conversationId, messageId, partIndex, children, id]);
  const versions = useMermaidVersions(conversationId, messageId, partIndex ?? 0, block);
  const current = versions.length + 1;
  const latest = versions[versions.length - 1];
  const currentText = latest?.text ?? children;
  const [viewing, setViewing] = useState<number | null>(null);
  const shown = viewing != null && viewing < current ? viewing : current;
  const shownText =
    shown === current
      ? currentText
      : (contentVersionText(children, versions, shown) ?? currentText);
  const artifactButtonRef = useRef<HTMLButtonElement>(null);
  const shouldFocusArtifactCardRef = useRef(false);
  const currentArtifactId = useRecoilValue(store.currentArtifactId);
  const setArtifacts = useSetRecoilState(store.artifactsState);
  const setCurrentArtifactId = useSetRecoilState(store.currentArtifactId);
  const setArtifactsVisible = useSetRecoilState(store.artifactsVisibility);
  const defaultTitle = localize('com_ui_mermaid_diagram');
  const canOpenArtifact = isArtifactRoute(location.pathname);
  /* Each content part renders its own markdown tree, so the per-message
   * Mermaid counter restarts at zero in every part: diagrams sitting either
   * side of a tool call would otherwise share an id within one message. */
  const artifactScope = messageId ? `${messageId}-part${partIndex ?? 0}` : instanceId;
  const artifactId = `mermaid-artifact-${artifactScope}-${id || instanceId}`;
  const artifact = useMemo<Artifact>(() => {
    if (artifactProp != null) {
      /* Unlike the no-`artifactProp` branch below, `content` preserves
       * `artifactProp.content` when provided: `ToolMermaidArtifact` may pass
       * a newer sibling's artifact (via `newestToolArtifactsAtom`) so opening
       * this card registers that newer version while `children` keeps
       * rendering this message's own inline diagram. */
      return {
        ...artifactProp,
        type: artifactProp.type ?? MERMAID_ARTIFACT_TYPE,
        title: artifactProp.title ?? defaultTitle,
        content: artifactProp.content ?? currentText,
        messageId: artifactProp.messageId ?? messageId,
      };
    }

    return {
      id: artifactId,
      identifier: artifactId,
      type: MERMAID_ARTIFACT_TYPE,
      title: defaultTitle,
      content: currentText,
      messageId,
      lastUpdateTime: Date.now(),
    };
  }, [artifactId, artifactProp, currentText, defaultTitle, messageId]);
  const isSelected = currentArtifactId === artifact.id;
  const selectContainer = useMemo<SelectionContainer | undefined>(
    () => (messageId ? { message: messageId, part: partIndex ?? 0, block } : undefined),
    [messageId, partIndex, block],
  );

  /* A version that arrives while the card is on screen: show it, and outline what changed. */
  const [echo, setEcho] = useState<string[]>(NO_ECHO);
  const seenVersionRef = useRef(current);
  useEffect(() => {
    if (current <= seenVersionRef.current) {
      seenVersionRef.current = current;
      return;
    }
    seenVersionRef.current = current;
    setViewing(null);
    setEcho(latest?.changed?.length ? latest.changed : NO_ECHO);
    const timer = setTimeout(() => setEcho(NO_ECHO), ECHO_MS);
    return () => clearTimeout(timer);
  }, [current, latest]);

  const queryClient = useQueryClient();
  const setPending = useSetAtom(pendingProposalEditsByConvoId(conversationId ?? ''));
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState<number | null>(null);
  /** Restore an older version (or Undo the newest edit) as a new version, and tell the model. */
  const restore = useCallback(
    async (version: number, undo: boolean) => {
      if (!conversationId || !selectContainer || !messageId) {
        return;
      }
      setBusy(true);
      try {
        const title = mermaidHeading(currentText).title;
        const result = await dataService.restoreSelectionVersion(conversationId, {
          target: containerKey('mermaid', selectContainer),
          version,
        });
        await reloadContentVersions(queryClient, conversationId, messageId);
        const line = restoreLine({
          title,
          restoredFrom: result.restoredFrom,
          to: result.version,
          ...(undo
            ? { undo: { of: current, also: (latest?.also ?? []).map((one) => one.label) } }
            : {}),
        });
        restoreSeq += 1;
        setPending((prev) => [
          ...prev,
          {
            key: `mermaid:${messageId}:${result.version}:${restoreSeq}`,
            label: line,
            text: line,
            send: true,
          },
        ]);
      } finally {
        setBusy(false);
      }
    },
    [
      conversationId,
      selectContainer,
      messageId,
      currentText,
      queryClient,
      current,
      latest,
      setPending,
    ],
  );
  const canRestore = isRouted(conversationId) && selectContainer != null;
  const versionBar =
    current > 1 ? (
      <VersionStrip
        shown={shown}
        current={current}
        busy={busy}
        onStep={(version) => setViewing(version >= current ? null : Math.max(1, version))}
        onRestore={canRestore ? () => void restore(shown, false) : undefined}
        also={
          latest?.by === 'model' && dismissed !== current
            ? (latest.also ?? []).map((one) => one.label)
            : undefined
        }
        onUndo={canRestore && latest ? () => void restore(latest.from, true) : undefined}
        onDismiss={() => setDismissed(current)}
      />
    ) : null;
  const [isArtifactCard, setIsArtifactCard] = useState(() => canOpenArtifact && isSelected);

  const registerArtifact = useCallback(() => {
    setArtifacts((previousArtifacts) => {
      const existingArtifact = previousArtifacts?.[artifact.id];
      if (
        existingArtifact != null &&
        existingArtifact.content === artifact.content &&
        existingArtifact.type === artifact.type &&
        existingArtifact.title === artifact.title &&
        !isStrictlyNewer(artifact, existingArtifact)
      ) {
        return previousArtifacts;
      }
      // Never downgrade an already-registered version that is strictly newer
      // than what this instance is about to write, protecting against a stale
      // self-heal re-fire racing a sibling card's newer write.
      if (existingArtifact != null && isStrictlyNewer(existingArtifact, artifact)) {
        return previousArtifacts;
      }

      return { ...(previousArtifacts ?? {}), [artifact.id]: artifact };
    });
  }, [artifact, setArtifacts]);

  const openArtifact = useCallback(() => {
    registerArtifact();
    setCurrentArtifactId(artifact.id);
    setArtifactsVisible(true);
  }, [artifact.id, registerArtifact, setArtifactsVisible, setCurrentArtifactId]);

  const handleExpand = useCallback(() => {
    shouldFocusArtifactCardRef.current = true;
    setIsArtifactCard(true);
    openArtifact();
  }, [openArtifact]);

  const handleArtifactClick = useCallback(() => {
    if (!isSelected) {
      openArtifact();
      return;
    }

    setCurrentArtifactId(null);
    setArtifactsVisible(false);
  }, [isSelected, openArtifact, setArtifactsVisible, setCurrentArtifactId]);

  /* Closing the panel unmounts `Artifacts`, whose `useArtifacts` cleanup wipes
   * `artifactsState`. Subscribing to this diagram's slice re-fires the
   * registration once it goes missing, so reopening any card restores every
   * expanded diagram to the version navigator rather than just the one
   * clicked. `registerArtifact` no-ops when the entry already matches, so this
   * cannot loop. Mirrors the self-heal in `ToolArtifactCard`. */
  const existingEntry = useRecoilValue(store.artifactByIdSelector(artifact.id));

  useEffect(() => {
    if (!isArtifactCard) {
      return;
    }
    registerArtifact();
  }, [existingEntry, isArtifactCard, registerArtifact]);

  useEffect(() => {
    if (!isArtifactCard || !shouldFocusArtifactCardRef.current) {
      return;
    }
    artifactButtonRef.current?.focus();
    shouldFocusArtifactCardRef.current = false;
  }, [isArtifactCard]);

  const isRowMode = canOpenArtifact && isArtifactCard;
  useEffect(() => {
    onRowModeChange?.(isRowMode);
  }, [isRowMode, onRowModeChange]);

  if (isRowMode) {
    return (
      <ArtifactRow
        ref={artifactButtonRef}
        artifactId={artifact.id}
        title={rowTitle ?? artifact.title ?? defaultTitle}
        kind={artifactRowKind(artifact)}
        isSelected={isSelected}
        onOpen={handleArtifactClick}
        onDownload={onDownload}
      />
    );
  }

  return (
    <MermaidRenderer
      id={id}
      theme={theme}
      exportFilename={artifact.title ?? defaultTitle}
      onExpand={canOpenArtifact ? handleExpand : undefined}
      selectContainer={shown === current ? selectContainer : undefined}
      version={current}
      versionBar={versionBar}
      echoPaths={echo}
    >
      {shownText}
    </MermaidRenderer>
  );
});

export const MermaidRenderer = memo(function MermaidRenderer({
  children,
  id,
  theme,
  onExpand,
  onExportReady,
  exportFilename,
  fillContainer = false,
  showExpandButton = true,
  showHeader = true,
  selectContainer,
  version = 1,
  versionBar,
  echoPaths = NO_ECHO,
}: MermaidRendererProps) {
  const localize = useLocalize();
  /** A diagram is drawn for the appearance it is read in, and paper is white. */
  const paper =
    useContext(ThemeContext).resolvedMode === 'dark' ? 'print:invert print:hue-rotate-180' : '';
  const [showCode, setShowCode] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isFocusWithin, setIsFocusWithin] = useState(false);
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  const [showMobileControls, setShowMobileControls] = useState(false);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panLayerRef = useRef<HTMLDivElement>(null);
  const streamingCodeRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    setIsTouchDevice('ontouchstart' in window || navigator.maxTouchPoints > 0);
  }, []);

  const {
    blobUrl,
    processedSvg,
    svgDimensions,
    isLoading,
    error,
    lastValidSvgRef,
    initialScale,
    calculatedHeight,
  } = useSvgProcessing({ content: children, id, theme, retryCount, containerRef });

  const { conversationId } = useMessageContext();
  const selectable = selectContainer != null && isRouted(conversationId);
  const selection = useSelection(selectable ? conversationId : null);
  const [selectMode, setSelectMode] = useState(false);
  const svgHostRef = useRef<HTMLDivElement>(null);
  const selectDoc = useMemo<MermaidDoc | null>(() => {
    if (!selectable || !processedSvg || isLoading) {
      return null;
    }
    return makeMermaidDoc(selectContainer, children, parseSvg(processedSvg), version);
  }, [selectable, processedSvg, isLoading, selectContainer, children, version]);
  useReanchor(mermaidSelectable, selectDoc, selection);
  const surface = useSelectableSurface({
    type: mermaidSelectable,
    doc: selectDoc,
    selection,
    enabled: selectMode,
  });
  const selectElements = useMemo(
    () => (selectMode && selectDoc ? mermaidSelectable.elements(selectDoc) : []),
    [selectMode, selectDoc],
  );
  /* The drawing is inline (clickable, styleable) while selecting or while it holds a selection. */
  const inlineSvg =
    selectDoc != null && (selectMode || surface.selectedPaths.size > 0 || echoPaths.length > 0);
  const handleToggleSelect = useCallback(() => setSelectMode((on) => !on), []);

  useEffect(() => {
    const root = svgHostRef.current?.querySelector('svg');
    if (!inlineSvg || !root) {
      return;
    }
    annotateMermaidSvg(root);
    for (const el of Array.from(root.querySelectorAll(`[${SEL_PATH_ATTR}]`))) {
      const path = el.getAttribute(SEL_PATH_ATTR) ?? '';
      if (surface.selectedPaths.has(path)) {
        el.setAttribute(SEL_ON_ATTR, '');
      } else {
        el.removeAttribute(SEL_ON_ATTR);
      }
      if (echoPaths.includes(path)) {
        el.setAttribute(SEL_ECHO_ATTR, '');
      } else {
        el.removeAttribute(SEL_ECHO_ATTR);
      }
    }
    /* `blobUrl` too: the canvas mounts only once it is set, after the drawing is ready. */
  }, [inlineSvg, processedSvg, blobUrl, surface.selectedPaths, echoPaths]);

  const exportReadyRef = useRef(onExportReady);

  useEffect(() => {
    exportReadyRef.current = onExportReady;
    onExportReady?.(processedSvg == null ? null : { svg: processedSvg, dimensions: svgDimensions });
  }, [onExportReady, processedSvg, svgDimensions]);

  /* The preview tab unmounts when the panel switches to the code view, which
   * would otherwise leave the toolbar exporting a payload no longer on screen
   * and no longer matching an edited source. */
  useEffect(() => () => exportReadyRef.current?.(null), []);

  const {
    zoom,
    pan,
    isPanning,
    setContainerRef,
    handleZoomIn,
    handleZoomOut,
    handleResetZoom,
    handleMouseDown,
    handlePointerDown,
    handleKeyDown,
    consumeDidDrag,
  } = useMermaidZoom({
    containerRef,
    panLayerRef,
    touchPanMode: fillContainer ? 'always' : 'zoomed',
    wheelDep: `${blobUrl}:${isLoading}`,
  });

  const bindContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node;
      setContainerRef?.(node);
    },
    [setContainerRef],
  );

  useEffect(() => {
    if (isLoading && streamingCodeRef.current) {
      streamingCodeRef.current.scrollTop = streamingCodeRef.current.scrollHeight;
    }
  }, [children, isLoading]);

  const handleToggleCode = useCallback(() => setShowCode((prev) => !prev), []);
  const handleRetry = useCallback(() => setRetryCount((prev) => prev + 1), []);
  const handleExpand = useCallback(() => {
    if (onExpand != null) {
      onExpand();
      return;
    }
    setIsDialogOpen(true);
  }, [onExpand]);

  const handleContainerClick = useCallback(
    (e: React.MouseEvent | React.TouchEvent) => {
      if (consumeDidDrag?.()) {
        return;
      }
      if (!isTouchDevice) {
        return;
      }
      const target = e.target as HTMLElement;
      if (!target.closest('button, a, [role="button"]')) {
        setShowMobileControls((prev) => !prev);
      }
    },
    [consumeDidDrag, isTouchDevice],
  );

  const showControls = isTouchDevice
    ? showMobileControls || showCode
    : isHovered || isFocusWithin || showCode;

  const hoverHandlers = {
    onMouseEnter: () => setIsHovered(true),
    onMouseLeave: () => setIsHovered(false),
    onFocus: () => setIsFocusWithin(true),
    onBlur: (e: React.FocusEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
        setIsFocusWithin(false);
      }
    },
  };

  const diagramStyle = {
    width: svgDimensions ? `${svgDimensions.width * initialScale}px` : 'auto',
    height: svgDimensions ? `${svgDimensions.height * initialScale}px` : 'auto',
  };

  if (isLoading) {
    if (lastValidSvgRef.current && blobUrl) {
      return (
        <>
          {showExpandButton && onExpand == null && (
            <MermaidDialog
              open={isDialogOpen}
              onOpenChange={setIsDialogOpen}
              triggerRef={expandButtonRef}
              blobUrl={blobUrl}
              codeContent={children}
              exportSvg={processedSvg}
              exportDimensions={svgDimensions}
              exportFilename={exportFilename}
            />
          )}
          <div
            className={cn(
              'relative w-full overflow-hidden rounded-lg border transition-colors duration-200 motion-reduce:transition-none',
              fillContainer && 'flex h-full flex-col rounded-xl',
              showControls ? 'border-border-light' : 'border-transparent',
            )}
            {...hoverHandlers}
            onClick={handleContainerClick}
          >
            {showHeader && (
              <MermaidHeader
                className={cn(
                  showCode
                    ? 'border-border-light bg-surface-secondary relative z-20 border-b'
                    : 'absolute top-0 right-0 left-0 z-20',
                  showControls ? 'opacity-100' : 'pointer-events-none opacity-0',
                )}
                codeContent={children}
                showCode={showCode}
                showExpandButton={showExpandButton}
                expandButtonRef={expandButtonRef}
                expandLabel={onExpand != null ? localize('com_ui_open_as_artifact') : undefined}
                exportSvg={processedSvg}
                exportDimensions={svgDimensions}
                exportFilename={exportFilename}
                onExpand={handleExpand}
                onToggleCode={handleToggleCode}
              />
            )}
            {versionBar}
            {showCode && (
              <div className="bg-surface-primary-alt min-h-[9.375rem] p-4">
                <pre className="text-text-secondary overflow-auto font-mono text-xs whitespace-pre-wrap">
                  {children}
                </pre>
              </div>
            )}
            <div
              ref={bindContainerRef}
              hidden={showCode}
              role="group"
              tabIndex={0}
              aria-label={localize('com_ui_mermaid_diagram')}
              className={cn(
                'relative overflow-hidden rounded-md p-4 transition-colors duration-200 motion-reduce:transition-none',
                'focus-visible:ring-text-primary focus-visible:ring-2 focus-visible:outline-hidden',
                fillContainer && 'min-h-0 flex-1 rounded-lg',
                fillContainer || zoom > 1 ? 'touch-none' : 'touch-pan-y',
                'bg-surface-primary-alt',
                isPanning ? 'cursor-grabbing' : 'cursor-grab',
              )}
              style={fillContainer ? undefined : { height: `${calculatedHeight}px` }}
              data-testid={fillContainer ? 'mermaid-artifact-canvas' : undefined}
              onPointerDown={handlePointerDown}
              onMouseDown={handleMouseDown}
              onKeyDown={handleKeyDown}
            >
              <div className="border-border-light bg-surface-secondary text-text-secondary absolute inset-s-2 top-2 z-10 flex items-center gap-1 rounded border px-2 py-1 text-xs">
                <Spinner className="h-3 w-3" />
              </div>
              <div
                ref={panLayerRef}
                className={cn(
                  'absolute inset-0 flex items-center justify-center print:transform-none!',
                  isPanning
                    ? 'transition-none'
                    : 'transition-transform duration-100 ease-out motion-reduce:transition-none',
                )}
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                }}
              >
                <img
                  src={blobUrl}
                  alt={localize('com_ui_mermaid_diagram')}
                  className={cn('opacity-70 select-none', paper)}
                  style={diagramStyle}
                  draggable={false}
                />
              </div>
            </div>
            <div
              hidden={showCode}
              className={cn(
                'bg-surface-primary-alt flex shrink-0 items-center justify-end px-3 pb-3 transition-opacity duration-200 motion-reduce:transition-none print:hidden',
                showControls ? 'opacity-100' : 'pointer-events-none opacity-0',
              )}
            >
              <ZoomControls
                zoom={zoom}
                pan={pan}
                codeContent={children}
                onZoomIn={handleZoomIn}
                onZoomOut={handleZoomOut}
                onReset={handleResetZoom}
              />
            </div>
          </div>
        </>
      );
    }

    if (!showHeader) {
      return (
        <div
          className={cn(
            'border-border-light bg-surface-primary-alt text-text-secondary flex min-h-[12.5rem] w-full items-center justify-center rounded-lg border',
            fillContainer && 'h-full rounded-xl',
          )}
          role="status"
        >
          <Spinner className="size-5" aria-hidden="true" />
          <span className="sr-only">{localize('com_ui_loading')}</span>
        </div>
      );
    }

    return (
      <div
        className={cn(
          'border-border-light w-full overflow-hidden rounded-lg border',
          fillContainer && 'h-full rounded-xl',
        )}
      >
        <div className="border-border-light bg-surface-secondary text-text-secondary flex items-center gap-2 border-b px-4 py-2 font-sans text-xs">
          <Spinner className="h-3 w-3" />
          <span className="font-medium">{localize('com_ui_mermaid')}</span>
        </div>
        <pre
          ref={streamingCodeRef}
          className="bg-surface-primary-alt text-text-secondary max-h-[21.875rem] min-h-[9.375rem] overflow-auto p-4 font-mono text-xs whitespace-pre-wrap"
        >
          {children}
        </pre>
      </div>
    );
  }

  if (error) {
    return (
      <div className="border-border-light w-full overflow-hidden rounded-lg border">
        {showHeader && (
          <MermaidHeader
            codeContent={children}
            showCode={showCode}
            onToggleCode={handleToggleCode}
          />
        )}
        {versionBar}
        {showCode ? (
          <div className="border-border-light bg-surface-primary-alt border-t p-4">
            <pre className="text-text-secondary overflow-auto text-xs whitespace-pre-wrap">
              {children}
            </pre>
          </div>
        ) : (
          <div className="border-border-light bg-surface-tertiary border-t p-4">
            <div className={cn('mb-2 flex items-center justify-between', NAV_CLEARANCE.pad)}>
              <span className="text-text-destructive font-semibold">
                {localize('com_ui_mermaid_failed')}
              </span>
              <Button
                variant="quiet"
                size="sm"
                onClick={handleRetry}
                className="h-auto gap-1 rounded px-2 py-1 text-xs"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                {localize('com_ui_retry')}
              </Button>
            </div>
            <pre className="text-text-destructive overflow-auto text-xs">{error.message}</pre>
          </div>
        )}
      </div>
    );
  }

  if (!blobUrl) {
    return null;
  }

  return (
    <>
      {showExpandButton && onExpand == null && (
        <MermaidDialog
          open={isDialogOpen}
          onOpenChange={setIsDialogOpen}
          triggerRef={expandButtonRef}
          blobUrl={blobUrl}
          codeContent={children}
          exportSvg={processedSvg}
          exportDimensions={svgDimensions}
          exportFilename={exportFilename}
        />
      )}
      <div
        className={cn(
          'border-border-light relative w-full overflow-hidden rounded-lg border transition-colors duration-200 motion-reduce:transition-none print:break-inside-avoid',
          fillContainer && 'flex h-full flex-col rounded-xl',
        )}
        {...hoverHandlers}
        onClick={handleContainerClick}
      >
        {showHeader && (
          <MermaidHeader
            className="border-border-light bg-surface-secondary border-b"
            actionsClassName="transition-opacity duration-200 motion-reduce:transition-none print:hidden"
            codeContent={children}
            showCode={showCode}
            showExpandButton={showExpandButton}
            expandButtonRef={expandButtonRef}
            expandLabel={onExpand != null ? localize('com_ui_open_as_artifact') : undefined}
            exportSvg={processedSvg}
            exportDimensions={svgDimensions}
            exportFilename={exportFilename}
            onExpand={handleExpand}
            onToggleCode={handleToggleCode}
            selectMode={selectMode}
            onToggleSelect={selectable ? handleToggleSelect : undefined}
          />
        )}
        {versionBar}
        {showCode && (
          <div className="bg-surface-primary-alt p-4">
            <pre className="text-text-secondary overflow-auto text-xs whitespace-pre-wrap">
              {children}
            </pre>
          </div>
        )}
        <div
          ref={bindContainerRef}
          hidden={showCode}
          role="group"
          tabIndex={0}
          aria-label={localize('com_ui_mermaid_diagram')}
          className={cn(
            'relative overflow-hidden p-4 transition-colors duration-200 motion-reduce:transition-none',
            'focus-visible:ring-text-primary focus-visible:ring-2 focus-visible:outline-hidden',
            fillContainer && 'min-h-0 flex-1 rounded-lg',
            fillContainer || zoom > 1 ? 'touch-none' : 'touch-pan-y',
            'bg-surface-primary-alt',
            selectMode && 'cursor-default',
            !selectMode && (isPanning ? 'cursor-grabbing' : 'cursor-grab'),
          )}
          style={fillContainer ? undefined : { height: `${calculatedHeight}px` }}
          data-testid={fillContainer ? 'mermaid-artifact-canvas' : undefined}
          /* Selecting is clicking: a pan captures the pointer, and the click would land on the
             canvas instead of the element. */
          onPointerDown={selectMode ? undefined : handlePointerDown}
          onMouseDown={selectMode ? undefined : handleMouseDown}
          onKeyDown={handleKeyDown}
        >
          <div
            ref={panLayerRef}
            className={cn(
              'absolute inset-0 flex items-center justify-center print:transform-none!',
              isPanning
                ? 'transition-none'
                : 'transition-transform duration-100 ease-out motion-reduce:transition-none',
            )}
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            }}
          >
            {inlineSvg ? (
              <div
                ref={svgHostRef}
                role="group"
                tabIndex={selectMode ? 0 : -1}
                aria-label={localize('com_ui_mermaid_diagram')}
                data-testid="mermaid-inline-svg"
                data-select-mode={selectMode ? 'true' : undefined}
                className={cn('mermaid-selectable select-none', paper)}
                style={diagramStyle}
                dangerouslySetInnerHTML={{ __html: processedSvg ?? '' }}
                {...surface.handlers}
              />
            ) : (
              <img
                src={blobUrl}
                alt={localize('com_ui_mermaid_diagram')}
                className={cn('select-none', paper)}
                style={diagramStyle}
                draggable={false}
              />
            )}
          </div>
        </div>
        <div
          hidden={showCode}
          className={cn(
            'bg-surface-primary-alt flex shrink-0 items-center justify-end px-3 pb-3 transition-opacity duration-200 motion-reduce:transition-none print:hidden',
            /* The pane keeps its zoom bar: on touch nothing hovers, and a hidden bar read as an
               empty strip under the diagram. */
            showControls || fillContainer ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
        >
          <ZoomControls
            zoom={zoom}
            pan={pan}
            codeContent={children}
            onZoomIn={handleZoomIn}
            onZoomOut={handleZoomOut}
            onReset={handleResetZoom}
          />
        </div>
        {selectMode && !showCode && (
          <ElementList
            elements={selectElements}
            selected={surface.selectedPaths}
            onToggle={surface.toggle}
            collapsed={selectElements[0]?.kind !== 'span'}
          />
        )}
      </div>
      <SelectionMenu
        menu={surface.menu}
        onAdd={surface.attach}
        onClear={surface.clearHere}
        onClose={surface.closeMenu}
      />
    </>
  );
});

Mermaid.displayName = 'Mermaid';
MermaidRenderer.displayName = 'MermaidRenderer';

export default Mermaid;
