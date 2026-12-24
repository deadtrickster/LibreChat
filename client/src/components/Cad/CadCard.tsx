/**
 * The first-party CAD card: a version strip, a Select mode, the topology filter, views, the part
 * tree and full screen around a sandboxed three-cad-viewer frame. Picks leave the frame as paths
 * and land in the shared selection; the card outlines what is selected (and what an edit
 * changed), and on a phone opens a bottom sheet with the picked face's edges in groups.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Boxes, ChevronLeft, ChevronRight, Crosshair, Maximize2, Minimize2, X } from 'lucide-react';
import { ThemeContext } from '@librechat/client';
import {
  cadIndex,
  cadLabel,
  cadRef,
  cadVersionNumber,
  contentKey,
  dataService,
} from 'librechat-data-provider';
import type { CadHistory, CadTopology, SelectionEntry } from 'librechat-data-provider';
import { useInView } from '~/components/Chat/Messages/Content/Stl/useInView';
import { cadSelectable, makeCadDoc } from '~/selection/adapters/cad';
import { cadEchoFamily } from '~/selection/cadEcho';
import { selectionKey, useSelection } from '~/selection/store';
import useReanchor from '~/selection/useReanchor';
import VersionStrip from '~/selection/VersionStrip';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import cn from '~/utils/cn';
import { cadFrameDocument, loadCadAssets } from './useCadAssets';
import type { CadFrameAssets } from './cadFramePage';

export type CadFilter = 'face' | 'edge' | 'body' | 'vertex';

const FILTERS: CadFilter[] = ['face', 'edge', 'body', 'vertex'];
const FILTER_KEYS: Record<CadFilter, TranslationKeys> = {
  face: 'com_ui_cad_face',
  edge: 'com_ui_cad_edge',
  body: 'com_ui_cad_body',
  vertex: 'com_ui_cad_vertex',
};

const VIEWS = ['iso', 'top', 'front', 'right', 'back', 'bottom'] as const;
const VIEW_KEYS: Record<(typeof VIEWS)[number], TranslationKeys> = {
  iso: 'com_ui_cad_view_iso',
  top: 'com_ui_cad_view_top',
  front: 'com_ui_cad_view_front',
  right: 'com_ui_cad_view_right',
  back: 'com_ui_cad_view_back',
  bottom: 'com_ui_cad_view_bottom',
};

const CARD_CSS = `
.cad-toolbar-menu { display: none; }
[data-testid="cad-card"] :is(button, select, summary, a[href], [tabindex]):focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
@media (max-height: 480px) and (orientation: landscape) {
  .cad-toolbar-extra { display: none !important; }
  .cad-toolbar-menu { display: inline-flex !important; }
  .cad-filter-row { display: none !important; }
}
`;

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia(query).matches;
  });
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, [query]);
  return matches;
}

interface CadPick {
  paths: string[];
  shift?: boolean;
}

function CadSurface({
  html,
  theme,
  modelId,
  version,
  view,
  filter,
  selectMode,
  selected,
  changed,
  viewDir,
  viewSeq,
  onPick,
  onError,
  title,
}: {
  html: string;
  theme: 'light' | 'dark';
  modelId: string;
  version: number;
  view: ArrayBuffer | null;
  filter: CadFilter | 'none';
  selectMode: boolean;
  selected: string[];
  changed: string[];
  viewDir: string;
  viewSeq: number;
  onPick: (pick: CadPick) => void;
  onError: (message: string) => void;
  title: string;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const onPickRef = useRef(onPick);
  const onErrorRef = useRef(onError);
  onPickRef.current = onPick;
  onErrorRef.current = onError;

  const send = useCallback((message: Record<string, unknown>, transfer?: Transferable[]) => {
    frameRef.current?.contentWindow?.postMessage(message, '*', transfer ?? []);
  }, []);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) {
        return;
      }
      const data = event.data as {
        type?: string;
        paths?: string[];
        shift?: boolean;
        message?: string;
      };
      if (!data || typeof data !== 'object') {
        return;
      }
      if (data.type === 'cad:ready') {
        setReady(true);
      } else if (data.type === 'cad:pick') {
        onPickRef.current({
          paths: Array.isArray(data.paths) ? data.paths : [],
          shift: !!data.shift,
        });
      } else if (data.type === 'cad:error') {
        onErrorRef.current(String(data.message || 'cad frame error'));
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  useEffect(() => {
    if (!ready || !view) {
      return;
    }
    const copy = view.slice(0);
    send({ type: 'cad:render', modelId, version, view: copy }, [copy]);
  }, [ready, view, modelId, version, send]);

  useEffect(() => {
    if (ready) {
      send({ type: 'cad:filter', filter });
    }
  }, [ready, filter, send]);

  useEffect(() => {
    if (ready) {
      send({ type: 'cad:select-mode', on: selectMode });
    }
  }, [ready, selectMode, send]);

  useEffect(() => {
    if (ready) {
      send({ type: 'cad:highlight', selected, changed });
    }
  }, [ready, selected, changed, send]);

  useEffect(() => {
    if (ready) {
      send({ type: 'cad:theme', theme });
    }
  }, [ready, theme, send]);

  useEffect(() => {
    if (ready && viewSeq > 0) {
      send({ type: 'cad:view', view: viewDir });
    }
  }, [ready, viewSeq, viewDir, send]);

  return (
    <iframe
      ref={frameRef}
      data-testid="cad-frame"
      title={title}
      sandbox="allow-scripts"
      srcDoc={html}
      className="block h-full w-full border-0 bg-transparent"
    />
  );
}

interface TreeRow {
  path: string;
  label: string;
  faces: { path: string; label: string }[];
}

function treeRows(topology: CadTopology): TreeRow[] {
  const bodies = topology.bodies ?? [];
  const faces = topology.faces ?? [];
  return bodies.map((body) => ({
    path: body.path,
    label: cadLabel(body, topology),
    faces: faces
      .filter((face) => face.path.startsWith(`${body.path}/`))
      .map((face) => ({ path: face.path, label: cadLabel(face, topology) })),
  }));
}

/** A face's edges grouped the way a phone bottom sheet lists them (S20). */
function faceEdgeGroups(topology: CadTopology, facePath: string) {
  const index = cadIndex(topology);
  const face = index.get(facePath);
  const edges = (Array.isArray(face?.edges) ? (face?.edges ?? []) : [])
    .map((path) => index.get(String(path)))
    .filter((edge): edge is NonNullable<typeof edge> => edge != null);
  const hole = edges.filter((edge) => edge.curve === 'circle');
  const outer = edges.filter((edge) => edge.curve !== 'circle');
  return { face, hole, outer };
}

