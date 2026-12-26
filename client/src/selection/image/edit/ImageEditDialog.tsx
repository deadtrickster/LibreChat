/**
 * The picture's edit toolbar: crop, rotate and flip, resize, brightness and contrast, recolour
 * (an edge-aware wand, a refined soft mask, shading kept), pen, arrow, box, text and an eraser,
 * with undo and redo. All of it runs in the page; Save stores the result as the next version.
 * Every tool shows its name under its icon, so a phone shows what each one is.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Crop,
  Eraser,
  FlipHorizontal2,
  FlipVertical2,
  MoveUpRight,
  Palette,
  Pipette,
  Pencil,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scaling,
  SlidersHorizontal,
  Square,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { disabledInkClasses } from '@librechat/client';
import useLocalize from '~/hooks/useLocalize';
import { cn } from '~/utils';
import { hexToRgb, rgbToHex } from '../colour';
import { DEFAULT_TOLERANCE, floodFill } from '../floodFill';
import type { Mask } from '../mask';
import type { Pixels } from '../data';
import { applyOp, MAX_SIDE, replay } from './ops';
import type { EditOp, Pt, Raster, Rendered, Rgb, TextRaster } from './ops';
import { refineMask } from './refine';
import type { Lightness } from './recolour';

export type EditTool =
  | 'crop'
  | 'rotate'
  | 'resize'
  | 'adjust'
  | 'recolour'
  | 'pen'
  | 'arrow'
  | 'box'
  | 'text'
  | 'eraser';

export const SWATCHES = [
  '#e5484d',
  '#f76b15',
  '#ffc53d',
  '#30a46c',
  '#0090ff',
  '#8e4ec6',
  '#ffffff',
  '#111111',
];
const WIDTHS = [2, 5, 10] as const;
const MAX_ZOOM = 8;

/** Text drawn by a canvas, as coverage. Undefined where the page has no 2D canvas (tests). */
export const canvasText: TextRaster = (w, h, at, text, size) => {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext('2d');
  const out = new Uint8ClampedArray(w * h);
  if (!context) {
    return out;
  }
  context.font = `600 ${size}px system-ui, sans-serif`;
  context.textBaseline = 'top';
  context.fillStyle = '#000';
  text.split('\n').forEach((line, i) => context.fillText(line, at[0], at[1] + i * size * 1.2));
  const data = context.getImageData(0, 0, w, h).data;
  for (let i = 0; i < out.length; i++) {
    out[i] = data[i * 4 + 3];
  }
  return out;
};

type Drawing =
  | { kind: 'line'; points: Pt[] }
  | { kind: 'drag'; a: Pt; b: Pt }
  | { kind: 'tap'; at: Pt; x: number; y: number };

interface Recolouring {
  seed: Pt;
  alpha: Uint8ClampedArray;
  w: number;
  h: number;
}

export interface ImageEditDialogProps {
  name: string;
  pixels: Pixels | null;
  /** The version being edited; Save makes the one after it. */
  version: number;
  /** The selected region, offered to Recolour as its area. */
  selection?: Mask | null;
  onSave: (result: Raster, ops: EditOp[]) => Promise<void>;
  onClose: () => void;
  text?: TextRaster;
}

const button = cn(
  'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border-light px-2.5 py-1.5 text-sm text-text-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary max-md:min-h-10 max-md:min-w-10 pointer-coarse:min-h-10 pointer-coarse:min-w-10 disabled:opacity-40',
  disabledInkClasses,
);
const toolButton = cn(
  'flex shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1.5 py-1 text-text-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary min-h-11 min-w-12 md:flex-row md:gap-1.5 md:px-2.5 md:pointer-fine:min-h-9',
);
const pressed = 'bg-surface-active ring-1 ring-border-heavy';

