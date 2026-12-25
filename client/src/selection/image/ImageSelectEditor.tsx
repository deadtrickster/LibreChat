/**
 * The image selection editor: the picture full size with rect, lasso and wand, add or subtract,
 * and the wand's range (colour tolerance and edge sensitivity together). One finger draws (the page does not scroll), two fingers pinch
 * and pan, the wheel zooms. Each finished shape updates the selection at once.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Eraser,
  Lasso,
  MessageSquarePlus,
  Minus,
  Plus,
  SquareDashed,
  Wand2,
  X,
} from 'lucide-react';
import { disabledInkClasses } from '@librechat/client';
import type { RegionHow } from 'librechat-data-provider';
import useLocalize from '~/hooks/useLocalize';
import { cn } from '~/utils';
import { DEFAULT_TOLERANCE, floodFill } from './floodFill';
import { combine, polygonMask, rectMask } from './mask';
import { prepareWand, wandPending } from './wandEdges';
import type { CombineMode, Mask, Point } from './mask';
import type { Drawn } from './region';
import type { Pixels } from './data';

export type ImageTool = 'rect' | 'lasso' | 'wand';

/** Movement under which a press is a tap, in screen pixels. */
const TAP_SLOP = 6;
const MAX_ZOOM = 8;
const TINT = [37, 99, 235, 115] as const;

type Drawing =
  | { kind: 'rect'; a: Point; b: Point }
  | { kind: 'lasso'; points: Point[] }
  | { kind: 'tap'; at: Point; x: number; y: number };

interface Pinch {
  dist: number;
  mid: Point;
  scale: number;
  tx: number;
  ty: number;
}

export interface ImageSelectEditorProps {
  name: string;
  src: string;
  pixels: Pixels | null;
  /** The region already selected on this picture, as a mask. */
  initial: Mask | null;
  label: string;
  onCommit: (mask: Mask | null, how: RegionHow, drawn: Drawn) => void;
  onAttach: () => void;
  onClose: () => void;
}

const toolButton = cn(
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-border-light px-2.5 py-1.5 text-sm text-text-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary max-md:min-h-10 max-md:min-w-10 disabled:opacity-40',
  disabledInkClasses,
);
const pressed = 'bg-surface-active border-border-heavy';

