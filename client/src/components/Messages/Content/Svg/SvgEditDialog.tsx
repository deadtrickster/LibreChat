/**
 * The SVG editor: tap an element to pick it, drag to move it, then make it bigger or smaller,
 * recolour its fill or outline, change its words, or delete it. Every change is one of the svg
 * type's own edits, the same ones the model makes, so a save is a plain new version.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Minus,
  PaintBucket,
  Plus,
  Redo2,
  Save,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { disabledInkClasses } from '@librechat/client';
import { applySvgEdits, findSvgElement } from 'librechat-data-provider';
import type { SvgEdit } from 'librechat-data-provider';
import useLocalize from '~/hooks/useLocalize';
import { sanitizeSvg } from '~/utils/svg';
import { cn } from '~/utils';
import { SWATCHES } from '~/selection/image/edit/ImageEditDialog';
import { SVG_SEL_PATH_ATTR, annotateSvg, pageSvgParser } from '~/selection/adapters/svg';

type Paint = 'fill' | 'stroke' | null;

export interface SvgEditDialogProps {
  name: string;
  source: string;
  /** The version being edited; Save makes the one after it. */
  version: number;
  onSave: (source: string, summary: string) => Promise<void>;
  onClose: () => void;
}

const button = cn(
  'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border-light px-2.5 py-1.5 text-sm text-text-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary max-md:min-h-10 max-md:min-w-10 disabled:opacity-40',
  disabledInkClasses,
);
const toolButton = cn(
  'flex shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1.5 py-1 text-text-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-primary min-h-11 min-w-12 md:flex-row md:gap-1.5 md:px-2.5 md:min-h-9 disabled:opacity-40',
  disabledInkClasses,
);
const pressed = 'bg-surface-active ring-1 ring-border-heavy';

/** A short account of the edits: `move, 2 fill, text`. */
export function svgSummary(kinds: string[]): string {
  const counts = new Map<string, number>();
  kinds.forEach((kind) => counts.set(kind, (counts.get(kind) ?? 0) + 1));
  return [...counts].map(([kind, n]) => (n > 1 ? `${n} ${kind}` : kind)).join(', ');
}

