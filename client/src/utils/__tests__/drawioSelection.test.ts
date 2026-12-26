import fs from 'fs';
import vm from 'vm';
import path from 'path';

/** The page's own selection script, loaded the way the page loads it. */
const source = fs.readFileSync(
  path.resolve(__dirname, '../../../public/drawio/selection.js'),
  'utf8',
);

type Posted = Record<string, unknown>;

type Api = {
  LONG_PRESS_MS: number;
  annotate: (graph: unknown) => number;
  attach: (opts: Record<string, unknown>) => {
    setMode: (on: boolean) => void;
    setSelected: (ids: string[]) => void;
    rendered: () => number;
    resetDrag: () => void;
    destroy: () => void;
  };
};

function load(): Api {
  const sandbox: Record<string, unknown> = { setTimeout, clearTimeout };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox);
  return sandbox.DrawioSelection as Api;
}

if (typeof window.PointerEvent === 'undefined') {
  class PointerEventShim extends MouseEvent {
    pointerType: string;
    pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? 'mouse';
      this.pointerId = init.pointerId ?? 1;
    }
  }
  (window as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventShim;
}

/** A drawing of two shapes and an edge, with the parts of drawio's graph the script reads. */
function setup() {
  document.body.innerHTML = '';
  const stage = document.createElement('div');
  const container = document.createElement('div');
  stage.appendChild(container);
  document.body.appendChild(stage);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  container.appendChild(svg);
  const cells: Record<string, { id: string; vertex: boolean; edge: boolean }> = {
    a: { id: 'a', vertex: true, edge: false },
    b: { id: 'b', vertex: true, edge: false },
    e: { id: 'e', vertex: false, edge: true },
    root: { id: '1', vertex: false, edge: false },
  };
  const states = new Map<
    string,
    { cell: unknown; shape: { node: Element }; text?: { node: Element } }
  >();
  for (const [key, cell] of Object.entries(cells)) {
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    shape.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'rect'));
    svg.appendChild(shape);
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    svg.appendChild(text);
    states.set(key, { cell, shape: { node: shape }, text: { node: text } });
  }
  const graph = {
    container,
    view: {
      scale: 2,
      states: {
        visit: (fn: (key: string, state: unknown) => void) => states.forEach((s, k) => fn(k, s)),
      },
      getState: (cell: { id: string }) => [...states.values()].find((s) => s.cell === cell) ?? null,
    },
    getModel: () => ({
      isVertex: (cell: { vertex: boolean }) => cell.vertex,
      isEdge: (cell: { edge: boolean }) => cell.edge,
      getCell: (id: string) => Object.values(cells).find((cell) => cell.id === id) ?? null,
    }),
    getCellAt: () => null,
  };
  const posted: Posted[] = [];
  const api = load();
  const controller = api.attach({
    stage,
    getGraph: () => graph,
    getScale: () => 0.5,
    isLoaded: () => true,
    post: (msg: Posted) => posted.push(msg),
  });
  const panned = jest.fn();
  /* The gestures' own listener: it must not see a drag of a selected shape. */
  stage.addEventListener('pointerdown', panned);
  const node = (id: string) => states.get(id)!.shape.node.firstElementChild as Element;
  return { api, controller, stage, posted, panned, node, states };
}

const pointer = (target: Element, type: string, init: PointerEventInit = {}) =>
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, ...init }),
  );

