import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { PanelLeftOpen, PanelLeftClose } from 'lucide';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X, ChevronLeft, ChevronRight, ArrowDownToLine, RotateCcw, ImageOff } from 'lucide-react';
import {
  cn,
  Button,
  Dialog,
  DIALOG_OVERLAY_CLASSES,
  DIALOG_FRAME_CLASSES,
  MorphIcon,
  TooltipAnchor,
  useLocalize,
  useMediaQuery,
  useRemScale,
  useDialogEscape,
  usePortalContainer,
} from '@librechat/client';

/** The lightbox is z-250 and not an OGDialogContent, so its tooltips would keep the default 150 and sit behind it. */
const TOOLTIP_Z_INDEX = 300;
const MIN_ZOOM = 1;
const MAX_ZOOM = 5;
const DOUBLE_CLICK_ZOOM = 2;
const KEYBOARD_ZOOM_STEP = 1.25;
const KEYBOARD_PAN_STEP = 60;
const DETAILS_PANEL_PX = 320;
const DRAG_THRESHOLD_PX = 4;

const imageSizeCache = new Map<string, string>();

const formatFileSize = (bytes: number): string => {
  if (bytes === 0) return '0 Bytes';

  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

const getQualityStyles = (quality: string): string => {
  if (quality === 'high') {
    return 'bg-status-success-subtle text-status-success';
  }
  if (quality === 'low') {
    return 'bg-status-warning-subtle text-status-warning';
  }
  return 'bg-status-neutral-subtle text-status-neutral';
};

const formatTransform = (x: number, y: number, scale: number): string =>
  `translate3d(${Math.round(x * 100) / 100}px, ${Math.round(y * 100) / 100}px, 0) scale(${Math.round(scale * 1000) / 1000})`;

interface DragOrigin {
  pointerId: number;
  clientX: number;
  clientY: number;
  startPanX: number;
  startPanY: number;
}

interface PinchState {
  startDistance: number;
  startZoom: number;
  startPanX: number;
  startPanY: number;
  startMidX: number;
  startMidY: number;
}

/** One image in the lightbox. Without `items` the dialog opens the single `src`. */
export type DialogImageEntry = {
  src: string;
  /** Names the image for assistive tech, e.g. the file name. */
  alt?: string;
  /** Downloads this entry; falls back to the dialog's `downloadImage`. `null` hides the button,
   *  for a slide whose own action opens a viewer that carries its download. */
  download?: (() => void) | null;
  /** A labelled action for this slide, e.g. opening a 3D model in its own viewer. */
  action?: { label: string; onClick: () => void };
  args?: {
    prompt?: string;
    quality?: string;
    size?: string;
    [key: string]: unknown;
  };
};

/** Horizontal travel on touch that turns a swipe into a page move. */
const SWIPE_THRESHOLD_PX = 40;
/** How far a drag at either end of the gallery is allowed to stretch the track. */
const END_RESISTANCE = 0.35;
/** One of the three slides of the track, as a share of the track's own width. */
const SLIDE_SHARE_PCT = 100 / 3;
/** The stage's height; a slide is the stage's width. */
const STAGE_HEIGHT = '85vh';

/**
 * The width that fits an image of this aspect into the stage, scaling a small image up the
 * way the chat's thumbnail does, so the lightbox never shows it smaller than the message.
 */
export const fitWidth = (naturalWidth: number, naturalHeight: number): string | undefined =>
  naturalWidth > 0 && naturalHeight > 0
    ? `min(100%, calc(${STAGE_HEIGHT} * ${naturalWidth / naturalHeight}))`
    : undefined;

type SlideProps = {
  entry: DialogImageEntry;
  current: boolean;
  onReady: (src: string) => void;
  onError: (src: string) => void;
  alt: string;
  zoomed: boolean;
  /** One of the gallery's three slides, a third of the track; otherwise the whole stage. */
  inTrack: boolean;
  /** The current slide is the pan layer: zoom and pan are written to it and its image directly. */
  panLayerRef?: React.Ref<HTMLDivElement>;
  imageRef?: React.Ref<HTMLImageElement>;
  panLayerClassName?: string;
  panLayerTransform?: string;
};

/** One slide: its own <img>, mounted ahead of time and decoded before it is shown. */
function GallerySlide({
  entry,
  current,
  onReady,
  onError,
  alt,
  zoomed,
  inTrack,
  panLayerRef,
  imageRef,
  panLayerClassName,
  panLayerTransform,
}: SlideProps) {
  const ownRef = useRef<HTMLImageElement | null>(null);
  const [width, setWidth] = useState<string | undefined>(undefined);
  const setImage = useCallback(
    (node: HTMLImageElement | null) => {
      ownRef.current = node;
      if (typeof imageRef === 'function') {
        imageRef(node);
      } else if (imageRef != null) {
        (imageRef as React.MutableRefObject<HTMLImageElement | null>).current = node;
      }
    },
    [imageRef],
  );

  useEffect(() => {
    const img = ownRef.current;
    if (!img || typeof img.decode !== 'function') {
      onReady(entry.src);
      return;
    }
    let cancelled = false;
    const done = () => {
      if (!cancelled) {
        onReady(entry.src);
      }
    };
    try {
      // A decode that rejects still leaves a drawable image, so it counts as ready.
      img.decode().then(done, done);
    } catch {
      done();
    }
    return () => {
      cancelled = true;
    };
  }, [entry.src, onReady]);

  return (
    <div
      ref={current ? panLayerRef : undefined}
      data-testid="dialog-image-slide"
      data-current={current ? 'true' : 'false'}
      data-src={entry.src}
      aria-hidden={!current}
      className={cn(
        'flex h-full items-center justify-center',
        inTrack ? 'w-1/3 shrink-0' : 'w-full',
        !current && zoomed && 'invisible',
        current && panLayerClassName,
      )}
      style={
        current ? { transform: panLayerTransform, transformOrigin: 'center center' } : undefined
      }
    >
      <img
          ref={setImage}
          src={entry.src}
          alt={current ? alt : ''}
          decoding="async"
          onError={() => onError(entry.src)}
          className="block max-h-full max-w-full object-contain"
          style={width ? { width, height: 'auto', maxHeight: 'none' } : undefined}
          onLoad={(event) =>
            setWidth(fitWidth(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight))
          }
        draggable={false}
      />
    </div>
  );
}

export default function DialogImage({
  isOpen,
  onOpenChange,
  src = '',
  downloadImage,
  args,
  triggerRef,
  showDetails = true,
  title,
  items,
  index = 0,
  onIndexChange,
  surface = 'frame',
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  src?: string;
  downloadImage: () => void;
  args?: {
    prompt?: string;
    quality?: string;
    size?: string;
    [key: string]: unknown;
  };
  triggerRef?: React.RefObject<HTMLButtonElement>;
  /** Off for an uploaded file, which has no generation details to show. */
  showDetails?: boolean;
  /** Names the dialog and the image for assistive tech, e.g. the file name. */
  title?: string;
  /** The gallery shown in the dialog, in conversation order. */
  items?: DialogImageEntry[];
  /** Which entry the dialog opens on. */
  index?: number;
  /** Called after the gallery moves. */
  onIndexChange?: (index: number) => void;
  /** `media` draws the dark see-through scrim with bare controls instead of the dialog frame. */
  surface?: 'frame' | 'media';
}): React.ReactElement | null {
  const localize = useLocalize();
  const portals = usePortalContainer();
  const media = surface === 'media';
  const controlVariant = media ? 'media' : 'floating';
  const [isPromptOpen, setIsPromptOpen] = useState(false);
  const [imageSize, setImageSize] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  // Authoritative zoom/pan refs drive imperative rAF updates without per-move React re-renders.
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [isDragging, setIsDragging] = useState(false);

  const zoomRef = useRef(MIN_ZOOM);
  const panRef = useRef({ x: 0, y: 0 });
  const pendingTransformRef = useRef<{ x: number; y: number; scale: number } | null>(null);
  const rafRef = useRef<number | null>(null);
  const dragRef = useRef<DragOrigin | null>(null);
  const pinchRef = useRef<PinchState | null>(null);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const didDragRef = useRef(false);

  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panLayerRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const setContainerNode = useCallback((node: HTMLDivElement | null) => {
    containerRef.current = node;
    setContainerEl(node);
  }, []);

  /* The details panel is 20rem wide, so the viewport it has to fit beside has to be
     measured in the same units: a fixed 640px breakpoint puts the panel beside the
     image at scales where 20rem leaves almost nothing for the image and pushes the
     action controls offscreen. Below it the panel overlays instead, as on mobile. */
  const remScale = useRemScale();
  const detailsFitBesideImage = useMediaQuery(`(min-width: ${640 * remScale}px)`);
  const detailsBeside = isPromptOpen && detailsFitBesideImage;
  const detailsBesideRef = useRef(detailsBeside);
  const remScaleRef = useRef(remScale);
  detailsBesideRef.current = detailsBeside;
  remScaleRef.current = remScale;

  const entries = useMemo<DialogImageEntry[]>(() => {
    if (items != null && items.length > 0) {
      return items;
    }
    return src ? [{ src, alt: title, download: downloadImage, args }] : [];
  }, [items, src, title, downloadImage, args]);
  const [currentIndex, setCurrentIndex] = useState(index);
  const activeIndex =
    entries.length === 0 ? 0 : Math.min(Math.max(currentIndex, 0), entries.length - 1);
  const active = entries[activeIndex];
  const activeSrc = active?.src ?? src;
  const activeArgs = active?.args ?? args;
  const activeDownload = active?.download ?? downloadImage;
  const showDownload = active?.download !== null;
  const activeAction = active?.action;
  const isGallery = entries.length > 1;
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const swipeRef = useRef<number | null>(null);
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  /** Which sources have finished decoding, so a move onto them cannot show a blank frame. */
  const readyRef = useRef<Set<string>>(new Set());
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const pendingMoveRef = useRef<{ index: number; dragPx: number } | null>(null);

  // Track position: 0 is centred on the current slide, px is the swipe or the move in flight.
  const [shiftPx, setShiftPx] = useState(0);
  const [sliding, setSliding] = useState(false);
  const slideFrameRef = useRef<number | null>(null);

  const hasError = Boolean(activeSrc && failedSrc === activeSrc);
  const hasErrorRef = useRef(hasError);
  hasErrorRef.current = hasError;

  const clampPan = useCallback((x: number, y: number, scale: number) => {
    if (scale <= MIN_ZOOM) {
      return { x: 0, y: 0 };
    }
    const img = imageRef.current;
    const container = containerRef.current;
    const baseW = img?.offsetWidth || container?.clientWidth || 0;
    const baseH = img?.offsetHeight || container?.clientHeight || 0;
    if (baseW <= 0 || baseH <= 0) {
      return { x: 0, y: 0 };
    }
    const panelOffset = detailsBesideRef.current ? DETAILS_PANEL_PX * remScaleRef.current : 0;
    const viewW = Math.max(1, window.innerWidth - panelOffset);
    const viewH = Math.max(1, window.innerHeight);
    const maxX = Math.max(0, (baseW * scale - Math.min(baseW, viewW)) / 2);
    const maxY = Math.max(0, (baseH * scale - Math.min(baseH, viewH)) / 2);
    return {
      x: Math.min(Math.max(x, -maxX), maxX),
      y: Math.min(Math.max(y, -maxY), maxY),
    };
  }, []);

  const applyTransformNow = useCallback((x: number, y: number, scale: number) => {
    panRef.current = { x, y };
    zoomRef.current = scale;
    const layer = panLayerRef.current;
    if (layer) {
      layer.style.transform = formatTransform(x, y, scale);
    }
  }, []);

  const cancelPendingFrame = useCallback(() => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const flushPendingTransform = useCallback(() => {
    cancelPendingFrame();
    const pending = pendingTransformRef.current;
    if (pending) {
      pendingTransformRef.current = null;
      applyTransformNow(pending.x, pending.y, pending.scale);
    }
  }, [applyTransformNow, cancelPendingFrame]);

  const scheduleTransform = useCallback(
    (x: number, y: number, scale: number) => {
      pendingTransformRef.current = { x, y, scale };
      if (rafRef.current != null) {
        return;
      }
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const pending = pendingTransformRef.current;
        if (!pending) {
          return;
        }
        pendingTransformRef.current = null;
        applyTransformNow(pending.x, pending.y, pending.scale);
      });
    },
    [applyTransformNow],
  );

  const commitZoomAndPan = useCallback(
    (nextZoom: number, nextX: number, nextY: number) => {
      cancelPendingFrame();
      pendingTransformRef.current = null;
      const clampedZoom = Math.min(Math.max(nextZoom, MIN_ZOOM), MAX_ZOOM);
      const clamped = clampPan(nextX, nextY, clampedZoom);
      applyTransformNow(clamped.x, clamped.y, clampedZoom);
      setZoom(clampedZoom);
    },
    [applyTransformNow, cancelPendingFrame, clampPan],
  );

  const getImageSize = useCallback(async (url: string) => {
    const cached = imageSizeCache.get(url);
    if (cached) {
      return cached;
    }
    try {
      /* A data: or blob: URL refuses HEAD; it is already in memory, so GET costs nothing. */
      if (!/^(data|blob):/.test(url)) {
        const response = await fetch(url, { method: 'HEAD' }).catch(() => null);
        const contentLength = response?.ok ? response.headers.get('Content-Length') : null;
        if (contentLength) {
          const result = formatFileSize(parseInt(contentLength, 10));
          imageSizeCache.set(url, result);
          return result;
        }
      }

      const fullResponse = await fetch(url);
      const blob = await fullResponse.blob();
      const result = formatFileSize(blob.size);
      imageSizeCache.set(url, result);
      return result;
    } catch {
      /* The size is an optional detail; the panel shows the rest without it. */
      return null;
    }
  }, []);

  const resetZoom = useCallback(() => {
    dragRef.current = null;
    pinchRef.current = null;
    activePointersRef.current.clear();
    if (panLayerRef.current) {
      panLayerRef.current.style.transition = '';
    }
    setIsDragging(false);
    commitZoomAndPan(MIN_ZOOM, 0, 0);
  }, [commitZoomAndPan]);

  const stopSlide = useCallback(() => {
    if (slideFrameRef.current != null) {
      cancelAnimationFrame(slideFrameRef.current);
      slideFrameRef.current = null;
    }
  }, []);

  const isReady = useCallback((source: string): boolean => {
    if (typeof HTMLImageElement === 'undefined') {
      return true;
    }
    if (typeof HTMLImageElement.prototype.decode !== 'function') {
      return true;
    }
    return readyRef.current.has(source);
  }, []);

  /** Moves the window of three onto `next` and slides the track into place. */
  const slideTo = useCallback(
    (next: number, dragPx: number) => {
      if (next < 0 || next >= entries.length) {
        return;
      }
      const dir = next > activeIndex ? 1 : -1;
      const stage = containerRef.current?.clientWidth ?? 0;
      stopSlide();
      setCurrentIndex(next);
      onIndexChange?.(next);
      setIsPromptOpen(false);
      resetZoom();
      if (reducedMotion || stage <= 0 || typeof requestAnimationFrame !== 'function') {
        setSliding(false);
        setShiftPx(0);
        return;
      }
      /* The window has already shifted, so the track starts one stage off its new centre and
         eases back: the frame before the move stays on screen, the neighbour arrives decoded. */
      setSliding(false);
      setShiftPx(dragPx + dir * stage);
      slideFrameRef.current = requestAnimationFrame(() => {
        slideFrameRef.current = requestAnimationFrame(() => {
          slideFrameRef.current = null;
          setSliding(true);
          setShiftPx(0);
        });
      });
    },
    [activeIndex, entries.length, onIndexChange, reducedMotion, resetZoom, stopSlide],
  );
  const slideToRef = useRef(slideTo);
  slideToRef.current = slideTo;

  /** A move waits for its image to decode rather than swapping in a blank frame. */
  const requestMove = useCallback(
    (next: number, dragPx = 0) => {
      if (next < 0 || next >= entriesRef.current.length) {
        return;
      }
      /* An image that failed draws no slides, so nothing would report the next one decoded. */
      if (hasErrorRef.current || isReady(entriesRef.current[next].src)) {
        pendingMoveRef.current = null;
        slideTo(next, dragPx);
        return;
      }
      pendingMoveRef.current = { index: next, dragPx };
      setSliding(false);
      setShiftPx(0);
    },
    [isReady, slideTo],
  );

  const handleReady = useCallback((source: string) => {
    if (readyRef.current.has(source)) {
      return;
    }
    readyRef.current.add(source);
    const pending = pendingMoveRef.current;
    if (pending && entriesRef.current[pending.index]?.src === source) {
      pendingMoveRef.current = null;
      slideToRef.current(pending.index, pending.dragPx);
    }
  }, []);

  /** A slide that cannot load counts as ready, so a move onto it shows its error at once. */
  const handleSlideError = useCallback(
    (source: string) => {
      setFailedSrc((prev) => (source === activeSrc ? source : prev));
      handleReady(source);
    },
    [activeSrc, handleReady],
  );

  const goTo = useCallback(
    (next: number) => {
      if (next < 0 || next >= entries.length) {
        return;
      }
      requestMove(next);
    },
    [entries.length, requestMove],
  );
  const goPrev = useCallback(() => goTo(activeIndex - 1), [goTo, activeIndex]);
  const goNext = useCallback(() => goTo(activeIndex + 1), [goTo, activeIndex]);

  /* A one-finger swipe pages the gallery; two fingers pinch (pointer handlers below). */
  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (zoomRef.current > MIN_ZOOM || e.touches.length !== 1) {
        touchStart.current = null;
        return;
      }
      stopSlide();
      swipeRef.current = null;
      setSliding(false);
      setShiftPx(0);
      touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    },
    [stopSlide],
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const start = touchStart.current;
      if (!start || zoomRef.current > MIN_ZOOM || !isGallery || e.touches.length !== 1) {
        return;
      }
      const deltaX = e.touches[0].clientX - start.x;
      const deltaY = e.touches[0].clientY - start.y;
      if (Math.abs(deltaY) > Math.abs(deltaX)) {
        return;
      }
      const pastStart = deltaX > 0 && activeIndex === 0;
      const pastEnd = deltaX < 0 && activeIndex === entries.length - 1;
      swipeRef.current = deltaX;
      setSliding(false);
      setShiftPx(pastStart || pastEnd ? deltaX * END_RESISTANCE : deltaX);
    },
    [isGallery, activeIndex, entries.length],
  );

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const start = touchStart.current;
      const dragged = swipeRef.current;
      touchStart.current = null;
      swipeRef.current = null;
      const touch = e.changedTouches[0];
      if (!start || !touch || zoomRef.current > MIN_ZOOM || !isGallery) {
        setShiftPx(0);
        return;
      }
      const deltaX = dragged ?? touch.clientX - start.x;
      const deltaY = touch.clientY - start.y;
      if (Math.abs(deltaX) < SWIPE_THRESHOLD_PX || Math.abs(deltaX) <= Math.abs(deltaY)) {
        setShiftPx(0);
        return;
      }
      didDragRef.current = true;
      if (deltaX < 0) {
        requestMove(activeIndex + 1, deltaX);
      } else {
        requestMove(activeIndex - 1, deltaX);
      }
    },
    [isGallery, activeIndex, requestMove],
  );

  const getCursorClass = (): string => {
    if (hasError || zoom <= MIN_ZOOM) return 'cursor-default';
    return isDragging ? 'cursor-grabbing' : 'cursor-grab';
  };

  const zoomAroundPoint = useCallback(
    (nextZoom: number, clientX: number, clientY: number) => {
      const container = containerRef.current;
      if (!container) {
        commitZoomAndPan(nextZoom, 0, 0);
        return;
      }
      const curZoom = zoomRef.current;
      const clampedZoom = Math.min(Math.max(nextZoom, MIN_ZOOM), MAX_ZOOM);
      if (clampedZoom === curZoom) {
        return;
      }
      if (clampedZoom <= MIN_ZOOM) {
        commitZoomAndPan(MIN_ZOOM, 0, 0);
        return;
      }
      const rect = container.getBoundingClientRect();
      const offsetX = clientX - (rect.left + rect.width / 2);
      const offsetY = clientY - (rect.top + rect.height / 2);
      const ratio = clampedZoom / curZoom;
      const nextX = panRef.current.x - (offsetX - panRef.current.x) * (ratio - 1);
      const nextY = panRef.current.y - (offsetY - panRef.current.y) * (ratio - 1);
      commitZoomAndPan(clampedZoom, nextX, nextY);
    },
    [commitZoomAndPan],
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (hasError) return;
      if (zoomRef.current > MIN_ZOOM) {
        resetZoom();
      } else {
        zoomAroundPoint(DOUBLE_CLICK_ZOOM, e.clientX, e.clientY);
      }
    },
    [hasError, resetZoom, zoomAroundPoint],
  );

  useEffect(() => {
    if (!isOpen || !containerEl || hasError) {
      return;
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const zoomFactor = e.deltaY > 0 ? 0.9 : 1.1;
      zoomAroundPoint(zoomRef.current * zoomFactor, e.clientX, e.clientY);
    };
    containerEl.addEventListener('wheel', onWheel, { passive: false });
    return () => containerEl.removeEventListener('wheel', onWheel);
  }, [isOpen, containerEl, hasError, zoomAroundPoint]);

  const finishInteraction = useCallback(
    (target: HTMLDivElement | null, pointerId?: number) => {
      if (pointerId != null) {
        activePointersRef.current.delete(pointerId);
        try {
          if (target?.hasPointerCapture?.(pointerId)) {
            target.releasePointerCapture(pointerId);
          }
        } catch {
          // Synthetic or detached pointer events may not support capture release.
        }
      } else {
        activePointersRef.current.clear();
      }

      if (pinchRef.current && activePointersRef.current.size < 2) {
        flushPendingTransform();
        pinchRef.current = null;
        setZoom(zoomRef.current);
        if (activePointersRef.current.size === 1 && zoomRef.current > MIN_ZOOM) {
          const remaining = activePointersRef.current.entries().next().value;
          if (remaining) {
            const [remainingId, pos] = remaining;
            dragRef.current = {
              pointerId: remainingId,
              clientX: pos.x,
              clientY: pos.y,
              startPanX: panRef.current.x,
              startPanY: panRef.current.y,
            };
          }
        }
      }

      if (dragRef.current && (pointerId == null || dragRef.current.pointerId === pointerId)) {
        flushPendingTransform();
        dragRef.current = null;
      }

      if (dragRef.current == null && pinchRef.current == null) {
        if (panLayerRef.current) {
          panLayerRef.current.style.transition = '';
        }
        setIsDragging(false);
      }
    },
    [flushPendingTransform],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (hasError) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      if (e.pointerType !== 'mouse') {
        activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore synthetic events where pointer capture is unavailable.
        }
      }

      if (activePointersRef.current.size === 2) {
        const points = Array.from(activePointersRef.current.values());
        const dx = points[1].x - points[0].x;
        const dy = points[1].y - points[0].y;
        const distance = Math.hypot(dx, dy);
        if (distance > 0) {
          flushPendingTransform();
          dragRef.current = null;
          pinchRef.current = {
            startDistance: distance,
            startZoom: zoomRef.current,
            startPanX: panRef.current.x,
            startPanY: panRef.current.y,
            startMidX: (points[0].x + points[1].x) / 2,
            startMidY: (points[0].y + points[1].y) / 2,
          };
          didDragRef.current = true;
          if (panLayerRef.current) {
            panLayerRef.current.style.transition = 'none';
          }
          setIsDragging(true);
        }
        return;
      }

      if (zoomRef.current <= MIN_ZOOM) {
        return;
      }

      e.preventDefault();
      if (e.pointerType === 'mouse') {
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore synthetic events where pointer capture is unavailable.
        }
      }
      didDragRef.current = false;
      dragRef.current = {
        pointerId: e.pointerId,
        clientX: e.clientX,
        clientY: e.clientY,
        startPanX: panRef.current.x,
        startPanY: panRef.current.y,
      };
      if (panLayerRef.current) {
        panLayerRef.current.style.transition = 'none';
      }
      setIsDragging(true);
    },
    [flushPendingTransform, hasError],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (activePointersRef.current.has(e.pointerId)) {
        activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (pinchRef.current && activePointersRef.current.size >= 2) {
        const points = Array.from(activePointersRef.current.values());
        const dx = points[1].x - points[0].x;
        const dy = points[1].y - points[0].y;
        const distance = Math.hypot(dx, dy);
        const pinch = pinchRef.current;
        if (distance > 0 && pinch.startDistance > 0) {
          const nextZoom = Math.min(
            Math.max(pinch.startZoom * (distance / pinch.startDistance), MIN_ZOOM),
            MAX_ZOOM,
          );
          const midX = (points[0].x + points[1].x) / 2;
          const midY = (points[0].y + points[1].y) / 2;
          const ratio = nextZoom / pinch.startZoom;
          let nextX = pinch.startPanX + (midX - pinch.startMidX);
          let nextY = pinch.startPanY + (midY - pinch.startMidY);
          const container = containerRef.current;
          if (container) {
            const rect = container.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
              const offsetX = pinch.startMidX - (rect.left + rect.width / 2);
              const offsetY = pinch.startMidY - (rect.top + rect.height / 2);
              nextX =
                pinch.startPanX -
                (offsetX - pinch.startPanX) * (ratio - 1) +
                (midX - pinch.startMidX);
              nextY =
                pinch.startPanY -
                (offsetY - pinch.startPanY) * (ratio - 1) +
                (midY - pinch.startMidY);
            }
          }
          const clamped = clampPan(nextX, nextY, nextZoom);
          scheduleTransform(clamped.x, clamped.y, nextZoom);
        }
        return;
      }

      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId || zoomRef.current <= MIN_ZOOM) {
        return;
      }

      const deltaX = e.clientX - drag.clientX;
      const deltaY = e.clientY - drag.clientY;
      if (Math.hypot(deltaX, deltaY) > DRAG_THRESHOLD_PX) {
        didDragRef.current = true;
      }
      const clamped = clampPan(drag.startPanX + deltaX, drag.startPanY + deltaY, zoomRef.current);
      scheduleTransform(clamped.x, clamped.y, zoomRef.current);
    },
    [clampPan, scheduleTransform],
  );

  const handlePointerEnd = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      finishInteraction(e.currentTarget, e.pointerId);
    },
    [finishInteraction],
  );

  // Handle click on empty areas to close (only if clicking overlay/content directly, not children)
  const handleBackgroundClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget) {
        return;
      }
      if (didDragRef.current) {
        didDragRef.current = false;
        return;
      }
      if (zoomRef.current > MIN_ZOOM) {
        return;
      }
      onOpenChange(false);
    },
    [onOpenChange],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (hasError || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        const nextZoom = Math.min(zoomRef.current * KEYBOARD_ZOOM_STEP, MAX_ZOOM);
        commitZoomAndPan(nextZoom, panRef.current.x, panRef.current.y);
        return;
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        const nextZoom = Math.max(zoomRef.current / KEYBOARD_ZOOM_STEP, MIN_ZOOM);
        commitZoomAndPan(nextZoom, panRef.current.x, panRef.current.y);
        return;
      }
      if (e.key === '0' && zoomRef.current > MIN_ZOOM) {
        e.preventDefault();
        resetZoom();
        return;
      }
      if (zoomRef.current > MIN_ZOOM) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          commitZoomAndPan(zoomRef.current, panRef.current.x + KEYBOARD_PAN_STEP, panRef.current.y);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          commitZoomAndPan(zoomRef.current, panRef.current.x - KEYBOARD_PAN_STEP, panRef.current.y);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          commitZoomAndPan(zoomRef.current, panRef.current.x, panRef.current.y + KEYBOARD_PAN_STEP);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          commitZoomAndPan(zoomRef.current, panRef.current.x, panRef.current.y - KEYBOARD_PAN_STEP);
        }
      }
    },
    [commitZoomAndPan, hasError, resetZoom],
  );

  /** Every open starts on the entry that was clicked, even after a previous visit paged away. */
  useEffect(() => {
    setCurrentIndex(index);
    setShiftPx(0);
    setSliding(false);
    pendingMoveRef.current = null;
    stopSlide();
  }, [index, isOpen, stopSlide]);

  useEffect(() => stopSlide, [stopSlide]);

  /* Arrow keys page the gallery while nothing is zoomed; zoomed, they pan (`handleKeyDown`). */
  useEffect(() => {
    if (!isOpen || !isGallery) return;
    const onKey = (e: KeyboardEvent) => {
      if (zoomRef.current > MIN_ZOOM || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      if (e.key === 'ArrowRight') {
        goNext();
      } else if (e.key === 'ArrowLeft') {
        goPrev();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, isGallery, goNext, goPrev]);

  useEffect(() => {
    if (isOpen && activeSrc) {
      let cancelled = false;
      setFailedSrc(null);
      setImageSize(null);
      getImageSize(activeSrc).then((size) => {
        if (!cancelled) {
          setImageSize(size);
        }
      });
      resetZoom();
      return () => {
        cancelled = true;
      };
    }
    if (!isOpen) {
      finishInteraction(null);
    }
    return undefined;
  }, [isOpen, activeSrc, getImageSize, resetZoom, finishInteraction]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const reclamp = () => {
      if (zoomRef.current <= MIN_ZOOM) {
        applyTransformNow(0, 0, MIN_ZOOM);
        return;
      }
      const clamped = clampPan(panRef.current.x, panRef.current.y, zoomRef.current);
      applyTransformNow(clamped.x, clamped.y, zoomRef.current);
    };
    reclamp();
    window.addEventListener('resize', reclamp);
    return () => window.removeEventListener('resize', reclamp);
  }, [isOpen, detailsBeside, applyTransformNow, clampPan]);

  useEffect(() => cancelPendingFrame, [cancelPendingFrame]);

  const closeModal = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  const handleDialogEscape = useCallback(
    (e: KeyboardEvent) => {
      if (zoomRef.current > MIN_ZOOM) {
        e.preventDefault();
        resetZoom();
      }
    },
    [resetZoom],
  );

  const { composedRef: dialogContentRef, handleEscapeKeyDown } = useDialogEscape({
    onEscapeKeyDown: handleDialogEscape,
    onClose: closeModal,
  });

  const imageDetailsLabel = isPromptOpen
    ? localize('com_ui_hide_image_details')
    : localize('com_ui_show_image_details');
  const accessibleTitle = active?.alt || title || localize('com_ui_preview');
  const unavailableText = localize('com_ui_image_unavailable');

  // Reserve the side panel's width (w-80 = 20rem) only when it sits beside the image
  const getImageMaxWidth = () => (detailsBeside ? 'calc(90vw - 20rem)' : '90vw');

  /** The three slides of the track: the previous, the current and the next image. */
  const slides = useMemo(() => {
    const visible: DialogImageEntry[] = [];
    for (let i = activeIndex - 1; i <= activeIndex + 1; i++) {
      if (i >= 0 && i < entries.length) {
        visible.push(entries[i]);
      }
    }
    return visible;
  }, [entries, activeIndex]);
  const currentSlot = Math.max(
    slides.findIndex((entry) => entry.src === activeSrc),
    0,
  );
  const trackTransform = `translateX(calc(${(-currentSlot * SLIDE_SHARE_PCT).toFixed(4)}% + ${shiftPx}px))`;
  const trackTransition = sliding
    ? 'transition-transform duration-200 ease-out motion-reduce:transition-none'
    : 'transition-none';

  const renderSlide = (entry: DialogImageEntry, inTrack: boolean) => (
    <GallerySlide
      key={entry.src}
      entry={entry}
      current={entry.src === activeSrc}
      onReady={handleReady}
      onError={handleSlideError}
      alt={accessibleTitle}
      zoomed={zoom > MIN_ZOOM}
      inTrack={inTrack}
      panLayerRef={panLayerRef}
      imageRef={entry.src === activeSrc ? imageRef : undefined}
      panLayerClassName={cn(
        !isDragging && 'transition-transform duration-100 ease-out motion-reduce:transition-none',
      )}
      panLayerTransform={formatTransform(panRef.current.x, panRef.current.y, zoom)}
    />
  );

  /** A tap on the stage around the image still closes, as it did when the image sized its own box. */
  const handleSurfaceClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (didDragRef.current) {
        didDragRef.current = false;
        return;
      }
      if (zoomRef.current > MIN_ZOOM || (e.target as HTMLElement).closest('img')) {
        return;
      }
      onOpenChange(false);
    },
    [onOpenChange],
  );

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal container={portals}>
        <DialogPrimitive.Overlay
          className={cn(
            DIALOG_OVERLAY_CLASSES,
            media && 'bg-surface-media-overlay/90',
            'z-[250]',
          )}
          onClick={handleBackgroundClick}
        />
        <DialogPrimitive.Content
          ref={dialogContentRef}
          aria-describedby={undefined}
          className={cn(
            !media && DIALOG_FRAME_CLASSES,
            'motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=open]:animate-in motion-safe:data-[state=closed]:animate-out fixed inset-0 z-[250] flex items-center justify-center outline-hidden data-[state=closed]:pointer-events-none! motion-safe:ease-(--resize-ease) motion-safe:data-[state=closed]:duration-150 motion-safe:data-[state=open]:duration-200 motion-reduce:animate-none',
          )}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            closeButtonRef.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            triggerRef?.current?.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={handleEscapeKeyDown}
          onKeyDown={handleKeyDown}
          onPointerDownOutside={(e) => e.preventDefault()}
          onClick={handleBackgroundClick}
        >
          <DialogPrimitive.Title className="sr-only">{accessibleTitle}</DialogPrimitive.Title>
          {/* Close button - top left */}
          <div className="absolute inset-s-4 top-4 z-20">
            <TooltipAnchor
              zIndex={TOOLTIP_Z_INDEX}
              description={localize('com_ui_close')}
              render={
                <Button
                  ref={closeButtonRef}
                  onClick={() => onOpenChange(false)}
                  variant={controlVariant}
                  size="bare"
                  className="h-10 w-10"
                  aria-label={localize('com_ui_close')}
                >
                  <X className="size-6" aria-hidden="true" />
                </Button>
              }
            />
          </div>

          {/* Action buttons - top right (translate by panel width 20rem without layout reflow) */}
          <div
            className={cn(
              'absolute inset-e-4 top-4 z-20 flex items-center gap-2 transition-transform duration-300 motion-reduce:transition-none',
              detailsBeside && '-translate-x-80 rtl:translate-x-80',
            )}
          >
            {activeAction && (
              <Button onClick={() => activeAction.onClick()} variant={controlVariant} size="sm">
                {activeAction.label}
              </Button>
            )}
            {zoom > MIN_ZOOM && (
              <TooltipAnchor
                zIndex={TOOLTIP_Z_INDEX}
                description={localize('com_ui_reset_zoom')}
                render={
                  <Button
                    onClick={resetZoom}
                    variant={controlVariant}
                    size="bare"
                    className="h-10 w-10"
                    aria-label={localize('com_ui_reset_zoom')}
                  >
                    <RotateCcw className="size-5" aria-hidden="true" />
                  </Button>
                }
              />
            )}
            {showDownload && (
              <TooltipAnchor
                zIndex={TOOLTIP_Z_INDEX}
                description={localize('com_ui_download')}
                render={
                  <Button
                    onClick={() => activeDownload()}
                    variant={controlVariant}
                    size="bare"
                    className="h-10 w-10"
                    aria-label={localize('com_ui_download')}
                  >
                    <ArrowDownToLine className="size-5" aria-hidden="true" />
                  </Button>
                }
              />
            )}
            {showDetails && (
              <TooltipAnchor
                zIndex={TOOLTIP_Z_INDEX}
                description={imageDetailsLabel}
                render={
                  <Button
                    onClick={() => setIsPromptOpen(!isPromptOpen)}
                    variant={controlVariant}
                    size="bare"
                    className="h-10 w-10"
                    aria-label={imageDetailsLabel}
                  >
                    <MorphIcon
                      icon={isPromptOpen ? PanelLeftOpen : PanelLeftClose}
                      className="size-5"
                    />
                  </Button>
                }
              />
            )}
          </div>

          {/* Gallery navigation - mid edges; the next arrow clears a side panel */}
          {isGallery && (
            <>
              <div className="absolute inset-s-4 top-1/2 z-20 -translate-y-1/2">
                <TooltipAnchor
                  zIndex={TOOLTIP_Z_INDEX}
                  description={localize('com_ui_prev')}
                  render={
                    <Button
                      onClick={goPrev}
                      disabled={activeIndex === 0}
                      variant={controlVariant}
                      size="bare"
                      className="h-10 w-10"
                      aria-label={localize('com_ui_prev')}
                    >
                      <ChevronLeft className="size-6" aria-hidden="true" />
                    </Button>
                  }
                />
              </div>
              <div
                className={cn(
                  'absolute top-1/2 z-20 -translate-y-1/2 transition-all duration-300 motion-reduce:transition-none',
                  detailsBeside ? 'inset-e-[21rem]' : 'inset-e-4',
                )}
              >
                <TooltipAnchor
                  zIndex={TOOLTIP_Z_INDEX}
                  description={localize('com_ui_next')}
                  render={
                    <Button
                      onClick={goNext}
                      disabled={activeIndex === entries.length - 1}
                      variant={controlVariant}
                      size="bare"
                      className="h-10 w-10"
                      aria-label={localize('com_ui_next')}
                    >
                      <ChevronRight className="size-6" aria-hidden="true" />
                    </Button>
                  }
                />
              </div>
              <div
                data-testid="media-gallery-counter"
                aria-live="polite"
                className="bg-surface-media-overlay/70 text-text-on-media absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full px-3 py-1 text-sm font-medium"
              >
                {activeIndex + 1} / {entries.length}
              </div>
            </>
          )}

          {/* Image container - centered (translate half panel width 10rem on compositor) */}
          <div
            className={cn(
              'transition-transform duration-300 motion-reduce:transition-none',
              detailsBeside && '-translate-x-40 rtl:translate-x-40',
            )}
            onClick={(e) => e.stopPropagation()}
          >
            {hasError ? (
              <div
                role="img"
                aria-label={title ? `${title} — ${unavailableText}` : unavailableText}
                data-testid="dialog-image-error"
                className="border-border-light bg-surface-secondary text-text-secondary flex max-w-sm flex-col items-center gap-2 rounded-xl border px-6 py-5 text-center text-sm shadow-lg"
              >
                <ImageOff className="size-8" aria-hidden="true" />
                {title && (
                  <span className="text-text-primary max-w-full truncate font-medium">{title}</span>
                )}
                <span>{unavailableText}</span>
              </div>
            ) : (
              <div
                ref={setContainerNode}
                data-testid="dialog-image-surface"
                className={cn(
                  'relative touch-none select-none',
                  zoom <= MIN_ZOOM && 'overflow-hidden',
                  getCursorClass(),
                )}
                style={{ width: getImageMaxWidth(), height: STAGE_HEIGHT }}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerEnd}
                onPointerCancel={handlePointerEnd}
                onLostPointerCapture={handlePointerEnd}
                onDoubleClick={handleDoubleClick}
                onClick={handleSurfaceClick}
                onTouchStart={handleTouchStart}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
              >
                {isGallery ? (
                  <div
                    data-testid="media-gallery-track"
                    className={cn('flex h-full w-[300%] items-center', trackTransition)}
                    style={{ transform: trackTransform }}
                  >
                    {slides.map((entry) => renderSlide(entry, true))}
                  </div>
                ) : (
                  slides.map((entry) => renderSlide(entry, false))
                )}
              </div>
            )}
          </div>

          {/* Side Panel */}
          {showDetails && (
            <div
              data-side-panel
              className={cn(
                'bg-surface-primary border-text-on-media/10 fixed inset-e-0 top-0 z-30 h-full w-80 max-w-full transform border-s shadow-2xl transition-transform duration-300 motion-reduce:transition-none',
                isPromptOpen
                  ? 'visible translate-x-0'
                  : 'invisible translate-x-full rtl:-translate-x-full',
              )}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="h-full overflow-y-auto p-6">
                <div className="mb-4 flex items-center justify-between">
                  <h3 className="text-text-primary text-lg font-semibold">
                    {localize('com_ui_image_details')}
                  </h3>
                  <Button
                    onClick={() => setIsPromptOpen(false)}
                    variant="ghost"
                    size="bare"
                    className={detailsBeside ? 'hidden' : 'h-10 w-10'}
                    aria-label={localize('com_ui_hide_image_details')}
                  >
                    <X className="size-5" aria-hidden="true" />
                  </Button>
                </div>
                <div className="bg-border-medium mb-4 h-px"></div>

                <div className="space-y-6">
                  {/* Prompt Section */}
                  <div>
                    <h4 className="text-text-primary mb-2 text-sm font-medium">
                      {localize('com_ui_prompt')}
                    </h4>
                    <div className="bg-surface-tertiary rounded-md p-3">
                      <p className="text-text-primary text-sm leading-relaxed">
                        {activeArgs?.prompt || 'No prompt available'}
                      </p>
                    </div>
                  </div>

                  {/* Generation Settings */}
                  <div>
                    <h4 className="text-text-primary mb-3 text-sm font-medium">
                      {localize('com_ui_generation_settings')}
                    </h4>
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-text-primary text-sm">
                          {localize('com_ui_size')}:
                        </span>
                        <span className="text-text-primary text-sm font-medium">
                          {activeArgs?.size || 'Unknown'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-text-primary text-sm">
                          {localize('com_ui_quality')}:
                        </span>
                        <span
                          className={`rounded px-2 py-1 text-xs font-medium capitalize ${getQualityStyles(activeArgs?.quality || '')}`}
                        >
                          {activeArgs?.quality || 'Standard'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-text-primary text-sm">
                          {localize('com_ui_file_size')}:
                        </span>
                        <span className="text-text-primary text-sm font-medium">
                          {imageSize || 'Loading...'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </Dialog>
  );
}
