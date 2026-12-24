/**
 * Selection on one picture in a chat: which version it shows, the regions selected on it, the
 * editor, a kid account's one-tap select, the version strip and Retry for a failed edit. The
 * picture is a Selectable doc (type `image`) registered like any other surface.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, MousePointerClick, PencilRuler, RotateCcw } from 'lucide-react';
import { disabledInkClasses, useToastContext } from '@librechat/client';
import {
  applyImageEdit,
  containerKey,
  contentKey,
  imageContainerId,
  imageVersionsKey,
  IMAGE_SELECTION_TYPE,
  isTapSelectRole,
  parseOutline,
  QueryKeys,
  putImageSelectionBlob,
  regionLabel,
  regionSha,
  saveImageVersion,
} from 'librechat-data-provider';
import type { RegionHow, SelectionEntry, TUser } from 'librechat-data-provider';
import { useMessageContext } from '~/Providers/MessageContext';
import useLocalize from '~/hooks/useLocalize';
import { cn } from '~/utils';
import { imageName, imageSelectable, makeImageDoc } from '../adapters/image';
import { isRouted, useSelection } from '../store';
import useReanchor from '../useReanchor';
import { useImageVersions, usePixels, useStoredImage, useStoreBase } from './data';
import { buildRegion, regionFromEntry } from './region';
import type { Drawn, Region } from './region';
import { circleMask, combine } from './mask';
import type { Mask } from './mask';
import ImageSelectEditor from './ImageSelectEditor';
import ImageEditDialog from './edit/ImageEditDialog';
import { rasterPng } from './edit/encode';
import { summarize } from './edit/ops';
import type { EditOp, Raster } from './edit/ops';

/** The container id of a picture: its file id, else its address (never a page-local blob). */
export function imageKeyOf(src: string, fileId?: string | null): string | null {
  if (fileId) {
    return imageContainerId(fileId.replace(/[^\w.:-]/g, '_').slice(0, 180));
  }
  if (!src || src.startsWith('blob:') || src.startsWith('data:')) {
    return null;
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) {
    hash = Math.imul(hash ^ src.charCodeAt(i), 0x01000193);
  }
  return imageContainerId(`src-${(hash >>> 0).toString(16)}`);
}

/** Same origin only: a picture from elsewhere cannot be read back for the wand or a crop. */
function readable(src: string): boolean {
  if (!src) {
    return false;
  }
  try {
    const url = new URL(src, window.location.href);
    return url.origin === window.location.origin || url.protocol === 'blob:';
  } catch {
    return false;
  }
}

/** A tap's circle: big enough to show what was picked, small enough to be about one thing. */
export const tapRadius = (w: number, h: number) => Math.max(8, Math.round(0.08 * Math.min(w, h)));

const iconButton = cn(
  'inline-flex items-center justify-center rounded-md p-1 text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary disabled:opacity-40 max-md:min-h-10 max-md:min-w-10',
  disabledInkClasses,
);

export interface ImageSelectionView {
  enabled: boolean;
  /** The version the picture shows: the original, or a stored edit. */
  displaySrc: string;
  outlines: React.ReactNode;
  selectButton: React.ReactNode;
  strip: React.ReactNode;
  editor: React.ReactNode;
  /** True when the click selected (a kid's tap) instead of opening the picture. */
  onImageClick: (event: React.MouseEvent<HTMLElement>) => boolean;
  onImageLoad: (event: React.SyntheticEvent<HTMLImageElement>) => void;
  tapSelects: boolean;
}