function SvgEditDialog({ name, source, version, onSave, onClose }: SvgEditDialogProps) {
  const localize = useLocalize();
  /* Every step is a whole source, so undo is a step back and nothing is replayed. */
  const [steps, setSteps] = useState<{ source: string; kind: string }[]>([{ source, kind: '' }]);
  const [at, setAt] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [paint, setPaint] = useState<Paint>(null);
  const [words, setWords] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ path: string; x: number; y: number; scale: number; moved: boolean } | null>(
    null,
  );

  const current = steps[at].source;
  const markup = useMemo(() => sanitizeSvg(annotateSvg(current)), [current]);
  const picked = useMemo(
    () => (selected ? findSvgElement(pageSvgParser.parse(current), selected) : null),
    [selected, current],
  );

  useEffect(() => {
    setWords(picked?.tag === 'text' ? (picked.element.textContent ?? '') : '');
  }, [picked]);

  /* The picked element outlined, and the drawing scaled to the stage. */
  useEffect(() => {
    const root = hostRef.current?.querySelector('svg');
    if (!root) {
      return;
    }
    root.setAttribute('width', '100%');
    root.setAttribute('height', '100%');
    for (const el of Array.from(root.querySelectorAll(`[${SVG_SEL_PATH_ATTR}]`))) {
      if (el.getAttribute(SVG_SEL_PATH_ATTR) === selected) {
        el.setAttribute('data-sel-on', '');
      } else {
        el.removeAttribute('data-sel-on');
      }
    }
  }, [markup, selected]);

  useEffect(() => {
    closeRef.current?.focus();
    const onFocus = (event: FocusEvent) => {
      if (
        dialogRef.current &&
        event.target instanceof Node &&
        !dialogRef.current.contains(event.target)
      ) {
        closeRef.current?.focus();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('focusin', onFocus);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('focusin', onFocus);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const apply = useCallback(
    (edit: SvgEdit, kind: string) => {
      try {
        const next = applySvgEdits(current, [edit], pageSvgParser).source;
        setSteps([...steps.slice(0, at + 1), { source: next, kind }]);
        setAt(at + 1);
        setFailed(null);
        if (edit.op === 'remove') {
          setSelected(null);
        }
      } catch (error) {
        setFailed((error as Error).message);
      }
    },
    [current, steps, at],
  );

  /** Screen pixels to the element's own units, from its parent's transform on screen. */
  const unitsPerPixel = (el: Element | null): number => {
    const parent = el?.parentNode as SVGGraphicsElement | null;
    const ctm = parent?.getScreenCTM?.();
    return ctm && ctm.a ? 1 / ctm.a : 1;
  };

  const onPointerDown = (event: React.PointerEvent) => {
    const hit = (event.target as Element).closest?.(`[${SVG_SEL_PATH_ATTR}]`);
    const path = hit?.getAttribute(SVG_SEL_PATH_ATTR) ?? null;
    if (path !== selected) {
      /* A new pick starts from its own options: a text shows its words, not the last swatches. */
      setPaint(null);
    }
    setSelected(path);
    if (!path) {
      return;
    }
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drag.current = {
      path,
      x: event.clientX,
      y: event.clientY,
      scale: unitsPerPixel(hit ?? null),
      moved: false,
    };
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const d = drag.current;
    if (!d) {
      return;
    }
    const dx = event.clientX - d.x;
    const dy = event.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) {
      return;
    }
    d.moved = true;
    /* A live preview on the drawn element; the edit itself lands on release. */
    const el = hostRef.current?.querySelector(`[${SVG_SEL_PATH_ATTR}="${d.path}"]`);
    el?.setAttribute('data-drag', `${dx},${dy}`);
    (el as SVGElement | null)?.style.setProperty('translate', `${dx}px ${dy}px`);
  };

  const onPointerUp = (event: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) {
      return;
    }
    const round = (n: number) => Math.round(n * 100) / 100;
    const dx = round((event.clientX - d.x) * d.scale);
    const dy = round((event.clientY - d.y) * d.scale);
    apply({ op: 'move', path: d.path, text: `${dx},${dy}` }, 'move');
  };

  const save = async () => {
    if (at === 0 || saving) {
      return;
    }
    setSaving(true);
    setFailed(null);
    try {
      await onSave(current, svgSummary(steps.slice(1, at + 1).map((step) => step.kind)));
    } catch {
      setFailed(localize('com_ui_image_edit_save_failed'));
    } finally {
      setSaving(false);
    }
  };

  const actions: [string, string, LucideIcon, () => void, boolean][] = [
    [
      'bigger',
      localize('com_ui_svg_bigger'),
      Plus,
      () => apply({ op: 'resize', path: selected!, text: '1.2' }, 'resize'),
      true,
    ],
    [
      'smaller',
      localize('com_ui_svg_smaller'),
      Minus,
      () => apply({ op: 'resize', path: selected!, text: '0.8' }, 'resize'),
      true,
    ],
    [
      'fill',
      localize('com_ui_svg_fill'),
      PaintBucket,
      () => setPaint(paint === 'fill' ? null : 'fill'),
      true,
    ],
    [
      'stroke',
      localize('com_ui_svg_stroke'),
      Square,
      () => setPaint(paint === 'stroke' ? null : 'stroke'),
      true,
    ],
    [
      'text',
      localize('com_ui_image_edit_text'),
      Type,
      () => setPaint(null),
      picked?.tag === 'text',
    ],
    [
      'delete',
      localize('com_ui_svg_delete'),
      Trash2,
      () => apply({ op: 'remove', path: selected! }, 'remove'),
      true,
    ],
  ];

  let options: React.ReactNode = (
    <span className="text-text-secondary text-sm" data-testid="svg-edit-hint">
      {picked ? picked.label : localize('com_ui_svg_pick')}
    </span>
  );
  if (picked && paint) {
    options = (
      <div
        role="group"
        aria-label={localize(paint === 'fill' ? 'com_ui_svg_fill' : 'com_ui_svg_stroke')}
        className="flex min-w-0 flex-wrap items-center gap-1"
      >
        {SWATCHES.map((swatch) => (
          <button
            key={swatch}
            type="button"
            aria-label={swatch}
            data-testid={`svg-edit-swatch-${swatch.slice(1)}`}
            className="border-border-heavy focus-visible:ring-ring-primary size-8 shrink-0 rounded-full border bg-(--swatch) focus-visible:ring-2 focus-visible:outline-none max-md:size-10"
            style={{ '--swatch': swatch } as React.CSSProperties}
            onClick={() =>
              apply({ op: 'restyle', path: picked.path, style: { [paint]: swatch } }, paint)
            }
          />
        ))}
      </div>
    );
  } else if (picked?.tag === 'text') {
    options = (
      <>
        <input
          type="text"
          value={words}
          aria-label={localize('com_ui_image_edit_text')}
          data-testid="svg-edit-words"
          className="border-border-light bg-surface-primary text-text-primary h-10 w-56 min-w-0 rounded-md border px-2 text-sm md:h-8"
          onChange={(event) => setWords(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              apply({ op: 'relabel', path: picked.path, text: words }, 'text');
            }
          }}
        />
        <button
          type="button"
          className={button}
          data-testid="svg-edit-words-apply"
          onClick={() => apply({ op: 'relabel', path: picked.path, text: words }, 'text')}
        >
          {localize('com_ui_image_edit_apply')}
        </button>
      </>
    );
  }

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={localize('com_ui_svg_edit_title')}
      data-testid="svg-edit-dialog"
      className="bg-surface-primary fixed inset-0 z-[120] flex flex-col"
    >
      <div className="border-border-light flex items-center gap-1.5 border-b px-2 py-1.5 sm:px-3">
        <button
          ref={closeRef}
          type="button"
          className={button}
          aria-label={localize('com_ui_close')}
          title={localize('com_ui_close')}
          onClick={onClose}
          data-testid="svg-edit-close"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="text-text-primary min-w-0 flex-1 truncate text-sm font-medium">
          {name}
        </span>
        <button
          type="button"
          className={button}
          aria-label={localize('com_ui_image_edit_undo')}
          disabled={at === 0 || saving}
          data-testid="svg-edit-undo"
          onClick={() => setAt(at - 1)}
        >
          <Undo2 className="h-4 w-4" aria-hidden="true" />
          <span className="max-sm:sr-only">{localize('com_ui_image_edit_undo')}</span>
        </button>
        <button
          type="button"
          className={button}
          aria-label={localize('com_ui_image_edit_redo')}
          disabled={at >= steps.length - 1 || saving}
          data-testid="svg-edit-redo"
          onClick={() => setAt(at + 1)}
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
          disabled={at === 0 || saving}
          data-testid="svg-edit-save"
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
          data-testid="svg-edit-failed"
        >
          {failed}
        </div>
      )}
      <div
        role="toolbar"
        aria-label={localize('com_ui_image_edit_tools')}
        data-testid="svg-edit-tools"
        className="border-border-light grid grid-cols-6 gap-0.5 border-b px-1 py-1 max-md:order-2 max-md:border-t max-md:border-b-0 md:flex md:flex-wrap"
      >
        {actions.map(([id, label, Icon, run, allowed]) => (
          <button
            key={id}
            type="button"
            data-testid={`svg-edit-${id}`}
            aria-pressed={id === paint || undefined}
            disabled={!picked || !allowed}
            className={cn(toolButton, id === paint && pressed)}
            onClick={run}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="text-2xs leading-tight whitespace-nowrap md:text-sm">{label}</span>
          </button>
        ))}
      </div>
      <div
        data-testid="svg-edit-options"
        className="border-border-light flex min-h-12 flex-wrap items-center gap-1.5 border-b px-2 py-1 max-md:order-1 max-md:border-t"
      >
        {options}
      </div>
      <div
        ref={hostRef}
        data-testid="svg-edit-stage"
        className="mermaid-selectable bg-surface-secondary relative min-h-0 flex-1 touch-none overflow-hidden p-2 select-none"
        data-select-mode="true"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          drag.current = null;
        }}
        dangerouslySetInnerHTML={{ __html: markup }}
      />
    </div>,
    document.body,
  );
}

export default memo(SvgEditDialog);
