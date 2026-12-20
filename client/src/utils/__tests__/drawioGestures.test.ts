import fs from 'fs';
import vm from 'vm';
import path from 'path';

/** The page's own gestures file, loaded the way the page loads it. */
const source = fs.readFileSync(
  path.resolve(__dirname, '../../../public/drawio/gestures.js'),
  'utf8',
);

type View = {
  scale: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fit: number;
  /** The page's own flag: a diagram only takes gestures once it is drawn. */
  loaded?: boolean;
};

type Gestures = {
  MIN_SCALE: number;
  MAX_SCALE: number;
  DOUBLE_TAP_MS: number;
  fit: (view: View, box: { w: number; h: number }) => View;
  zoomAt: (view: View, factor: number, cx: number, cy: number) => View;
  pan: (view: View, dx: number, dy: number) => View;
  attach: (opts: {
    stage: HTMLElement;
    box: () => { w: number; h: number };
    getView: () => View;
    isActive?: () => boolean;
    onChange?: () => void;
    onScale?: () => void;
    onWheel?: (dx: number, dy: number) => void;
  }) => { destroy: () => void };
};

function loadGestures(): Gestures {
  const sandbox: Record<string, unknown> = {};
  sandbox.globalThis = sandbox;
  /* The host's clock, so the fake timers a signal-free double-tap test needs
   * are the clock the gestures read. */
  sandbox.Date = Date;
  vm.runInNewContext(source, sandbox);
  return sandbox.DrawioGestures as Gestures;
}

const viewOf = (over: Partial<View> = {}): View => ({
  scale: 1,
  x: 0,
  y: 0,
  width: 800,
  height: 400,
  fit: 1,
  loaded: false,
  ...over,
});

function pointer(type: string, id: number, x: number, y: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId: id, clientX: x, clientY: y, pointerType: 'touch' });
  return event;
}

function wheel(deltaY: number, over: { ctrl?: boolean; x?: number; y?: number } = {}): Event {
  const event = new Event('wheel', { bubbles: true, cancelable: true });
  Object.assign(event, {
    deltaY,
    deltaX: 0,
    ctrlKey: over.ctrl === true,
    clientX: over.x ?? 0,
    clientY: over.y ?? 0,
  });
  return event;
}

function setup(view: View, box = { w: 400, h: 320 }) {
  const gestures = loadGestures();
  const stage = document.createElement('div');
  document.body.appendChild(stage);
  const calls = { change: 0, scale: 0, wheel: [] as Array<[number, number]> };
  const attached = gestures.attach({
    stage,
    box: () => box,
    getView: () => view,
    isActive: () => view.loaded === true,
    onChange: () => {
      calls.change += 1;
    },
    onScale: () => {
      calls.scale += 1;
    },
    onWheel: (dx, dy) => {
      calls.wheel.push([dx, dy]);
    },
  });
  return { gestures, stage, calls, attached };
}