function ImageSelectEditor({
  name,
  src,
  pixels,
  initial,
  label,
  onCommit,
  onAttach,
  onClose,
}: ImageSelectEditorProps) {
  const localize = useLocalize();
  const [tool, setTool] = useState<ImageTool>('lasso');
  const [mode, setMode] = useState<CombineMode>('add');
  const [tolerance, setTolerance] = useState(DEFAULT_TOLERANCE);
  const [working, setWorking] = useState<Mask | null>(initial);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [view, setView] = useState({ scale: 1, tx: 0, ty: 0 });
  const [fit, setFit] = useState({ w: 0, h: 0 });
  const stageRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const pinch = useRef<Pinch | null>(null);
  const lastWand = useRef<{ at: Point; base: Mask | null; mode: CombineMode } | null>(null);
  const slider = useRef<ReturnType<typeof setTimeout> | null>(null);
  const w = pixels?.w ?? 0;
  const h = pixels?.h ?? 0;

  /* The wand's edge map is built off the main thread while the person picks a tool. */
  useEffect(() => {
    if (pixels) {
      void prepareWand(pixels.rgba, pixels.w, pixels.h);
    }
  }, [pixels]);

  /* The picture fitted to the stage; zoom and pan go on top of that. */
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !w || !h) {
      return;
    }
    const measure = () => {
      const scale = Math.min(stage.clientWidth / w, stage.clientHeight / h);
      setFit({ w: Math.max(1, Math.floor(w * scale)), h: Math.max(1, Math.floor(h * scale)) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [w, h]);

  /* The selection as a tint over the picture: "the sky lights up". */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !w || !h) {
      return;
    }
    canvas.width = w;
    canvas.height = h;
    const context = canvas.getContext('2d');
    if (!context) {
      return;
    }
    context.clearRect(0, 0, w, h);
    if (!working) {
      return;
    }
    const image = context.createImageData(w, h);
    const data = image.data;
    for (let i = 0; i < working.data.length; i++) {
      if (working.data[i]) {
        const p = i * 4;
        data[p] = TINT[0];
        data[p + 1] = TINT[1];
        data[p + 2] = TINT[2];
        data[p + 3] = TINT[3];
      }
    }
    context.putImageData(image, 0, 0);
  }, [working, w, h]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  useEffect(
    () => () => {
      if (slider.current) {
        clearTimeout(slider.current);
      }
    },
    [],
  );

  const toImage = useCallback(
    (clientX: number, clientY: number): Point => {
      const box = boxRef.current?.getBoundingClientRect();
      if (!box || !box.width || !box.height) {
        return [0, 0];
      }
      return [((clientX - box.left) / box.width) * w, ((clientY - box.top) / box.height) * h];
    },
    [w, h],
  );

  const finish = useCallback(
    (shape: Mask, how: RegionHow, drawn: Drawn, nextMode: CombineMode) => {
      const next = combine(working, shape, nextMode);
      /* The region is exactly this shape only when nothing was selected before it. */
      const single = working == null && nextMode === 'add';
      const empty = !next.data.some((v) => v === 1);
      setWorking(empty ? null : next);
      onCommit(empty ? null : next, how, single ? drawn : null);
    },
    [working, onCommit],
  );

  const wandAt = useCallback(
    (at: Point, base: Mask | null, wandMode: CombineMode, tol: number) => {
      if (!pixels) {
        return null;
      }
      const started = performance.now();
      const fill = floodFill(pixels.rgba, w, h, at[0], at[1], tol);
      /* A user-timing entry: the tap's cost shows in a profile and in the staging spec. */
      try {
        performance.measure('wand-fill', { start: started });
      } catch {
        /* no user timing here */
      }
      return {
        mask: { w, h, data: fill } as Mask,
        next: combine(base, { w, h, data: fill }, wandMode),
      };
    },
    [pixels, w, h],
  );

  /* Pinch and wheel work around the stage's centre, where the fitted picture's centre sits. */
  const stageCentre = (): Point => {
    const stage = stageRef.current?.getBoundingClientRect();
    return stage ? [stage.left + stage.width / 2, stage.top + stage.height / 2] : [0, 0];
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pixels || event.button > 0) {
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, [event.clientX, event.clientY]);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const [cx, cy] = stageCentre();
      pinch.current = {
        dist: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1,
        mid: [(a[0] + b[0]) / 2 - cx, (a[1] + b[1]) / 2 - cy],
        ...view,
      };
      setDrawing(null);
      return;
    }
    if (pointers.current.size > 2) {
      return;
    }
    const at = toImage(event.clientX, event.clientY);
    if (tool === 'rect') {
      setDrawing({ kind: 'rect', a: at, b: at });
    } else if (tool === 'lasso') {
      setDrawing({ kind: 'lasso', points: [at] });
    } else {
      setDrawing({ kind: 'tap', at, x: event.clientX, y: event.clientY });
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(event.pointerId)) {
      return;
    }
    pointers.current.set(event.pointerId, [event.clientX, event.clientY]);
    const start = pinch.current;
    if (start && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const [cx, cy] = stageCentre();
      const mid: Point = [(a[0] + b[0]) / 2 - cx, (a[1] + b[1]) / 2 - cy];
      const scale = Math.min(MAX_ZOOM, Math.max(1, (start.scale * dist) / start.dist));
      const k = scale / start.scale;
      setView({
        scale,
        tx: mid[0] - (start.mid[0] - start.tx) * k,
        ty: mid[1] - (start.mid[1] - start.ty) * k,
      });
      return;
    }
    if (!drawing) {
      return;
    }
    const at = toImage(event.clientX, event.clientY);
    if (drawing.kind === 'rect') {
      setDrawing({ ...drawing, b: at });
    } else if (drawing.kind === 'lasso') {
      const last = drawing.points[drawing.points.length - 1];
      if (Math.hypot(at[0] - last[0], at[1] - last[1]) * (fit.w / (w || 1)) * view.scale >= 2) {
        setDrawing({ kind: 'lasso', points: [...drawing.points, at] });
      }
    } else if (Math.hypot(event.clientX - drawing.x, event.clientY - drawing.y) > TAP_SLOP) {
      setDrawing(null);
    }
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    if (pinch.current) {
      if (pointers.current.size === 0) {
        pinch.current = null;
      }
      return;
    }
    const done = drawing;
    setDrawing(null);
    if (!done || !pixels) {
      return;
    }
    if (done.kind === 'rect') {
      const x0 = Math.max(0, Math.min(done.a[0], done.b[0]));
      const y0 = Math.max(0, Math.min(done.a[1], done.b[1]));
      const x1 = Math.min(w, Math.max(done.a[0], done.b[0]));
      const y1 = Math.min(h, Math.max(done.a[1], done.b[1]));
      if (x1 - x0 < 2 || y1 - y0 < 2) {
        return;
      }
      const box: [number, number, number, number] = [
        Math.round(x0),
        Math.round(y0),
        Math.round(x1 - x0),
        Math.round(y1 - y0),
      ];
      finish(rectMask(w, h, box), 'rect', { kind: 'rect', box }, mode);
    } else if (done.kind === 'lasso') {
      if (done.points.length >= 3) {
        finish(polygonMask(w, h, done.points), 'lasso', null, mode);
      }
    } else {
      const fill = () => {
        const wand = wandAt(done.at, working, mode, tolerance);
        if (wand) {
          lastWand.current = { at: done.at, base: working, mode };
          finish(wand.mask, 'wand', null, mode);
        }
      };
      const building = wandPending(pixels.rgba);
      if (building) {
        void building.then(fill);
      } else {
        fill();
      }
    }
  };

  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const stage = stageRef.current?.getBoundingClientRect();
    if (!stage) {
      return;
    }
    const scale = Math.min(MAX_ZOOM, Math.max(1, view.scale * Math.exp(-event.deltaY / 400)));
    const k = scale / view.scale;
    const cx = event.clientX - stage.left - stage.width / 2;
    const cy = event.clientY - stage.top - stage.height / 2;
    setView({ scale, tx: cx - (cx - view.tx) * k, ty: cy - (cy - view.ty) * k });
  };

  /* The slider re-runs the last wand tap at the new tolerance: lower it when the sky spills. */
  const onTolerance = (value: number) => {
    setTolerance(value);
    const last = lastWand.current;
    if (!last) {
      return;
    }
    const wand = wandAt(last.at, last.base, last.mode, value);
    if (!wand) {
      return;
    }
    const empty = !wand.next.data.some((v) => v === 1);
    setWorking(empty ? null : wand.next);
    if (slider.current) {
      clearTimeout(slider.current);
    }
    slider.current = setTimeout(() => onCommit(empty ? null : wand.next, 'wand', null), 250);
  };

  const clear = () => {
    lastWand.current = null;
    setWorking(null);
    onCommit(null, tool, null);
  };

  const preview = useMemo(() => {
    if (!drawing || drawing.kind === 'tap') {
      return null;
    }
    if (drawing.kind === 'rect') {
      const x = Math.min(drawing.a[0], drawing.b[0]);
      const y = Math.min(drawing.a[1], drawing.b[1]);
      return (
        <rect
          x={x}
          y={y}
          width={Math.abs(drawing.a[0] - drawing.b[0])}
          height={Math.abs(drawing.a[1] - drawing.b[1])}
        />
      );
    }
    return <polygon points={drawing.points.map(([x, y]) => `${x},${y}`).join(' ')} />;
  }, [drawing]);

  const tools: [ImageTool, string, typeof Lasso][] = [
    ['rect', localize('com_ui_image_tool_rect'), SquareDashed],
    ['lasso', localize('com_ui_image_tool_lasso'), Lasso],
    ['wand', localize('com_ui_image_tool_wand'), Wand2],
  ];

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={localize('com_ui_image_select_title')}
      data-testid="image-select-editor"
      className="bg-surface-primary fixed inset-0 z-[120] flex flex-col"
    >
      <div
        className="border-border-light flex flex-wrap items-center gap-1.5 border-b px-2 py-1.5 sm:px-3"
        data-testid="image-select-toolbar"
      >
        <button
          type="button"
          className={toolButton}
          aria-label={localize('com_ui_close')}
          onClick={onClose}
          data-testid="image-select-close"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
        <div role="group" aria-label={localize('com_ui_image_tools')} className="flex gap-1">
          {tools.map(([id, text, Icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tool === id}
              aria-label={text}
              title={text}
              data-testid={`image-tool-${id}`}
              className={cn(toolButton, tool === id && pressed)}
              onClick={() => setTool(id)}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span className="max-lg:sr-only">{text}</span>
            </button>
          ))}
        </div>
        <div role="group" aria-label={localize('com_ui_image_mode')} className="flex gap-1">
          <button
            type="button"
            aria-pressed={mode === 'add'}
            aria-label={localize('com_ui_image_mode_add')}
            title={localize('com_ui_image_mode_add')}
            data-testid="image-mode-add"
            className={cn(toolButton, mode === 'add' && pressed)}
            onClick={() => setMode('add')}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-pressed={mode === 'subtract'}
            aria-label={localize('com_ui_image_mode_subtract')}
            title={localize('com_ui_image_mode_subtract')}
            data-testid="image-mode-subtract"
            className={cn(toolButton, mode === 'subtract' && pressed)}
            onClick={() => setMode('subtract')}
          >
            <Minus className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {tool === 'wand' && (
          <label className="text-text-secondary flex min-w-[9rem] flex-1 items-center gap-2 text-sm sm:max-w-[16rem]">
            <span className="shrink-0">{localize('com_ui_image_tolerance')}</span>
            <input
              type="range"
              min={0}
              max={128}
              value={tolerance}
              data-testid="image-tolerance"
              className="accent-link h-10 min-w-0 flex-1"
              onChange={(event) => onTolerance(Number(event.target.value))}
            />
          </label>
        )}
        <span
          className="text-text-secondary ms-auto truncate text-sm"
          data-testid="image-select-label"
          aria-live="polite"
        >
          {working ? label : localize('com_ui_image_select_none')}
        </span>
        <div className="flex gap-1">
          <button
            type="button"
            className={toolButton}
            aria-label={localize('com_ui_image_select_clear')}
            title={localize('com_ui_image_select_clear')}
            disabled={!working}
            data-testid="image-select-clear"
            onClick={clear}
          >
            <Eraser className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            className={toolButton}
            aria-label={localize('com_ui_selection_add_to_prompt')}
            title={localize('com_ui_selection_add_to_prompt')}
            disabled={!working}
            data-testid="image-select-attach"
            onClick={onAttach}
          >
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            className={cn(toolButton, 'bg-surface-submit hover:bg-surface-submit-hover text-white')}
            data-testid="image-select-done"
            onClick={onClose}
          >
            <Check className="h-4 w-4" aria-hidden="true" />
            <span>{localize('com_ui_image_select_done')}</span>
          </button>
        </div>
      </div>
      <div
        ref={stageRef}
        data-testid="image-select-stage"
        className="relative min-h-0 flex-1 touch-none overflow-hidden select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        {fit.w > 0 && (
          <div
            ref={boxRef}
            data-testid="image-select-box"
            className={cn('absolute', tool === 'wand' ? 'cursor-crosshair' : 'cursor-cell')}
            style={{
              width: fit.w,
              height: fit.h,
              left: `calc(50% - ${fit.w / 2}px)`,
              top: `calc(50% - ${fit.h / 2}px)`,
              transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`,
              transformOrigin: 'center center',
            }}
          >
            <img
              src={src}
              alt={name}
              draggable={false}
              className="pointer-events-none block h-full w-full"
            />
            <canvas
              ref={canvasRef}
              className="pointer-events-none absolute inset-0 h-full w-full"
              data-testid="image-select-tint"
            />
            <svg
              viewBox={`0 0 ${w} ${h}`}
              preserveAspectRatio="none"
              className="text-link pointer-events-none absolute inset-0 h-full w-full"
              fill="currentColor"
              fillOpacity={0.15}
              stroke="currentColor"
              strokeWidth={Math.max(1, (2 * w) / (fit.w * view.scale || 1))}
              strokeDasharray={`${(6 * w) / (fit.w || 1)} ${(4 * w) / (fit.w || 1)}`}
            >
              {preview}
            </svg>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export default memo(ImageSelectEditor);