describe('the viewer selection script', () => {
  it('tags every drawn vertex and edge with its id, and nothing else', () => {
    const { controller, states } = setup();
    expect(controller.rendered()).toBe(6);
    expect(states.get('a')!.shape.node.getAttribute('data-cell-id')).toBe('a');
    expect(states.get('e')!.text!.node.getAttribute('data-cell-id')).toBe('e');
    expect(states.get('root')!.shape.node.hasAttribute('data-cell-id')).toBe(false);
  });

  it('reports nothing outside select mode', () => {
    const { controller, posted, node } = setup();
    controller.rendered();
    pointer(node('a'), 'pointerdown', { clientX: 10, clientY: 10 });
    pointer(node('a'), 'pointerup', { clientX: 10, clientY: 10 });
    expect(posted).toEqual([]);
  });

  it('reports a tap with the cell under it; shift and touch add to the selection', () => {
    const { controller, posted, node } = setup();
    controller.rendered();
    controller.setMode(true);
    pointer(node('a'), 'pointerdown', { clientX: 10, clientY: 10 });
    pointer(node('a'), 'pointerup', { clientX: 12, clientY: 11 });
    pointer(node('b'), 'pointerdown', { clientX: 50, clientY: 10, shiftKey: true });
    pointer(node('b'), 'pointerup', { clientX: 50, clientY: 10, shiftKey: true });
    pointer(node('e'), 'pointerdown', { clientX: 30, clientY: 30, pointerType: 'touch' });
    pointer(node('e'), 'pointerup', { clientX: 30, clientY: 30, pointerType: 'touch' });
    expect(posted).toEqual([
      { type: 'pick', id: 'a', additive: false, touch: false, x: 10, y: 10 },
      { type: 'pick', id: 'b', additive: true, touch: false, x: 50, y: 10 },
      { type: 'pick', id: 'e', additive: true, touch: true, x: 30, y: 30 },
    ]);
  });

  it('lets a drag over an unselected cell pan, and reports no tap for it', () => {
    const { controller, posted, panned, node } = setup();
    controller.rendered();
    controller.setMode(true);
    pointer(node('a'), 'pointerdown', { clientX: 10, clientY: 10 });
    pointer(node('a'), 'pointermove', { clientX: 60, clientY: 10 });
    pointer(node('a'), 'pointerup', { clientX: 60, clientY: 10 });
    expect(panned).toHaveBeenCalledTimes(1);
    expect(posted).toEqual([]);
  });

  it('drags the selected shapes instead of panning, and reports the move in diagram units', () => {
    const { controller, posted, panned, node, states } = setup();
    controller.rendered();
    controller.setMode(true);
    controller.setSelected(['a', 'b', 'e']);
    pointer(node('a'), 'pointerdown', { clientX: 10, clientY: 10 });
    pointer(node('a'), 'pointermove', { clientX: 30, clientY: 20 });
    /* The ghost is drawn at the page's zoom: 20 css px at 0.5 is 40 drawing px. */
    expect(states.get('b')!.shape.node.getAttribute('transform')).toBe('translate(40,20)');
    expect(states.get('e')!.shape.node.hasAttribute('transform')).toBe(false);
    pointer(node('a'), 'pointerup', { clientX: 30, clientY: 20 });
    expect(panned).not.toHaveBeenCalled();
    /* ...and in the model at its own scale 2: 20 / (0.5 * 2) = 20. */
    expect(posted).toEqual([{ type: 'drag', ids: ['a', 'b'], dx: 20, dy: 10 }]);
    controller.resetDrag();
    expect(states.get('b')!.shape.node.hasAttribute('transform')).toBe(false);
  });

  it('outlines the selected cells and marks their drawing', () => {
    const { controller, states } = setup();
    controller.rendered();
    controller.setSelected(['a']);
    expect(document.querySelectorAll('[data-sel-outline]').length).toBe(1);
    expect(states.get('a')!.shape.node.hasAttribute('data-sel-on')).toBe(true);
    controller.setSelected([]);
    expect(document.querySelectorAll('[data-sel-outline]').length).toBe(0);
    expect(states.get('a')!.shape.node.hasAttribute('data-sel-on')).toBe(false);
  });

  it('opens the menu on a long press and on a right-click', () => {
    jest.useFakeTimers();
    try {
      const { api, controller, posted, node } = setup();
      controller.rendered();
      controller.setMode(true);
      pointer(node('b'), 'pointerdown', { clientX: 40, clientY: 40, pointerType: 'touch' });
      jest.advanceTimersByTime(api.LONG_PRESS_MS + 10);
      pointer(node('b'), 'pointerup', { clientX: 40, clientY: 40, pointerType: 'touch' });
      const menu = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 5,
        clientY: 6,
      });
      node('a').dispatchEvent(menu);
      expect(menu.defaultPrevented).toBe(true);
      expect(posted).toEqual([
        { type: 'context', id: 'b', x: 40, y: 40, touch: true },
        { type: 'context', id: 'a', x: 5, y: 6, touch: false },
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('hands Esc and `a` to the host in select mode', () => {
    const { controller, posted } = setup();
    controller.setMode(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    controller.setMode(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(posted).toEqual([
      { type: 'key', key: 'Escape' },
      { type: 'key', key: 'a' },
    ]);
  });
});