describe('draw.io viewer gestures', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('fits by width, never up, and centers a small diagram', () => {
    const { gestures } = setup(viewOf());
    const wide = viewOf({ width: 1600, height: 800 });
    gestures.fit(wide, { w: 400, h: 320 });
    expect(wide.scale).toBeCloseTo(0.25);
    expect(wide.x).toBeCloseTo(0);
    expect(wide.y).toBeCloseTo(60);

    const small = viewOf({ width: 200, height: 100 });
    gestures.fit(small, { w: 400, h: 320 });
    expect(small.scale).toBe(1);
    expect(small.x).toBeCloseTo(100);
    expect(small.y).toBeCloseTo(110);
  });

  it('keeps the point under the fingers still while zooming', () => {
    const { gestures } = setup(viewOf());
    const view = viewOf({ scale: 1, x: 0, y: 0 });
    gestures.zoomAt(view, 2, 100, 50);
    expect(view.scale).toBe(2);
    expect(view.x).toBeCloseTo(-100);
    expect(view.y).toBeCloseTo(-50);
  });

  it('drags with one finger to pan', () => {
    const view = viewOf({ loaded: true, scale: 1, x: 10, y: 20 });
    const { stage, calls } = setup(view);
    stage.dispatchEvent(pointer('pointerdown', 1, 100, 100));
    stage.dispatchEvent(pointer('pointermove', 1, 130, 90));
    expect(view.x).toBeCloseTo(40);
    expect(view.y).toBeCloseTo(10);
    expect(calls.change).toBe(1);
    expect(calls.scale).toBe(1);
  });

  it('pinches with two fingers to zoom, and pans with their midpoint', () => {
    const view = viewOf({ loaded: true, scale: 1, x: 0, y: 0, width: 400, height: 400 });
    const { stage, calls } = setup(view);
    stage.dispatchEvent(pointer('pointerdown', 1, 100, 200));
    stage.dispatchEvent(pointer('pointerdown', 2, 300, 200));
    /* Fingers spread from 200 apart to 400 apart: twice the scale. */
    stage.dispatchEvent(pointer('pointermove', 1, 0, 200));
    stage.dispatchEvent(pointer('pointermove', 2, 400, 200));
    expect(view.scale).toBeCloseTo(2);
    expect(view.x).toBeCloseTo(-200);
    expect(view.y).toBeCloseTo(-200);
    expect(calls.scale).toBeGreaterThan(0);
  });

  it('moves with two fingers held the same distance apart', () => {
    const view = viewOf({ loaded: true, scale: 1, x: 0, y: 0 });
    const { stage } = setup(view);
    stage.dispatchEvent(pointer('pointerdown', 1, 100, 100));
    stage.dispatchEvent(pointer('pointerdown', 2, 200, 100));
    stage.dispatchEvent(pointer('pointermove', 1, 130, 140));
    stage.dispatchEvent(pointer('pointermove', 2, 230, 140));
    expect(view.scale).toBeCloseTo(1);
    expect(view.x).toBeCloseTo(30);
    expect(view.y).toBeCloseTo(40);
  });

  it('fits again on a double tap', () => {
    const view = viewOf({ loaded: true, scale: 4, x: -300, y: -300 });
    const { stage } = setup(view);
    stage.dispatchEvent(pointer('pointerdown', 1, 50, 50));
    stage.dispatchEvent(pointer('pointerup', 1, 50, 50));
    jest.advanceTimersByTime(80);
    /* The fit is the box (400x320) against the diagram (800x400). */
    stage.dispatchEvent(pointer('pointerdown', 2, 52, 51));
    stage.dispatchEvent(pointer('pointerup', 2, 52, 51));
    expect(view.scale).toBeCloseTo(0.5);
    expect(view.x).toBeCloseTo(0);
  });

  it('treats two slow taps, or a tap and a drag, as ordinary', () => {
    const view = viewOf({ loaded: true, scale: 4, x: -300, y: -300 });
    const { stage } = setup(view);
    stage.dispatchEvent(pointer('pointerdown', 1, 50, 50));
    stage.dispatchEvent(pointer('pointerup', 1, 50, 50));
    jest.advanceTimersByTime(400);
    stage.dispatchEvent(pointer('pointerdown', 2, 50, 50));
    stage.dispatchEvent(pointer('pointerup', 2, 50, 50));
    expect(view.scale).toBe(4);

    jest.advanceTimersByTime(400);
    stage.dispatchEvent(pointer('pointerdown', 3, 50, 50));
    stage.dispatchEvent(pointer('pointermove', 3, 90, 50));
    stage.dispatchEvent(pointer('pointerup', 3, 90, 50));
    expect(view.scale).toBe(4);
  });

  it('hands a plain wheel to the page and zooms on ctrl+wheel', () => {
    const view = viewOf({ loaded: true, scale: 1, x: 0, y: 0 });
    const { stage, calls } = setup(view);

    const plain = wheel(120);
    stage.dispatchEvent(plain);
    expect(calls.wheel).toEqual([[0, 120]]);
    expect(view.scale).toBe(1);
    expect(plain.defaultPrevented).toBe(true);

    stage.dispatchEvent(wheel(-120, { ctrl: true, x: 200, y: 160 }));
    expect(view.scale).toBeGreaterThan(1);
    expect(calls.wheel).toHaveLength(1);
  });

  it('ignores every gesture until the diagram is drawn', () => {
    const view = viewOf({ loaded: false, scale: 1, x: 0, y: 0 });
    const { stage, calls } = setup(view);
    stage.dispatchEvent(pointer('pointerdown', 1, 10, 10));
    stage.dispatchEvent(pointer('pointermove', 1, 60, 60));
    stage.dispatchEvent(wheel(-100, { ctrl: true }));
    expect(view.x).toBe(0);
    expect(view.scale).toBe(1);
    expect(calls.change).toBe(0);
    expect(calls.wheel).toHaveLength(0);
  });

  it('stops listening when destroyed', () => {
    const view = viewOf({ loaded: true, scale: 1, x: 0, y: 0 });
    const { stage, calls, attached } = setup(view);
    attached.destroy();
    stage.dispatchEvent(pointer('pointerdown', 1, 10, 10));
    stage.dispatchEvent(pointer('pointermove', 1, 60, 60));
    expect(calls.change).toBe(0);
  });
});
