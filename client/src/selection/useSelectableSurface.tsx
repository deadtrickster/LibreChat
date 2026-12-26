/**
 * The one place selection gestures are handled, for every type: click, shift/ctrl-click and tap
 * to select, right-click and long-press for the menu, `a` to add the selection to the prompt and
 * Esc to clear. A type supplies only `hitTest` and `describe`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { contentKey, refKey } from 'librechat-data-provider';
import type { ElementRef, SelectionEntry } from 'librechat-data-provider';
import { docKey } from './contract';
import type { Selectable, SelectableDoc } from './contract';
import type { SelectionApi } from './store';

export const LONG_PRESS_MS = 500;
const MOVE_TOLERANCE = 6;

export interface SurfaceMenu {
  x: number;
  y: number;
}

function focusComposer() {
  const input = document.querySelector<HTMLTextAreaElement>('[data-testid="text-input"]');
  input?.focus();
}

export function useSelectableSurface<D extends SelectableDoc>({
  type,
  doc,
  selection,
  enabled,
}: {
  type: Selectable<D>;
  doc: D | null;
  selection: SelectionApi;
  enabled: boolean;
}) {
  const [menu, setMenu] = useState<SurfaceMenu | null>(null);
  const down = useRef<{ x: number; y: number; touch: boolean } | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressed = useRef(false);

  const group = doc ? docKey(doc) : '';
  const mine = useMemo(
    () => selection.entries.filter((entry) => contentKey(entry.ref) === group),
    [selection.entries, group],
  );
  const selectedPaths = useMemo(
    () => new Set(mine.filter((entry) => !entry.stale).map((entry) => entry.ref.path)),
    [mine],
  );

  const entryOf = useCallback(
    (ref: ElementRef): SelectionEntry => {
      const described = type.describe(doc as D, ref, 'ids');
      return { ref, kind: described.kind, label: described.label };
    },
    [type, doc],
  );

  const hit = useCallback(
    (target: EventTarget | null) =>
      doc ? type.hitTest(doc, { target: target instanceof Element ? target : null }) : null,
    [type, doc],
  );

  const isSelected = useCallback(
    (ref: ElementRef) => mine.some((entry) => !entry.stale && refKey(entry.ref) === refKey(ref)),
    [mine],
  );

  const selectOnly = useCallback(
    (ref: ElementRef) => doc && selection.replaceIn(doc, [entryOf(ref)]),
    [doc, selection, entryOf],
  );

  const toggle = useCallback(
    (ref: ElementRef) => selection.toggle(entryOf(ref)),
    [selection, entryOf],
  );

  const clearHere = useCallback(() => {
    if (doc) {
      selection.clearIn(doc);
    }
    setMenu(null);
  }, [doc, selection]);

  const attach = useCallback(() => {
    selection.setAttached(true);
    setMenu(null);
    focusComposer();
  }, [selection]);

  const cancelPress = () => {
    if (pressTimer.current) {
      clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };

  const openMenuAt = useCallback(
    (target: EventTarget | null, x: number, y: number) => {
      const ref = hit(target);
      if (ref && !isSelected(ref)) {
        if (down.current?.touch) {
          toggle(ref);
        } else {
          selectOnly(ref);
        }
      } else if (!ref && selectedPaths.size === 0) {
        return false;
      }
      setMenu({ x, y });
      return true;
    },
    [hit, isSelected, toggle, selectOnly, selectedPaths.size],
  );

  const onPointerDown = useCallback(
    (event: React.PointerEvent) => {
      if (!enabled) {
        return;
      }
      const touch = event.pointerType === 'touch' || event.pointerType === 'pen';
      down.current = { x: event.clientX, y: event.clientY, touch };
      pressed.current = false;
      cancelPress();
      if (touch) {
        const { target, clientX, clientY } = event;
        pressTimer.current = setTimeout(() => {
          pressed.current = openMenuAt(target, clientX, clientY);
        }, LONG_PRESS_MS);
      }
    },
    [enabled, openMenuAt],
  );

  const onPointerMove = useCallback((event: React.PointerEvent) => {
    const start = down.current;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > MOVE_TOLERANCE) {
      cancelPress();
      down.current = { ...start, x: Number.NaN, y: Number.NaN };
    }
  }, []);

  const onPointerUp = useCallback(() => cancelPress(), []);

  /** A click or tap that a framed drawing reports: shift, ctrl or touch adds to the selection. */
  const pickTarget = useCallback(
    (target: EventTarget | null, { additive }: { additive: boolean }) => {
      if (!enabled || !doc) {
        return;
      }
      const ref = hit(target);
      if (!ref) {
        clearHere();
        return;
      }
      if (additive) {
        toggle(ref);
      } else if (!(selectedPaths.size === 1 && isSelected(ref))) {
        selectOnly(ref);
      }
    },
    [enabled, doc, hit, clearHere, toggle, selectOnly, selectedPaths.size, isSelected],
  );

  /** Right-click or long-press reported by a framed drawing, at page coordinates. */
  const menuAt = useCallback(
    (target: EventTarget | null, x: number, y: number, touch = false) => {
      if (!enabled) {
        return false;
      }
      down.current = { x, y, touch };
      return openMenuAt(target, x, y);
    },
    [enabled, openMenuAt],
  );

  const onClick = useCallback(
    (event: React.MouseEvent) => {
      if (!enabled || !doc) {
        return;
      }
      const start = down.current;
      /* A pan that ended here, or a long-press that already opened the menu, is not a click. */
      if (pressed.current || (start && Number.isNaN(start.x))) {
        pressed.current = false;
        return;
      }
      if ((event.target as Element | null)?.closest?.('button, a, [role="menu"]')) {
        return;
      }
      pickTarget(event.target, {
        additive: event.shiftKey || event.metaKey || event.ctrlKey || !!start?.touch,
      });
    },
    [enabled, doc, pickTarget],
  );

  const onContextMenu = useCallback(
    (event: React.MouseEvent) => {
      if (!enabled) {
        return;
      }
      cancelPress();
      if (pressed.current) {
        event.preventDefault();
        return;
      }
      let { clientX: x, clientY: y } = event;
      if (x === 0 && y === 0) {
        /* The menu key: open beside the surface, not in the page's corner. */
        const box = (event.currentTarget as Element).getBoundingClientRect();
        x = box.left + box.width / 2;
        y = box.top + box.height / 2;
      }
      if (openMenuAt(event.target, x, y)) {
        event.preventDefault();
      }
    },
    [enabled, openMenuAt],
  );

  /** Esc clears, `a` adds the selection to the prompt. True when the key was used. */
  const pressKey = useCallback(
    (key: string) => {
      if (!enabled) {
        return false;
      }
      if (key === 'Escape' && selectedPaths.size > 0) {
        clearHere();
        return true;
      }
      if ((key === 'a' || key === 'A') && selection.live.length > 0) {
        attach();
        return true;
      }
      return false;
    },
    [enabled, selectedPaths.size, clearHere, selection.live.length, attach],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.target !== event.currentTarget) {
        return;
      }
      if (pressKey(event.key)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    [pressKey],
  );

  useEffect(() => () => cancelPress(), []);

  return {
    selectedPaths,
    staleCount: mine.length - selectedPaths.size,
    menu,
    closeMenu: () => setMenu(null),
    attach,
    clearHere,
    toggle,
    entryOf,
    pickTarget,
    menuAt,
    pressKey,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onClick,
      onContextMenu,
      onKeyDown,
    },
  };
}
