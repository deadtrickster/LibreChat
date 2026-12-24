/*
 * D-pad focus: the nearest control in the pressed direction, inside the top layer. Distance
 * along the direction counts once, sideways offset three times, so a row or column is followed
 * before a diagonal jump. Nothing wraps.
 */

export type Dir = 'up' | 'down' | 'left' | 'right';

export type Box = { left: number; top: number; right: number; bottom: number };

export const DIRS: Record<string, Dir> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Up: 'up',
  Down: 'down',
  Left: 'left',
  Right: 'right',
};

function gap(a0: number, a1: number, b0: number, b1: number): number {
  if (b1 < a0) {
    return a0 - b1;
  }
  if (b0 > a1) {
    return b0 - a1;
  }
  return 0;
}

/** Index of the best candidate box, or -1. */
export function pick(from: Box, boxes: Box[], dir: Dir): number {
  let best = -1;
  let bestScore = Infinity;
  const fx = (from.left + from.right) / 2;
  const fy = (from.top + from.bottom) / 2;
  boxes.forEach((b, i) => {
    const bx = (b.left + b.right) / 2;
    const by = (b.top + b.bottom) / 2;
    let along: number;
    let side: number;
    if (dir === 'right') {
      if (bx <= fx + 1 || b.right <= from.right) {
        return;
      }
      along = Math.max(0, b.left - from.right);
      side = gap(from.top, from.bottom, b.top, b.bottom);
    } else if (dir === 'left') {
      if (bx >= fx - 1 || b.left >= from.left) {
        return;
      }
      along = Math.max(0, from.left - b.right);
      side = gap(from.top, from.bottom, b.top, b.bottom);
    } else if (dir === 'down') {
      if (by <= fy + 1 || b.bottom <= from.bottom) {
        return;
      }
      along = Math.max(0, b.top - from.bottom);
      side = gap(from.left, from.right, b.left, b.right);
    } else {
      if (by >= fy - 1 || b.top >= from.top) {
        return;
      }
      along = Math.max(0, from.top - b.bottom);
      side = gap(from.left, from.right, b.left, b.right);
    }
    /* Among equals, prefer the one lined up with where focus is now. */
    const centre = dir === 'left' || dir === 'right' ? Math.abs(by - fy) : Math.abs(bx - fx);
    const score = along + side * 3 + centre * 0.01;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

const FOCUSABLE = '[data-nav]:not([disabled])';

/** The layer focus may move in: the last open overlay, else the screen. */
export function activeLayer(root: HTMLElement): HTMLElement {
  const layers = root.querySelectorAll<HTMLElement>('[data-nav-layer]');
  return layers.length ? layers[layers.length - 1] : root;
}

export function focusables(layer: HTMLElement): HTMLElement[] {
  return Array.prototype.slice
    .call(layer.querySelectorAll(FOCUSABLE))
    .filter((el: HTMLElement) => el.getClientRects().length > 0);
}

/** Up/Down inside a scroll panel scroll it until its edge; true when the key was used. */
export function scrollWithin(el: HTMLElement, dir: Dir): boolean {
  if (!el.hasAttribute('data-nav-scroll') || (dir !== 'up' && dir !== 'down')) {
    return false;
  }
  const step = Math.max(40, el.clientHeight * 0.6);
  if (dir === 'down' && el.scrollTop + el.clientHeight < el.scrollHeight - 2) {
    el.scrollTop = Math.min(el.scrollTop + step, el.scrollHeight);
    return true;
  }
  if (dir === 'up' && el.scrollTop > 1) {
    el.scrollTop = Math.max(0, el.scrollTop - step);
    return true;
  }
  return false;
}

export function move(root: HTMLElement, dir: Dir): boolean {
  const layer = activeLayer(root);
  const all = focusables(layer);
  if (!all.length) {
    return false;
  }
  const current = document.activeElement as HTMLElement | null;
  if (!current || !layer.contains(current) || all.indexOf(current) < 0) {
    all[0].focus();
    return true;
  }
  if (scrollWithin(current, dir)) {
    return true;
  }
  /* A control may name its neighbour where geometry alone would be a coin toss. */
  const named = current.getAttribute(`data-nav-${dir}`);
  const target = named ? layer.querySelector<HTMLElement>(`[data-tv-id="${named}"]`) : null;
  if (target && !target.hasAttribute('disabled') && all.indexOf(target) >= 0) {
    target.focus();
    return true;
  }
  const others = all.filter((el) => el !== current);
  const i = pick(
    current.getBoundingClientRect(),
    others.map((el) => el.getBoundingClientRect()),
    dir,
  );
  if (i < 0) {
    return false;
  }
  others[i].focus();
  others[i].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}

/** Focus `[data-tv-id=id]` in the layer, else its first control. */
export function focusFirst(root: HTMLElement, id?: string | null): void {
  const layer = activeLayer(root);
  const wanted = id ? layer.querySelector<HTMLElement>(`[data-tv-id="${id}"]`) : null;
  const target = wanted && !wanted.hasAttribute('disabled') ? wanted : focusables(layer)[0];
  if (target) {
    target.focus();
  }
}