function ImageEditDialog({
  name,
  pixels,
  version,
  selection,
  onSave,
  onClose,
  text = canvasText,
}: ImageEditDialogProps) {
  const localize = useLocalize();
  const [tool, setTool] = useState<EditTool>('crop');
  const [ops, setOps] = useState<EditOp[]>([]);
  const [redo, setRedo] = useState<EditOp[]>([]);
  const [colour, setColour] = useState(SWATCHES[0]);
  const [width, setWidth] = useState<number>(WIDTHS[1]);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [cropBox, setCropBox] = useState<[number, number, number, number] | null>(null);
  const [adjustDraft, setAdjustDraft] = useState({ brightness: 0, contrast: 0 });
  const [size, setSize] = useState<{ w: string; h: string; lock: boolean }>({
    w: '',
    h: '',
    lock: true,
  });
  const [textDraft, setTextDraft] = useState<{ at: Pt | null; value: string; size: number }>({
    at: null,
    value: '',
    size: 32,
  });
  const [tolerance, setTolerance] = useState(DEFAULT_TOLERANCE);
  const [lightness, setLightness] = useState<Lightness>('keep');
  const [recolouring, setRecolouring] = useState<Recolouring | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState({ scale: 1, tx: 0, ty: 0 });
  const [fit, setFit] = useState({ w: 0, h: 0 });
  const stageRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const pointers = useRef(new Map<number, Pt>());
  const pinch = useRef<{ dist: number; mid: Pt; scale: number; tx: number; ty: number } | null>(
    null,
  );
  const cache = useRef<{ ops: EditOp[]; state: Rendered } | null>(null);

  /* The first pixels that arrive are the base: a version landing meanwhile must not move it. */
  const [frozen, setFrozen] = useState<Pixels | null>(pixels);
  useEffect(() => {
    if (!frozen && pixels) {
      setFrozen(pixels);
    }
  }, [frozen, pixels]);
  const base = useMemo<Raster | null>(
    () => (frozen ? { w: frozen.w, h: frozen.h, rgba: new Uint8ClampedArray(frozen.rgba) } : null),
    [frozen],
  );

  /* Replayed from the base; one more op on the end applies to the cached state only. */
  const rendered = useMemo<Rendered | null>(() => {
    if (!base) {
      return null;
    }
    const last = cache.current;
    let state: Rendered;
    if (last && last.ops.length === ops.length - 1 && last.ops.every((op, i) => op === ops[i])) {
      state = applyOp(last.state, ops[ops.length - 1], text);
    } else if (last && last.ops === ops) {
      state = last.state;
    } else {
      state = replay(base, ops, text);
    }
    cache.current = { ops, state };
    return state;
  }, [base, ops, text]);

  const target = useMemo<Rgb>(() => hexToRgb(colour) ?? [229, 72, 77], [colour]);

  /* What the stage shows: the ops so far, plus the adjust or recolour being tried. */
  const shown = useMemo<Raster | null>(() => {
    if (!rendered) {
      return null;
    }
    if (tool === 'adjust' && (adjustDraft.brightness || adjustDraft.contrast)) {
      return applyOp(rendered, { op: 'adjust', ...adjustDraft }).cur;
    }
    if (
      tool === 'recolour' &&
      recolouring &&
      recolouring.w === rendered.cur.w &&
      recolouring.h === rendered.cur.h
    ) {
      return applyOp(rendered, { op: 'recolour', alpha: recolouring.alpha, target, lightness }).cur;
    }
    return rendered.cur;
  }, [rendered, tool, adjustDraft, recolouring, target, lightness]);

  const w = shown?.w ?? 0;
  const h = shown?.h ?? 0;
  /* The canvas mounts only once the stage is measured; paint it then too. */
  const mounted = fit.w > 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !shown) {
      return;
    }
    canvas.width = shown.w;
    canvas.height = shown.h;
    const context = canvas.getContext('2d');
    if (!context || typeof ImageData === 'undefined') {
      return;
    }
    context.putImageData(new ImageData(new Uint8ClampedArray(shown.rgba), shown.w, shown.h), 0, 0);
  }, [shown, mounted]);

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
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [w, h]);

  useEffect(() => {
    if (rendered) {
      setSize((s) => ({ ...s, w: String(rendered.cur.w), h: String(rendered.cur.h) }));
    }
  }, [rendered]);

  /* An adjust, recolour, crop or text not yet applied: another tool drops it. */
  const draft =
    adjustDraft.brightness !== 0 ||
    adjustDraft.contrast !== 0 ||
    recolouring != null ||
    cropBox != null ||
    textDraft.value.trim() !== '';
  /* Work that Close would lose: applied ops, or a draft. */
  const unsaved = ops.length > 0 || draft;
  const [confirming, setConfirming] = useState(false);
  /* Set while the question is about switching to this tool rather than closing. */
  const [pendingTool, setPendingTool] = useState<EditTool | null>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const requestClose = useCallback(() => {
    if (unsaved && !saving) {
      setConfirming(true);
      return;
    }
    onClose();
  }, [unsaved, saving, onClose]);
  /* Escape answers the question first (keep editing), then asks it. */
  const escapeRef = useRef(requestClose);
  const keepEditing = () => {
    setConfirming(false);
    setPendingTool(null);
  };
  escapeRef.current = confirming ? keepEditing : requestClose;
  useEffect(() => {
    if (confirming) {
      keepRef.current?.focus();
    }
  }, [confirming]);

  useEffect(() => {
    /* A modal: focus starts on Close, and focus that leaves the dialog is brought back. */
    closeRef.current?.focus();
    const onFocus = (event: FocusEvent) => {
      const dialog = dialogRef.current;
      if (dialog && event.target instanceof Node && !dialog.contains(event.target)) {
        closeRef.current?.focus();
      }
    };
    document.addEventListener('focusin', onFocus);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        escapeRef.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('focusin', onFocus);
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  const push = useCallback((op: EditOp) => {
    setOps((list) => [...list, op]);
    setRedo([]);
    setFailed(false);
  }, []);

  const undo = () => {
    const last = ops[ops.length - 1];
    if (last) {
      setOps(ops.slice(0, -1));
      setRedo([last, ...redo]);
    }
  };
  const redoOne = () => {
    const [next, ...rest] = redo;
    if (next) {
      setOps([...ops, next]);
      setRedo(rest);
    }
  };

  const switchTool = (next: EditTool) => {
    setTool(next);
    setCropBox(null);
    setRecolouring(null);
    setAdjustDraft({ brightness: 0, contrast: 0 });
    setTextDraft((d) => ({ ...d, at: null }));
  };
  /* Another tool drops the current one's unapplied draft, so it asks first, as Close does. */
  const pickTool = (next: EditTool) => {
    if (next !== tool && draft && !saving) {
      setPendingTool(next);
      setConfirming(true);
      return;
    }
    switchTool(next);
  };

  const wandAt = useCallback(
    (seed: Pt, tol: number) => {
      if (!rendered) {
        return;
      }
      const { w: rw, h: rh, rgba } = rendered.cur;
      const sx = Math.max(0, Math.min(rw - 1, Math.floor(seed[0])));
      const sy = Math.max(0, Math.min(rh - 1, Math.floor(seed[1])));
      const p = (sy * rw + sx) * 4;
      const hard = floodFill(rgba, rw, rh, sx, sy, tol);
      const alpha = refineMask(hard, rgba, rw, rh, [rgba[p], rgba[p + 1], rgba[p + 2]]);
      setRecolouring({ seed, alpha, w: rw, h: rh });
    },
    [rendered],
  );

  const takeSelection = () => {
    if (
      !rendered ||
      !selection ||
      selection.w !== rendered.cur.w ||
      selection.h !== rendered.cur.h
    ) {
      return;
    }
    const { w: rw, h: rh, rgba } = rendered.cur;
    const sum = [0, 0, 0];
    let n = 0;
    for (let i = 0; i < selection.data.length; i++) {
      if (selection.data[i]) {
        sum[0] += rgba[i * 4];
        sum[1] += rgba[i * 4 + 1];
        sum[2] += rgba[i * 4 + 2];
        n++;
      }
    }
    if (!n) {
      return;
    }
    const mean = sum.map((v) => Math.round(v / n)) as Rgb;
    const alpha = refineMask(Uint8Array.from(selection.data), rgba, rw, rh, mean);
    setRecolouring({ seed: [-1, -1], alpha, w: rw, h: rh });
  };

  const selectionFits =
    !!rendered && !!selection && selection.w === rendered.cur.w && selection.h === rendered.cur.h;

  const toImage = useCallback(
    (clientX: number, clientY: number): Pt => {
      const box = boxRef.current?.getBoundingClientRect();
      if (!box || !box.width || !box.height) {
        return [0, 0];
      }
      return [((clientX - box.left) / box.width) * w, ((clientY - box.top) / box.height) * h];
    },
    [w, h],
  );

  const stageCentre = (): Pt => {
    const stage = stageRef.current?.getBoundingClientRect();
    return stage ? [stage.left + stage.width / 2, stage.top + stage.height / 2] : [0, 0];
  };

  /* Line widths and text sizes are in screen pixels, so a big picture gets a visible stroke. */
  const perScreenPixel = w && fit.w ? w / (fit.w * view.scale) : 1;

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!rendered || event.button > 0) {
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
    if (tool === 'pen' || tool === 'eraser') {
      setDrawing({ kind: 'line', points: [at] });
    } else if (tool === 'crop' || tool === 'arrow' || tool === 'box') {
      setDrawing({ kind: 'drag', a: at, b: at });
    } else if (tool === 'text' || tool === 'recolour') {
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
      const [cx, cy] = stageCentre();
      const mid: Pt = [(a[0] + b[0]) / 2 - cx, (a[1] + b[1]) / 2 - cy];
      const scale = Math.min(
        MAX_ZOOM,
        Math.max(1, (start.scale * Math.hypot(a[0] - b[0], a[1] - b[1])) / start.dist),
      );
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
    if (drawing.kind === 'line') {
      const last = drawing.points[drawing.points.length - 1];
      if (Math.hypot(at[0] - last[0], at[1] - last[1]) >= perScreenPixel * 2) {
        setDrawing({ kind: 'line', points: [...drawing.points, at] });
      }
    } else if (drawing.kind === 'drag') {
      setDrawing({ ...drawing, b: at });
    } else if (Math.hypot(event.clientX - drawing.x, event.clientY - drawing.y) > 6) {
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
    if (!done) {
      return;
    }
    const strokeWidth = Math.max(1, Math.round(width * perScreenPixel));
    if (done.kind === 'line') {
      if (tool === 'pen') {
        push({ op: 'pen', points: done.points, colour: target, width: strokeWidth });
      } else {
        push({ op: 'erase', points: done.points, width: strokeWidth * 3 });
      }
    } else if (done.kind === 'drag') {
      const x0 = Math.max(0, Math.min(done.a[0], done.b[0]));
      const y0 = Math.max(0, Math.min(done.a[1], done.b[1]));
      const x1 = Math.min(w, Math.max(done.a[0], done.b[0]));
      const y1 = Math.min(h, Math.max(done.a[1], done.b[1]));
      const box: [number, number, number, number] = [
        Math.round(x0),
        Math.round(y0),
        Math.round(x1 - x0),
        Math.round(y1 - y0),
      ];
      if (tool === 'arrow') {
        if (Math.hypot(done.b[0] - done.a[0], done.b[1] - done.a[1]) >= 4) {
          push({ op: 'arrow', from: done.a, to: done.b, colour: target, width: strokeWidth });
        }
      } else if (box[2] >= 2 && box[3] >= 2) {
        if (tool === 'crop') {
          setCropBox(box);
        } else {
          push({ op: 'box', box, colour: target, width: strokeWidth });
        }
      }
    } else if (tool === 'text') {
      setTextDraft((d) => ({ ...d, at: done.at }));
      setTimeout(() => textRef.current?.focus(), 0);
    } else {
      wandAt(done.at, tolerance);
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

  const addText = () => {
    if (textDraft.at && textDraft.value.trim()) {
      push({
        op: 'text',
        at: textDraft.at,
        text: textDraft.value,
        colour: target,
        size: Math.max(8, Math.round(textDraft.size * perScreenPixel)),
      });
      setTextDraft((d) => ({ ...d, at: null, value: '' }));
    }
  };

  const applyResize = () => {
    const nw = Math.round(Number(size.w));
    const nh = Math.round(Number(size.h));
    if (nw >= 1 && nh >= 1 && nw <= MAX_SIDE && nh <= MAX_SIDE && (nw !== w || nh !== h)) {
      push({ op: 'resize', w: nw, h: nh });
    }
  };

  const setSide = (side: 'w' | 'h', value: string) => {
    const n = Number(value);
    if (!size.lock || !w || !h || !Number.isFinite(n) || n <= 0) {
      setSize({ ...size, [side]: value });
      return;
    }
    const other = side === 'w' ? Math.round((n * h) / w) : Math.round((n * w) / h);
    setSize(
      side === 'w'
        ? { ...size, w: value, h: String(other) }
        : { ...size, h: value, w: String(other) },
    );
  };

  const save = async () => {
    if (!rendered || ops.length === 0 || saving) {
      return;
    }
    setSaving(true);
    setFailed(false);
    try {
      await onSave(rendered.cur, ops);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const overlay = useMemo(() => {
    const strokeW = Math.max(1, width * perScreenPixel);
    if (cropBox && tool === 'crop' && !drawing) {
      const [x, y, bw, bh] = cropBox;
      return (
        <path
          fillRule="evenodd"
          fill="currentColor"
          fillOpacity={0.65}
          className="text-surface-primary"
          stroke="none"
          d={`M0 0H${w}V${h}H0Z M${x} ${y}h${bw}v${bh}h${-bw}Z`}
          data-testid="image-edit-crop-box"
        />
      );
    }
    if (!drawing || drawing.kind === 'tap') {
      return null;
    }
    if (drawing.kind === 'line') {
      return (
        <polyline
          points={drawing.points.map(([x, y]) => `${x},${y}`).join(' ')}
          fill="none"
          stroke={tool === 'eraser' ? 'white' : colour}
          strokeOpacity={tool === 'eraser' ? 0.6 : 1}
          strokeWidth={tool === 'eraser' ? strokeW * 3 : strokeW}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    }
    const { a, b } = drawing;
    if (tool === 'arrow') {
      return (
        <line
          x1={a[0]}
          y1={a[1]}
          x2={b[0]}
          y2={b[1]}
          stroke={colour}
          strokeWidth={strokeW}
          strokeLinecap="round"
        />
      );
    }
    return (
      <rect
        x={Math.min(a[0], b[0])}
        y={Math.min(a[1], b[1])}
        width={Math.abs(a[0] - b[0])}
        height={Math.abs(a[1] - b[1])}
        fill="none"
        stroke={tool === 'crop' ? 'white' : colour}
        strokeDasharray={
          tool === 'crop' ? `${6 * perScreenPixel} ${4 * perScreenPixel}` : undefined
        }
        strokeWidth={tool === 'crop' ? 2 * perScreenPixel : strokeW}
      />
    );
  }, [drawing, cropBox, tool, colour, width, perScreenPixel, w, h]);

  const tools: [EditTool, string, LucideIcon][] = [
    ['crop', localize('com_ui_image_edit_crop'), Crop],
    ['rotate', localize('com_ui_image_edit_rotate'), RotateCw],
    ['resize', localize('com_ui_image_edit_resize'), Scaling],
    ['adjust', localize('com_ui_image_edit_adjust'), SlidersHorizontal],
    ['recolour', localize('com_ui_image_edit_recolour'), Palette],
    ['pen', localize('com_ui_image_edit_pen'), Pencil],
    ['arrow', localize('com_ui_image_edit_arrow'), MoveUpRight],
    ['box', localize('com_ui_image_edit_box'), Square],
    ['text', localize('com_ui_image_edit_text'), Type],
    ['eraser', localize('com_ui_image_edit_eraser'), Eraser],
  ];

  const colours = (
    <div
      role="group"
      aria-label={localize('com_ui_image_edit_colour')}
      className="flex min-w-0 flex-wrap items-center gap-1"
    >
      {SWATCHES.map((swatch) => (
        <button
          key={swatch}
          type="button"
          aria-label={swatch}
          aria-pressed={colour === swatch}
          data-testid={`image-edit-swatch-${swatch.slice(1)}`}
          className={cn(
            'border-border-heavy focus-visible:ring-ring-primary size-8 shrink-0 rounded-full border bg-(--swatch) focus-visible:ring-2 focus-visible:outline-none max-md:size-10 pointer-coarse:size-10',
            colour === swatch &&
              'ring-text-primary ring-offset-surface-primary ring-2 ring-offset-1',
          )}
          style={{ '--swatch': swatch } as React.CSSProperties}
          onClick={() => setColour(swatch)}
        />
      ))}
      <label className="border-border-heavy relative inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border max-md:size-10 pointer-coarse:size-10">
        <span className="sr-only">{localize('com_ui_image_edit_colour_custom')}</span>
        <input
          type="color"
          value={colour}
          data-testid="image-edit-colour"
          className="absolute inset-0 size-full cursor-pointer opacity-0"
          onChange={(event) => setColour(rgbToHex(hexToRgb(event.target.value) ?? target))}
        />
        <Pipette className="text-text-primary h-4 w-4" aria-hidden="true" />
      </label>
    </div>
  );

  const widths = (
    <div
      role="group"
      aria-label={localize('com_ui_image_edit_width')}
      className="flex shrink-0 gap-1"
    >
      {WIDTHS.map((one) => (
        <button
          key={one}
          type="button"
          aria-pressed={width === one}
          aria-label={localize('com_ui_image_edit_width_n', { 0: one })}
          data-testid={`image-edit-width-${one}`}
          className={cn(button, width === one && pressed)}
          onClick={() => setWidth(one)}
        >
          <span
            className="bg-text-primary rounded-full"
            style={{ width: one + 4, height: one + 4 }}
          />
        </button>
      ))}
    </div>
  );

  const slider = (
    id: string,
    label: string,
    value: number,
    min: number,
    max: number,
    onChange: (v: number) => void,
  ) => (
    <label className="text-text-secondary flex min-w-[11rem] shrink-0 items-center gap-2 text-sm">
      <span className="shrink-0">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        data-testid={id}
        className="accent-link h-10 min-w-0 flex-1"
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );

  let options: React.ReactNode = null;
  if (tool === 'crop') {
    options = (
      <>
        <span className="text-text-secondary shrink-0 text-sm">
          {localize('com_ui_image_edit_crop_hint')}
        </span>
        <button
          type="button"
          className={button}
          disabled={!cropBox}
          data-testid="image-edit-crop-apply"
          onClick={() => {
            if (cropBox) {
              push({ op: 'crop', box: cropBox });
              setCropBox(null);
            }
          }}
        >
          {localize('com_ui_image_edit_apply')}
        </button>
      </>
    );
  } else if (tool === 'rotate') {
    const actions: [string, string, LucideIcon, EditOp][] = [
      ['left', localize('com_ui_image_edit_rotate_left'), RotateCcw, { op: 'rotate', turns: 3 }],
      ['right', localize('com_ui_image_edit_rotate_right'), RotateCw, { op: 'rotate', turns: 1 }],
      ['flip-h', localize('com_ui_image_edit_flip_h'), FlipHorizontal2, { op: 'flip', axis: 'h' }],
      ['flip-v', localize('com_ui_image_edit_flip_v'), FlipVertical2, { op: 'flip', axis: 'v' }],
    ];
    options = actions.map(([id, label, Icon, op]) => (
      <button
        key={id}
        type="button"
        className={button}
        data-testid={`image-edit-${id}`}
        onClick={() => push(op)}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
        <span>{label}</span>
      </button>
    ));
  } else if (tool === 'resize') {
    const field = (side: 'w' | 'h', label: string) => (
      <label className="text-text-secondary flex shrink-0 items-center gap-1 text-sm">
        <span>{label}</span>
        <input
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_SIDE}
          value={size[side]}
          data-testid={`image-edit-size-${side}`}
          className="border-border-light bg-surface-primary text-text-primary h-10 w-20 rounded-md border px-2 md:pointer-fine:h-8"
          onChange={(event) => setSide(side, event.target.value)}
        />
      </label>
    );
    options = (
      <>
        {field('w', localize('com_ui_image_edit_width_px'))}
        {field('h', localize('com_ui_image_edit_height_px'))}
        <label className="text-text-secondary flex min-h-10 shrink-0 items-center gap-1.5 text-sm md:pointer-fine:min-h-0">
          <input
            type="checkbox"
            className="size-4"
            checked={size.lock}
            data-testid="image-edit-size-lock"
            onChange={(event) => setSize({ ...size, lock: event.target.checked })}
          />
          {localize('com_ui_image_edit_keep_ratio')}
        </label>
        <button
          type="button"
          className={button}
          data-testid="image-edit-resize-apply"
          onClick={applyResize}
        >
          {localize('com_ui_image_edit_apply')}
        </button>
      </>
    );
  } else if (tool === 'adjust') {
    options = (
      <>
        {slider(
          'image-edit-brightness',
          localize('com_ui_image_edit_brightness'),
          adjustDraft.brightness,
          -100,
          100,
          (v) => setAdjustDraft((d) => ({ ...d, brightness: v })),
        )}
        {slider(
          'image-edit-contrast',
          localize('com_ui_image_edit_contrast'),
          adjustDraft.contrast,
          -100,
          100,
          (v) => setAdjustDraft((d) => ({ ...d, contrast: v })),
        )}
        <button
          type="button"
          className={button}
          disabled={!adjustDraft.brightness && !adjustDraft.contrast}
          data-testid="image-edit-adjust-apply"
          onClick={() => {
            push({ op: 'adjust', ...adjustDraft });
            setAdjustDraft({ brightness: 0, contrast: 0 });
          }}
        >
          {localize('com_ui_image_edit_apply')}
        </button>
      </>
    );
  } else if (tool === 'recolour') {
    options = (
      <>
        <span
          className="text-text-secondary shrink-0 text-sm"
          data-testid="image-edit-recolour-hint"
        >
          {recolouring
            ? localize('com_ui_image_edit_recolour_ready')
            : localize('com_ui_image_edit_recolour_hint')}
        </span>
        {selectionFits && (
          <button
            type="button"
            className={button}
            data-testid="image-edit-recolour-selection"
            onClick={takeSelection}
          >
            {localize('com_ui_image_edit_use_selection')}
          </button>
        )}
        {colours}
        {slider(
          'image-edit-tolerance',
          localize('com_ui_image_tolerance'),
          tolerance,
          0,
          128,
          (v) => {
            setTolerance(v);
            if (recolouring && recolouring.seed[0] >= 0) {
              wandAt(recolouring.seed, v);
            }
          },
        )}
        <div
          role="group"
          aria-label={localize('com_ui_image_edit_lightness')}
          className="flex shrink-0 gap-1"
        >
          {(['keep', 'match'] as Lightness[]).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={lightness === mode}
              data-testid={`image-edit-lightness-${mode}`}
              className={cn(button, lightness === mode && pressed)}
              onClick={() => setLightness(mode)}
            >
              {localize(
                mode === 'keep'
                  ? 'com_ui_image_edit_lightness_keep'
                  : 'com_ui_image_edit_lightness_match',
              )}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={button}
          disabled={!recolouring}
          data-testid="image-edit-recolour-apply"
          onClick={() => {
            if (recolouring) {
              push({ op: 'recolour', alpha: recolouring.alpha, target, lightness });
              setRecolouring(null);
            }
          }}
        >
          {localize('com_ui_image_edit_apply')}
        </button>
      </>
    );
  } else if (tool === 'text') {
    options = (
      <>
        <input
          ref={textRef}
          type="text"
          value={textDraft.value}
          placeholder={
            textDraft.at
              ? localize('com_ui_image_edit_text_type')
              : localize('com_ui_image_edit_text_hint')
          }
          aria-label={localize('com_ui_image_edit_text')}
          data-testid="image-edit-text-input"
          className="border-border-light bg-surface-primary text-text-primary h-10 w-48 shrink-0 rounded-md border px-2 text-sm md:pointer-fine:h-8"
          onChange={(event) => setTextDraft((d) => ({ ...d, value: event.target.value }))}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              addText();
            }
          }}
        />
        <button
          type="button"
          className={button}
          disabled={!textDraft.at || !textDraft.value.trim()}
          data-testid="image-edit-text-add"
          onClick={addText}
        >
          {localize('com_ui_image_edit_text_add')}
        </button>
        {colours}
      </>
    );
  } else {
    options = (
      <>
        {tool !== 'eraser' && colours}
        {widths}
      </>
    );
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={localize('com_ui_image_edit_title')}
      ref={dialogRef}
      data-testid="image-edit-dialog"
      className="bg-surface-primary fixed inset-0 z-[120] flex flex-col"
    >
      <div
        className="border-border-light flex items-center gap-1.5 border-b px-2 py-1.5 sm:px-3"
        data-testid="image-edit-header"
      >
        <button
          ref={closeRef}
          type="button"
          className={button}
          aria-label={localize('com_ui_close')}
          title={localize('com_ui_close')}
          onClick={requestClose}
          data-testid="image-edit-close"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
        <span
          className="text-text-primary min-w-0 flex-1 truncate text-sm font-medium"
          data-testid="image-edit-name"
        >
          {name}
        </span>
        <button
          type="button"
          className={button}
          aria-label={localize('com_ui_image_edit_undo')}
          title={localize('com_ui_image_edit_undo')}
          disabled={ops.length === 0 || saving}
          data-testid="image-edit-undo"
          onClick={undo}
        >
          <Undo2 className="h-4 w-4" aria-hidden="true" />
          <span className="max-sm:sr-only">{localize('com_ui_image_edit_undo')}</span>
        </button>
        <button
          type="button"
          className={button}
          aria-label={localize('com_ui_image_edit_redo')}
          title={localize('com_ui_image_edit_redo')}
          disabled={redo.length === 0 || saving}
          data-testid="image-edit-redo"
          onClick={redoOne}
        >
          <Redo2 className="h-4 w-4" aria-hidden="true" />
          <span className="max-sm:sr-only">{localize('com_ui_image_edit_redo')}</span>
        </button>
        <button
          type="button"
          className={cn(
            button,
            'bg-surface-submit hover:bg-surface-submit-hover border-transparent text-white',
          )}
          disabled={ops.length === 0 || saving}
          data-testid="image-edit-save"
          onClick={save}
        >
          <Save className="h-4 w-4" aria-hidden="true" />
          <span>{localize('com_ui_image_edit_save', { 0: version + 1 })}</span>
        </button>
      </div>
      {failed && (
        <div
          role="alert"
          className="text-text-warning border-border-light border-b px-3 py-1 text-sm"
          data-testid="image-edit-failed"
        >
          {localize('com_ui_image_edit_save_failed')}
        </div>
      )}
      <div
        role="toolbar"
        aria-label={localize('com_ui_image_edit_tools')}
        data-testid="image-edit-tools"
        className="border-border-light grid grid-cols-5 gap-0.5 border-b px-1 py-1 max-md:order-2 max-md:border-t max-md:border-b-0 md:flex md:flex-wrap md:items-stretch"
      >
        {tools.map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tool === id}
            data-testid={`image-edit-tool-${id}`}
            className={cn(toolButton, tool === id && pressed)}
            onClick={() => pickTool(id)}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="text-2xs leading-tight whitespace-nowrap md:text-sm">{label}</span>
          </button>
        ))}
      </div>
      <div
        data-testid="image-edit-options"
        className="border-border-light flex min-h-12 flex-wrap items-center gap-1.5 border-b px-2 py-1 max-md:order-1 max-md:border-t"
      >
        {options}
      </div>
      <div
        ref={stageRef}
        data-testid="image-edit-stage"
        className="bg-surface-secondary relative min-h-0 flex-1 touch-none overflow-hidden select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        {fit.w > 0 && (
          <div
            ref={boxRef}
            data-testid="image-edit-box"
            data-w={w}
            data-h={h}
            className="absolute cursor-crosshair"
            style={{
              width: fit.w,
              height: fit.h,
              left: `calc(50% - ${fit.w / 2}px)`,
              top: `calc(50% - ${fit.h / 2}px)`,
              transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`,
              transformOrigin: 'center center',
            }}
          >
            <canvas
              ref={canvasRef}
              aria-label={name}
              role="img"
              className="block h-full w-full"
              data-testid="image-edit-canvas"
            />
            <svg
              viewBox={`0 0 ${w} ${h}`}
              preserveAspectRatio="none"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              {overlay}
            </svg>
          </div>
        )}
        {!frozen && (
          <div className="text-text-secondary absolute inset-0 flex items-center justify-center text-sm">
            {localize('com_ui_loading')}
          </div>
        )}
      </div>
      {confirming && (
        <div
          className="bg-surface-overlay/60 absolute inset-0 z-10 flex items-center justify-center p-4"
          data-testid="image-edit-discard"
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="image-edit-discard-title"
            className="border-border-light bg-surface-primary text-text-primary w-full max-w-sm rounded-xl border p-4 shadow-xl"
          >
            <p id="image-edit-discard-title" className="text-sm font-medium">
              {localize('com_ui_image_edit_discard_title')}
            </p>
            <p className="text-text-secondary mt-1 text-sm">
              {localize(
                pendingTool != null
                  ? 'com_ui_image_edit_discard_draft_info'
                  : 'com_ui_image_edit_discard_info',
              )}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                ref={keepRef}
                type="button"
                className={cn(button, 'min-h-10')}
                data-testid="image-edit-discard-keep"
                onClick={keepEditing}
              >
                {localize('com_ui_image_edit_discard_keep')}
              </button>
              <button
                type="button"
                className={cn(
                  button,
                  'bg-surface-destructive hover:bg-surface-destructive-hover min-h-10 border-transparent text-white',
                )}
                data-testid="image-edit-discard-confirm"
                onClick={() => {
                  if (pendingTool == null) {
                    onClose();
                    return;
                  }
                  switchTool(pendingTool);
                  keepEditing();
                }}
              >
                {localize('com_ui_image_edit_discard')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

export default memo(ImageEditDialog);