export interface CadCardProps {
  modelId: string;
  version: number;
  conversationId?: string | null;
}

export default function CadCard({ modelId, version, conversationId }: CadCardProps) {
  const localize = useLocalize();
  const themeContext = useContext(ThemeContext) as { resolvedMode?: string } | undefined;
  const theme: 'light' | 'dark' = themeContext?.resolvedMode === 'dark' ? 'dark' : 'light';
  const selection = useSelection(conversationId);
  const queryClient = useQueryClient();
  const echo = useAtomValue(cadEchoFamily(modelId));
  const setEcho = useSetAtom(cadEchoFamily(modelId));

  const phone = !useMedia('(min-width: 640px)');
  const desktop = useMedia('(min-width: 1024px)');
  const landscape = useMedia('(orientation: landscape)');
  const treeSidebar = desktop || (!phone && landscape);

  const [wrapRef, inView] = useInView<HTMLDivElement>();
  const [assets, setAssets] = useState<CadFrameAssets | null>(null);
  const [assetError, setAssetError] = useState<string | null>(null);
  const [frameError, setFrameError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [filter, setFilter] = useState<CadFilter>('face');
  const [selectMode, setSelectMode] = useState(false);
  const [treeOpen, setTreeOpen] = useState(treeSidebar);
  const [sheet, setSheet] = useState<{ kind: 'tree' } | { kind: 'edges'; path: string } | null>(
    null,
  );
  const [cycle, setCycle] = useState<{ paths: string[]; index: number } | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [viewDir, setViewDir] = useState<string>('iso');
  const [viewSeq, setViewSeq] = useState(0);
  const [busy, setBusy] = useState(false);
  const themeAtLoad = useRef<'light' | 'dark'>(theme);

  const active = inView || fullscreen;

  useEffect(() => {
    setTreeOpen(treeSidebar);
  }, [treeSidebar]);

  useEffect(() => {
    if (!active || assets) {
      return;
    }
    let alive = true;
    loadCadAssets()
      .then((loaded) => {
        if (alive) {
          setAssets(loaded);
        }
      })
      .catch((error) => {
        if (alive) {
          setAssetError(String((error as Error)?.message || error));
        }
      });
    return () => {
      alive = false;
    };
  }, [active, assets]);

  const historyQuery = useQuery<CadHistory>(
    ['cadHistory', modelId],
    () => dataService.getCadHistory(modelId),
    { enabled: !!modelId, staleTime: 5_000, refetchOnWindowFocus: true },
  );
  const latest = historyQuery.data?.latest
    ? cadVersionNumber(historyQuery.data.latest, version)
    : version;
  const current = Math.max(latest, version);
  const shown = viewing != null && viewing < current ? Math.max(1, viewing) : current;

  const currentTopoQuery = useQuery<CadTopology>(
    ['cadTopology', modelId, current],
    () => dataService.getCadTopology(modelId, current),
    { enabled: active && current > 0, staleTime: 30_000 },
  );
  const shownTopoQuery = useQuery<CadTopology>(
    ['cadTopology', modelId, shown],
    () => dataService.getCadTopology(modelId, shown),
    { enabled: active && shown > 0 && shown !== current, staleTime: 30_000 },
  );
  const viewQuery = useQuery<ArrayBuffer>(
    ['cadView', modelId, shown],
    async () => (await dataService.getCadView(modelId, shown)).data,
    { enabled: active && shown > 0, staleTime: 30_000 },
  );
  const topology = shown === current ? currentTopoQuery.data : shownTopoQuery.data;
  const viewBytes = viewQuery.data ?? null;
  const docLatest = useMemo(
    () => (currentTopoQuery.data ? makeCadDoc(modelId, current, currentTopoQuery.data) : null),
    [modelId, current, currentTopoQuery.data],
  );
  const docShown = useMemo(
    () => (topology ? makeCadDoc(modelId, shown, topology) : null),
    [modelId, shown, topology],
  );

  useReanchor(cadSelectable, docLatest, selection);

  const groupKey = `cad:c:${modelId}`;
  const entries = useMemo(
    () => selection.entries.filter((entry) => contentKey(entry.ref) === groupKey),
    [selection.entries, groupKey],
  );
  const liveEntries = useMemo(() => entries.filter((entry) => !entry.stale), [entries]);

  const highlightSelected = useMemo(() => {
    if (shown !== current) {
      return [];
    }
    const out = new Set<string>();
    for (const entry of entries) {
      if (!entry.stale) {
        out.add(entry.ref.path);
      }
      for (const part of entry.fate?.parts ?? []) {
        out.add(part.path);
      }
    }
    return [...out];
  }, [entries, shown, current]);

  const changedPaths = useMemo(
    () => (echo && echo.version === shown ? echo.changed : []),
    [echo, shown],
  );

  const html = useMemo(
    () => (assets ? cadFrameDocument(assets, themeAtLoad.current) : null),
    [assets],
  );

  const buildEntries = useCallback(
    (paths: string[]): SelectionEntry[] => {
      if (!docLatest) {
        return [];
      }
      const index = cadIndex(docLatest.topology);
      const built: SelectionEntry[] = [];
      for (const path of paths) {
        if (!index.has(path)) {
          continue;
        }
        const ref = cadRef(modelId, docLatest.version, path);
        const described = cadSelectable.describe(docLatest, ref, 'ids');
        built.push({
          ref,
          kind: described.kind,
          ...(described.noun ? { noun: described.noun } : {}),
          label: described.label,
        });
      }
      return built;
    },
    [docLatest, modelId],
  );

  const pickPath = useCallback(
    (path: string, additive: boolean) => {
      if (!docLatest || shown !== current) {
        return;
      }
      const [entry] = buildEntries([path]);
      if (!entry) {
        return;
      }
      if (additive) {
        selection.toggle(entry);
      } else {
        selection.replaceIn(docLatest, [entry]);
      }
    },
    [buildEntries, docLatest, selection, shown, current],
  );

  const selectPaths = useCallback(
    (paths: string[]) => {
      if (!docLatest || shown !== current) {
        return;
      }
      const built = buildEntries(paths);
      if (built.length > 0) {
        selection.replaceIn(docLatest, built);
      }
    },
    [buildEntries, docLatest, selection, shown, current],
  );

  const handlePick = useCallback(
    (pick: CadPick) => {
      if (shown !== current || !docLatest) {
        return;
      }
      setFrameError(null);
      if (pick.paths.length === 0) {
        setCycle(null);
        return;
      }
      if (filter === 'edge' && !pick.shift && pick.paths.length > 1) {
        setCycle({ paths: pick.paths, index: 0 });
        pickPath(pick.paths[0], false);
        return;
      }
      setCycle(null);
      pickPath(pick.paths[0], !!pick.shift);
      if (phone && filter === 'face') {
        setSheet({ kind: 'edges', path: pick.paths[0] });
      }
    },
    [shown, current, docLatest, filter, phone, pickPath],
  );

  const stepCycle = (delta: number) => {
    if (!cycle) {
      return;
    }
    const index = (cycle.index + delta + cycle.paths.length) % cycle.paths.length;
    setCycle({ paths: cycle.paths, index });
    pickPath(cycle.paths[index], false);
  };

  const chooseFilter = (next: CadFilter) => {
    setFilter(next);
    setSelectMode(true);
    setCycle(null);
    setSheet(null);
  };

  const toggleSelect = () => {
    setSelectMode((on) => !on);
  };

  const restore = useCallback(
    async (targetVersion: number) => {
      if (!conversationId || conversationId === 'new') {
        return;
      }
      setBusy(true);
      try {
        const result = await dataService.restoreSelectionVersion(conversationId, {
          target: `cad:c:${modelId}`,
          version: targetVersion,
        });
        setViewing(null);
        setEcho(null);
        await Promise.all([
          queryClient.invalidateQueries(['cadHistory', modelId]),
          queryClient.invalidateQueries(selectionKey(conversationId)),
          queryClient.invalidateQueries(['cadTopology', modelId, result.version]),
          queryClient.invalidateQueries(['cadView', modelId, result.version]),
        ]);
      } catch (error) {
        setFrameError(String((error as Error)?.message || error));
      } finally {
        setBusy(false);
      }
    },
    [conversationId, modelId, queryClient, setEcho],
  );

  useEffect(() => {
    if (!active) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'escape') {
        if (fullscreen) {
          setFullscreen(false);
          event.preventDefault();
          return;
        }
        setSheet(null);
        setCycle(null);
        return;
      }
      if (key === 'e') {
        chooseFilter('edge');
      } else if (key === 'f') {
        chooseFilter('face');
      } else if (key === 's') {
        chooseFilter('body');
      } else if (key === 'v') {
        chooseFilter('vertex');
      } else if (key === 'n') {
        setSelectMode(false);
      } else {
        return;
      }
      event.preventDefault();
    };
    /* Capture runs before the card root's stopPropagation, so shortcuts work with focus inside. */
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active, fullscreen]);

  const labelOfPath = (path: string): string => {
    if (!topology) {
      return path;
    }
    const entity = cadIndex(topology).get(path);
    return entity ? cadLabel(entity, topology) : path;
  };

  const pickLabel = (() => {
    if (cycle && cycle.paths[cycle.index]) {
      return labelOfPath(cycle.paths[cycle.index]);
    }
    if (shown === current && liveEntries.length === 1 && docLatest) {
      return cadSelectable.describe(docLatest, liveEntries[0].ref, 'ids').label;
    }
    return null;
  })();

  const error =
    assetError ||
    frameError ||
    topologyQueryFailure(currentTopoQuery) ||
    topologyQueryFailure(shownTopoQuery) ||
    topologyQueryFailure(viewQuery);
  const loading = !error && (!assets || !viewBytes || !html || !topology);
  const canSelect = shown === current;
  const also = echo && echo.version === shown ? echo.also : undefined;
  const opNotMet = echo && echo.version === shown ? echo.opNotMet : null;

  const edgeSheet =
    sheet?.kind === 'edges' && topology ? faceEdgeGroups(topology, sheet.path) : null;
  const rows = topology ? treeRows(topology) : [];
  const title = (topology?.engine ? `${topology.engine} · ${modelId}` : modelId) + ` · v${shown}`;

  return (
    <div
      ref={wrapRef}
      data-testid="cad-card"
      data-model-id={modelId}
      data-version={shown}
      data-current-version={current}
      data-tier={phone ? 'phone' : desktop ? 'desktop' : 'tablet'}
      role="group"
      aria-label={modelId}
      onKeyDown={(event) => event.stopPropagation()}
      className={cn(
        'border-border-light bg-surface-secondary my-2 flex w-full max-w-3xl min-w-0 flex-col overflow-hidden rounded-lg border text-sm',
        fullscreen && 'fixed inset-0 z-50 my-0 max-w-none rounded-none',
      )}
    >
      <style>{CARD_CSS}</style>
      <VersionStrip
        shown={shown}
        current={current}
        busy={busy}
        onStep={(next) => {
          setViewing(next >= current ? null : Math.max(1, next));
          setCycle(null);
          setSheet(null);
        }}
        onRestore={
          conversationId && conversationId !== 'new' && shown < current
            ? () => void restore(shown)
            : undefined
        }
        also={also}
        onUndo={
          echo && conversationId && conversationId !== 'new'
            ? () => void restore(echo.from)
            : undefined
        }
        onDismiss={echo ? () => setEcho(null) : undefined}
      />
      {opNotMet?.message && (
        <div
          data-testid="cad-op-not-met"
          role="status"
          className="text-text-warning border-border-light border-b px-2 py-1 text-xs"
        >
          {opNotMet.message}
        </div>
      )}
      <div
        data-testid="cad-toolbar"
        className="border-border-light flex flex-wrap items-center gap-1 border-b px-2 py-1"
      >
        <button
          type="button"
          data-testid="cad-select"
          aria-pressed={canSelect && selectMode}
          disabled={!canSelect}
          onClick={toggleSelect}
          className={cn(
            'inline-flex min-h-10 min-w-10 items-center justify-center gap-1 rounded-md px-2 text-xs transition-colors sm:min-h-7 sm:min-w-0',
            canSelect && selectMode
              ? 'bg-surface-tertiary text-text-primary'
              : 'text-text-secondary hover:bg-surface-hover',
          )}
        >
          <Crosshair className="size-3.5" aria-hidden="true" />
          {localize('com_ui_cad_select')}
        </button>
        <span
          data-testid="cad-filter-chips"
          className="cad-filter-row flex flex-wrap items-center gap-1"
          role="group"
          aria-label={localize('com_ui_cad_filter')}
        >
          {FILTERS.map((one) => (
            <button
              key={one}
              type="button"
              data-testid={`cad-filter-${one}`}
              aria-pressed={filter === one}
              onClick={() => chooseFilter(one)}
              className={cn(
                'min-h-10 min-w-10 rounded-full border px-2 text-xs transition-colors sm:min-h-7 sm:min-w-0',
                filter === one
                  ? 'border-link bg-surface-tertiary text-text-primary'
                  : 'border-border-medium text-text-secondary hover:bg-surface-hover',
                one === 'vertex' && 'hidden sm:inline-flex',
              )}
            >
              {localize(FILTER_KEYS[one])}
            </button>
          ))}
        </span>
        <select
          data-testid="cad-view-select"
          aria-label={localize('com_ui_cad_views')}
          value={viewDir}
          onChange={(event) => {
            setViewDir(event.target.value);
            setViewSeq((seq) => seq + 1);
          }}
          className="cad-toolbar-extra border-border-medium bg-surface-primary text-text-primary min-h-10 rounded-md border px-1 text-xs sm:min-h-7"
        >
          {VIEWS.map((view) => (
            <option key={view} value={view}>
              {localize(VIEW_KEYS[view])}
            </option>
          ))}
        </select>
        <button
          type="button"
          data-testid="cad-tree-toggle"
          className="cad-toolbar-extra text-text-secondary hover:bg-surface-hover inline-flex min-h-10 items-center gap-1 rounded-md px-2 text-xs sm:min-h-7"
          aria-expanded={treeSidebar ? treeOpen : sheet?.kind === 'tree'}
          onClick={() => {
            if (treeSidebar) {
              setTreeOpen((open) => !open);
              return;
            }
            setSheet((open) => (open?.kind === 'tree' ? null : { kind: 'tree' }));
          }}
        >
          <Boxes className="size-3.5" aria-hidden="true" />
          {localize('com_ui_cad_tree')}
        </button>
        <details data-testid="cad-toolbar-menu" className="cad-toolbar-menu relative ms-auto">
          <summary className="text-text-secondary hover:bg-surface-hover inline-flex min-h-10 cursor-pointer list-none items-center rounded-md px-2 text-xs">
            ⋯
          </summary>
          <div className="border-border-light bg-surface-primary absolute end-0 z-20 mt-1 flex w-40 flex-col gap-1 rounded-md border p-1 shadow-lg">
            <select
              data-testid="cad-view-select-menu"
              aria-label={localize('com_ui_cad_views')}
              value={viewDir}
              onChange={(event) => {
                setViewDir(event.target.value);
                setViewSeq((seq) => seq + 1);
              }}
              className="border-border-medium bg-surface-primary text-text-primary min-h-10 rounded-md border px-1 text-xs"
            >
              {VIEWS.map((view) => (
                <option key={view} value={view}>
                  {localize(VIEW_KEYS[view])}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="text-text-secondary hover:bg-surface-hover min-h-10 rounded-md px-2 text-start text-xs"
              onClick={() => setSheet((open) => (open?.kind === 'tree' ? null : { kind: 'tree' }))}
            >
              {localize('com_ui_cad_tree')}
            </button>
            {FILTERS.map((one) => (
              <button
                key={one}
                type="button"
                className={cn(
                  'min-h-10 rounded-md px-2 text-start text-xs',
                  filter === one ? 'bg-surface-tertiary text-text-primary' : 'text-text-secondary',
                )}
                onClick={() => {
                  chooseFilter(one);
                }}
              >
                {localize(FILTER_KEYS[one])}
              </button>
            ))}
          </div>
        </details>
        <button
          type="button"
          data-testid="cad-fullscreen"
          aria-label={localize('com_ui_cad_fullscreen')}
          title={localize('com_ui_cad_fullscreen')}
          aria-pressed={fullscreen}
          onClick={() => setFullscreen((open) => !open)}
          className="cad-toolbar-extra text-text-secondary hover:bg-surface-hover inline-flex size-10 items-center justify-center rounded-md sm:size-7"
        >
          {fullscreen ? (
            <Minimize2 className="size-4" aria-hidden="true" />
          ) : (
            <Maximize2 className="size-4" aria-hidden="true" />
          )}
        </button>
        {fullscreen && (
          <button
            type="button"
            data-testid="cad-fullscreen-close"
            aria-label={localize('com_ui_cad_sheet_close')}
            onClick={() => setFullscreen(false)}
            className="text-text-secondary hover:bg-surface-hover ms-auto inline-flex size-10 items-center justify-center rounded-md"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        <div
          className={cn(
            'relative min-w-0 flex-1',
            fullscreen ? 'min-h-0' : 'h-64 max-h-[75vh] sm:h-80 lg:h-96',
          )}
        >
          {active && html && viewBytes && topology ? (
            <CadSurface
              html={html}
              theme={theme}
              modelId={modelId}
              version={shown}
              view={viewBytes}
              filter={canSelect ? filter : 'none'}
              selectMode={canSelect && selectMode}
              selected={highlightSelected}
              changed={changedPaths}
              viewDir={viewDir}
              viewSeq={viewSeq}
              onPick={handlePick}
              onError={setFrameError}
              title={title}
            />
          ) : null}
          {loading && (
            <div
              className="text-text-secondary absolute inset-0 flex items-center justify-center text-xs"
              data-testid="cad-loading"
              role="status"
            >
              {localize('com_ui_cad_loading')}
            </div>
          )}
          {error && (
            <div
              className="text-text-destructive absolute inset-0 flex items-center justify-center p-3 text-center text-xs"
              data-testid="cad-error"
              role="alert"
            >
              {localize('com_ui_cad_unreachable', { 0: error })}
            </div>
          )}
          {!active && (
            <div className="text-text-secondary flex h-full items-center justify-center text-xs">
              {localize('com_ui_cad_loading')}
            </div>
          )}
        </div>
        {treeSidebar && treeOpen && (
          <div
            data-testid="cad-tree"
            className="border-border-light max-h-96 w-52 shrink-0 overflow-auto border-s p-1 text-xs"
          >
            {rows.map((row) => (
              <div key={row.path} className="mb-1">
                <button
                  type="button"
                  data-testid="cad-tree-item"
                  data-sel-path={row.path}
                  title={row.label}
                  onClick={(event) => pickPath(row.path, event.shiftKey)}
                  className="hover:bg-surface-hover min-h-7 w-full truncate rounded px-1 text-start"
                >
                  {row.label}
                </button>
                {row.faces.map((face) => (
                  <button
                    key={face.path}
                    type="button"
                    data-testid="cad-tree-item"
                    data-sel-path={face.path}
                    title={face.label}
                    onClick={(event) => pickPath(face.path, event.shiftKey)}
                    className="hover:bg-surface-hover text-text-secondary ms-2 flex min-h-7 w-[calc(100%-0.5rem)] truncate rounded px-1 text-start"
                  >
                    {face.label}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      {pickLabel && (
        <div
          data-testid="cad-pick-label"
          className="border-border-light text-text-secondary flex items-center gap-1 border-t px-2 py-1 text-xs"
        >
          <span className="min-w-0 flex-1 truncate" title={pickLabel}>
            {pickLabel}
          </span>
          {cycle && (
            <>
              <button
                type="button"
                data-testid="cad-edge-prev"
                aria-label={localize('com_ui_cad_prev_edge')}
                onClick={() => stepCycle(-1)}
                className="hover:bg-surface-hover flex size-10 shrink-0 items-center justify-center rounded-md sm:size-7"
              >
                <ChevronLeft className="size-4" aria-hidden="true" />
              </button>
              <span className="text-text-primary shrink-0 tabular-nums">
                {localize('com_ui_cad_candidates', {
                  0: String(cycle.index + 1),
                  1: String(cycle.paths.length),
                })}
              </span>
              <button
                type="button"
                data-testid="cad-edge-next"
                aria-label={localize('com_ui_cad_next_edge')}
                onClick={() => stepCycle(1)}
                className="hover:bg-surface-hover flex size-10 shrink-0 items-center justify-center rounded-md sm:size-7"
              >
                <ChevronRight className="size-4" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      )}
      {sheet && (
        <div
          data-testid="cad-bottom-sheet"
          role="region"
          aria-label={
            sheet.kind === 'tree' ? localize('com_ui_cad_tree') : localize('com_ui_cad_sheet_edges')
          }
          className="border-border-light max-h-56 overflow-auto border-t p-2 text-xs"
        >
          <div className="mb-1 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-medium">
              {sheet.kind === 'tree'
                ? localize('com_ui_cad_tree')
                : edgeSheet?.face
                  ? cadLabel(edgeSheet.face, topology as CadTopology)
                  : sheet.path}
            </span>
            <button
              type="button"
              data-testid="cad-sheet-close"
              aria-label={localize('com_ui_cad_sheet_close')}
              onClick={() => setSheet(null)}
              className="hover:bg-surface-hover flex size-10 items-center justify-center rounded-md"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
          {sheet.kind === 'tree' &&
            rows.map((row) => (
              <div key={row.path} className="mb-1">
                <button
                  type="button"
                  data-testid="cad-tree-item"
                  data-sel-path={row.path}
                  title={row.label}
                  onClick={() => {
                    pickPath(row.path, false);
                    setSheet(null);
                  }}
                  className="hover:bg-surface-hover min-h-10 w-full truncate rounded px-1 text-start"
                >
                  {row.label}
                </button>
                {row.faces.map((face) => (
                  <button
                    key={face.path}
                    type="button"
                    data-testid="cad-tree-item"
                    data-sel-path={face.path}
                    title={face.label}
                    onClick={() => {
                      pickPath(face.path, false);
                      setSheet(phone ? { kind: 'edges', path: face.path } : null);
                    }}
                    className="hover:bg-surface-hover text-text-secondary ms-2 flex min-h-10 w-[calc(100%-0.5rem)] truncate rounded px-1 text-start"
                  >
                    {face.label}
                  </button>
                ))}
              </div>
            ))}
          {sheet.kind === 'edges' &&
            edgeSheet &&
            (() => {
              const groups: { key: TranslationKeys; paths: string[]; count: number }[] = [];
              if (edgeSheet.outer.length > 0) {
                groups.push({
                  key: 'com_ui_cad_edge_group_outer',
                  paths: edgeSheet.outer.map((edge) => edge.path),
                  count: edgeSheet.outer.length,
                });
              }
              if (edgeSheet.hole.length > 0) {
                groups.push({
                  key: 'com_ui_cad_edge_group_hole',
                  paths: edgeSheet.hole.map((edge) => edge.path),
                  count: edgeSheet.hole.length,
                });
              }
              if (groups.length === 0) {
                return (
                  <p className="text-text-secondary" data-testid="cad-sheet-empty">
                    {localize('com_ui_cad_edge_group_other', { 0: '0' })}
                  </p>
                );
              }
              return groups.map((group) => (
                <button
                  key={group.key}
                  type="button"
                  data-testid="cad-edge-group"
                  data-edge-group={group.key}
                  onClick={() => {
                    selectPaths(group.paths);
                    setSheet(null);
                  }}
                  className="hover:bg-surface-hover border-border-light mb-1 flex min-h-10 w-full items-center rounded-md border px-2 text-start"
                >
                  {localize(group.key, { 0: String(group.count) })}
                </button>
              ));
            })()}
        </div>
      )}
    </div>
  );
}

/** The first top-level failure of a query, for the card's error line. */
function topologyQueryFailure(query: { error?: unknown; data?: unknown }): string | null {
  if (query.error) {
    return String((query.error as Error)?.message || query.error);
  }
  return null;
}