export function useImageSelection({
  src,
  alt,
  fileId,
}: {
  src: string;
  alt: string;
  fileId?: string | null;
}): ImageSelectionView {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const queryClient = useQueryClient();
  const { conversationId } = useMessageContext();
  /* The signed-in user as the auth query keeps it; the auth context module is not imported here. */
  const { data: user } = useQuery<TUser>([QueryKeys.user], { enabled: false });
  const tapSelects = isTapSelectRole(user?.role);
  const key = useMemo(() => (readable(src) ? imageKeyOf(src, fileId) : null), [src, fileId]);
  const enabled = isRouted(conversationId) && key != null;
  const convo = enabled ? (conversationId as string) : null;
  const selection = useSelection(convo);
  const watching = selection.entries.some(
    (entry) => entry.ref.type === IMAGE_SELECTION_TYPE && !entry.stale,
  );
  const { data: images } = useImageVersions(convo, watching);
  const history = key ? images?.[key] : undefined;
  const versions = history?.versions ?? [];
  const latest = versions[versions.length - 1];
  /* The selection is always on the latest version; the strip may show an older one. */
  const [viewed, setViewed] = useState<number | null>(null);
  const latestStored = useStoredImage(convo, latest && latest.version > 1 ? latest.sha : undefined);
  const currentSrc = latest && latest.version > 1 ? latestStored : src;
  const older = viewed != null ? versions.find((one) => one.version === viewed) : undefined;
  const olderStored = useStoredImage(convo, older && older.version > 1 ? older.sha : undefined);
  const olderSrc = older && older.version > 1 ? olderStored : src;
  const displaySrc = older ? olderSrc : currentSrc;
  const version = latest?.version ?? 1;
  const shownVersion = older?.version ?? version;
  const container = useMemo(() => ({ artifact: key ?? 'image:none' }), [key]);
  const group = containerKey(IMAGE_SELECTION_TYPE, container);
  const mine = useMemo(
    () => selection.entries.filter((entry) => contentKey(entry.ref) === group),
    [selection.entries, group],
  );
  const live = useMemo(() => mine.filter((entry) => !entry.stale), [mine]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  /* The version the open dialog edits: a save lands on top of it or is refused. */
  const [editVersion, setEditVersion] = useState(1);
  const [wantPixels, setWantPixels] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const pixels = usePixels(
    currentSrc,
    enabled && (editorOpen || editOpen || wantPixels || live.length > 0 || tapSelects),
  );
  const storeBase = useStoreBase();
  const name = imageName(alt);

  const w = pixels?.w ?? natural?.w ?? 0;
  const h = pixels?.h ?? natural?.h ?? 0;
  const doc = useMemo(() => {
    if (!enabled || !w || !h || !currentSrc) {
      return null;
    }
    const rgba = pixels?.rgba ?? null;
    const regions = live
      .map((entry) => regionFromEntry(entry, w, h, rgba))
      .filter((region): region is Region => region != null);
    return makeImageDoc({ container, version, name, w, h, src: currentSrc, rgba, regions });
  }, [enabled, w, h, currentSrc, pixels, live, container, version, name]);
  useReanchor(imageSelectable, doc, selection);

  /* A region an edit was made through is marked edited once the selection is on that version. */
  useEffect(() => {
    if (!latest?.mask || latest.version < 2) {
      return;
    }
    const entries = selection.current();
    let changed = false;
    const next = entries.map((entry): SelectionEntry => {
      if (
        contentKey(entry.ref) === group &&
        !entry.edited &&
        !entry.stale &&
        entry.ref.version === latest.version &&
        regionSha(entry.ref.path) === latest.mask
      ) {
        changed = true;
        return { ...entry, edited: true };
      }
      return entry;
    });
    if (changed) {
      selection.write(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latest?.version, latest?.mask, selection.entries, group]);

  /** The union of the selected regions, as the editor starts from it. */
  const initialMask = useMemo<Mask | null>(() => {
    if (!doc || doc.regions.length === 0) {
      return null;
    }
    return doc.regions.reduce<Mask | null>((acc, region) => combine(acc, region.mask, 'add'), null);
  }, [doc]);

  const commit = useCallback(
    async (mask: Mask | null, how: RegionHow, drawn: Drawn, attach = false) => {
      if (!doc || !convo || !key) {
        return;
      }
      if (!mask) {
        selection.clearIn(doc);
        return;
      }
      try {
        const built = await buildRegion(mask, doc.rgba, how, drawn);
        if (!built) {
          selection.clearIn(doc);
          return;
        }
        const { region, png } = built;
        if (pixels && version === 1) {
          await storeBase(convo, key, pixels);
        }
        await putImageSelectionBlob(convo, png, {
          kind: 'mask',
          meta: {
            bbox: region.bbox,
            areaPct: region.areaPct,
            colours: region.colours,
            how: region.how,
          },
        });
        selection.replaceIn(doc, [
          {
            ref: {
              type: IMAGE_SELECTION_TYPE,
              container,
              version,
              path: region.path,
              selector: region.selector,
            },
            kind: 'region',
            label: regionLabel(region.areaPct),
          },
        ]);
        if (attach) {
          selection.setAttached(true);
        }
      } catch {
        showToast({ message: localize('com_ui_image_select_failed'), status: 'error' });
      }
    },
    [doc, convo, key, pixels, version, storeBase, selection, container, showToast, localize],
  );

  /* A kid's account: the tap lands once the pixels are in, then the selection is always sent. */
  const pendingTap = useRef<[number, number] | null>(null);
  const tapAt = useCallback(
    (x: number, y: number) => {
      if (!doc || !doc.rgba) {
        pendingTap.current = [x, y];
        setWantPixels(true);
        return;
      }
      const r = tapRadius(doc.w, doc.h);
      void commit(
        circleMask(doc.w, doc.h, x, y, r),
        'tap',
        { kind: 'circle', cx: x, cy: y, r },
        true,
      );
    },
    [doc, commit],
  );
  useEffect(() => {
    if (pendingTap.current && doc?.rgba) {
      const [x, y] = pendingTap.current;
      pendingTap.current = null;
      tapAt(x, y);
    }
  }, [doc, tapAt]);
  useEffect(() => {
    if (tapSelects && live.length > 0 && !selection.attached) {
      selection.setAttached(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tapSelects, live.length, selection.attached]);

  /** On a kid's account a click on the picture selects where it landed instead of opening it. */
  const onImageClick = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (!enabled || !tapSelects) {
        return false;
      }
      const img = event.currentTarget.querySelector('img');
      const iw = img?.naturalWidth ?? 0;
      const ih = img?.naturalHeight ?? 0;
      if (!img || !iw || !ih) {
        return false;
      }
      const box = img.getBoundingClientRect();
      const scale = Math.min(box.width / iw, box.height / ih);
      const left = box.left + (box.width - iw * scale) / 2;
      const top = box.top + (box.height - ih * scale) / 2;
      const x = (event.clientX - left) / scale;
      const y = (event.clientY - top) / scale;
      if (x < 0 || y < 0 || x >= iw || y >= ih) {
        return true;
      }
      tapAt(x, y);
      return true;
    },
    [enabled, tapSelects, tapAt],
  );

  const onImageLoad = useCallback((event: React.SyntheticEvent<HTMLImageElement>) => {
    const img = event.currentTarget;
    if (img.naturalWidth && img.naturalHeight) {
      setNatural({ w: img.naturalWidth, h: img.naturalHeight });
    }
  }, []);

  /** The toolbar's result as the next version; the first save stores the original as v1. */
  const saveEdit = useCallback(
    async (result: Raster, ops: EditOp[]) => {
      if (!convo || !key) {
        throw new Error('the picture cannot be edited here');
      }
      if (pixels && editVersion === 1) {
        await storeBase(convo, key, pixels);
      }
      await saveImageVersion(convo, await rasterPng(result), {
        key,
        base_version: editVersion,
        edit: summarize(ops),
      });
      await queryClient.invalidateQueries(imageVersionsKey(convo));
      setViewed(null);
      setEditOpen(false);
    },
    [convo, key, pixels, editVersion, storeBase, queryClient],
  );

  const retry = useCallback(async () => {
    const failed = history?.failed;
    if (!convo || !key || !failed) {
      return;
    }
    setRetrying(true);
    try {
      await applyImageEdit(convo, {
        ref: {
          type: IMAGE_SELECTION_TYPE,
          container: { artifact: key },
          version: failed.base_version,
          path: failed.path,
        },
        base_version: failed.base_version,
        op: 'replace',
        args: { instruction: failed.instruction },
      });
      setViewed(null);
    } catch {
      /* The server keeps the failure; the strip shows it again. */
    } finally {
      setRetrying(false);
      await queryClient.invalidateQueries(imageVersionsKey(convo));
    }
  }, [history?.failed, convo, key, queryClient]);

  const outlines = useMemo(() => {
    if (!doc || live.length === 0) {
      return null;
    }
    return (
      <svg
        viewBox={`0 0 ${doc.w} ${doc.h}`}
        preserveAspectRatio="xMidYMid meet"
        className="text-link pointer-events-none absolute inset-0 h-full w-full"
        data-testid="image-selection-outline"
        aria-hidden="true"
      >
        {live.map((entry) => {
          const outline = parseOutline(entry.ref.selector);
          const stroke = {
            fill: 'currentColor',
            fillOpacity: 0.18,
            stroke: 'currentColor',
            strokeWidth: Math.max(2, Math.round(Math.max(doc.w, doc.h) / 250)),
            vectorEffect: 'non-scaling-stroke' as const,
          };
          if (!outline) {
            return null;
          }
          const sx = outline.kind !== 'rect' && outline.w ? doc.w / outline.w : 1;
          const sy = outline.kind !== 'rect' && outline.h ? doc.h / outline.h : 1;
          if (outline.kind === 'rect') {
            const [x, y, bw, bh] = outline.box;
            return (
              <rect
                key={entry.ref.path}
                data-sel-path={entry.ref.path}
                x={x}
                y={y}
                width={bw}
                height={bh}
                {...stroke}
              />
            );
          }
          if (outline.kind === 'circle') {
            return (
              <circle
                key={entry.ref.path}
                data-sel-path={entry.ref.path}
                cx={outline.cx * sx}
                cy={outline.cy * sy}
                r={outline.r * Math.min(sx, sy)}
                {...stroke}
              />
            );
          }
          return (
            <polygon
              key={entry.ref.path}
              data-sel-path={entry.ref.path}
              points={outline.points.map(([x, y]) => `${x * sx},${y * sy}`).join(' ')}
              {...stroke}
            />
          );
        })}
      </svg>
    );
  }, [doc, live]);

  const selectOne = (
    <button
      type="button"
      className={cn(
        'bg-surface-primary/90 text-text-primary border-border-light inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs shadow-sm',
        'opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
        'focus-visible:outline-focus-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 max-md:min-h-10',
        (editorOpen || live.length > 0) && 'opacity-100',
      )}
      aria-label={localize('com_ui_image_select')}
      data-testid="image-select-open"
      onClick={(event) => {
        event.stopPropagation();
        setViewed(null);
        setEditorOpen(true);
      }}
    >
      <MousePointerClick className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{localize('com_ui_selection_mode')}</span>
    </button>
  );
  const editOne = (
    <button
      type="button"
      className={cn(
        'bg-surface-primary/90 text-text-primary border-border-light inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs shadow-sm',
        'opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
        'focus-visible:outline-focus-subtle focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 max-md:min-h-10',
        editOpen && 'opacity-100',
      )}
      aria-label={localize('com_ui_image_edit_open')}
      data-testid="image-edit-open"
      onClick={(event) => {
        event.stopPropagation();
        setViewed(null);
        setEditVersion(version);
        setEditOpen(true);
      }}
    >
      <PencilRuler className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{localize('com_ui_image_edit')}</span>
    </button>
  );
  /* Edit and Select share the corner; the column keeps both clear of a narrow picture's edge. */
  const selectButton = enabled ? (
    <div className="absolute end-2 top-3 z-10 flex flex-col items-end gap-1 sm:flex-row">
      {editOne}
      {selectOne}
    </div>
  ) : null;

  const failed = history?.failed;
  const strip =
    enabled && (versions.length > 1 || failed) ? (
      <div
        className="text-text-secondary mt-1 flex max-w-lg flex-wrap items-center gap-1 text-xs"
        data-testid="image-version-strip"
      >
        {versions.length > 1 && (
          <>
            <button
              type="button"
              className={iconButton}
              aria-label={localize('com_ui_image_version_prev')}
              disabled={shownVersion <= 1}
              data-testid="image-version-prev"
              onClick={() => setViewed(Math.max(1, shownVersion - 1))}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <span data-testid="image-version-label" aria-live="polite">
              {localize('com_ui_image_version', { 0: shownVersion, 1: versions.length })}
            </span>
            <button
              type="button"
              className={iconButton}
              aria-label={localize('com_ui_image_version_next')}
              disabled={shownVersion >= versions.length}
              data-testid="image-version-next"
              onClick={() =>
                setViewed(shownVersion + 1 >= versions.length ? null : shownVersion + 1)
              }
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </>
        )}
        {failed && (
          <span
            className="text-text-warning flex min-w-0 items-center gap-1"
            data-testid="image-edit-failed"
          >
            <span className="min-w-0 truncate">{failed.error}</span>
            <button
              type="button"
              className={cn(iconButton, 'text-text-primary gap-1 px-2')}
              disabled={retrying}
              data-testid="image-edit-retry"
              onClick={retry}
            >
              <RotateCcw
                className={cn('h-3.5 w-3.5', retrying && 'animate-spin')}
                aria-hidden="true"
              />
              {localize('com_ui_retry')}
            </button>
          </span>
        )}
      </div>
    ) : null;

  const selector =
    editorOpen && currentSrc ? (
      <ImageSelectEditor
        name={name}
        src={currentSrc}
        pixels={pixels}
        initial={initialMask}
        label={live[0]?.label ?? ''}
        onCommit={(mask, how, drawn) => void commit(mask, how, drawn)}
        onAttach={() => {
          selection.setAttached(true);
          setEditorOpen(false);
          document.querySelector<HTMLTextAreaElement>('[data-testid="text-input"]')?.focus();
        }}
        onClose={() => setEditorOpen(false)}
      />
    ) : null;
  const editor =
    selector || editOpen ? (
      <>
        {selector}
        {editOpen && (
          <ImageEditDialog
            name={name}
            pixels={pixels}
            version={editVersion}
            selection={initialMask}
            onSave={saveEdit}
            onClose={() => setEditOpen(false)}
          />
        )}
      </>
    ) : null;

  return {
    enabled,
    displaySrc: displaySrc ?? src,
    outlines,
    selectButton,
    strip,
    editor,
    onImageClick,
    onImageLoad,
    tapSelects,
  };
}
