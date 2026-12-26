/**
 * The smart wand: the local fill lands at once and the segmenter's object mask replaces it; shift
 * or Minus taps are negative points on the same object; a tap off the object starts another one;
 * a segmenter that fails or stalls leaves the local fill with a note.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ImageSelectEditor from '../image/ImageSelectEditor';
import type { Mask } from '../image/mask';
import { countSet, rectMask } from '../image/mask';
import type { SegmentAnswer, SegmentPoint, Segmenter } from '../image/segment';
import { CAR, STREET, streetPixels } from '../testkit/imageFixtures';

jest.mock('~/hooks/useLocalize', () => () => (key: string) => key);

const { w, h } = STREET;
const SCALE = 2;

beforeAll(() => {
  if (typeof window.PointerEvent === 'undefined') {
    class PointerEventShim extends MouseEvent {
      pointerId: number;
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.pointerType = init.pointerType ?? 'mouse';
      }
    }
    (window as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventShim;
  }
});

beforeEach(() => {
  localStorage.clear();
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(w * SCALE);
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(h * SCALE);
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: w * SCALE,
    height: h * SCALE,
    right: w * SCALE,
    bottom: h * SCALE,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
});

afterAll(() => jest.restoreAllMocks());

/** The car with the road strip under it: what a segmenter that knows "car" would answer. */
const CAR_AND_SHADOW = rectMask(w, h, [CAR[0], CAR[1], CAR[2], CAR[3] + 4]);

interface Call {
  points: SegmentPoint[];
  progress: (text: string) => void;
  signal: AbortSignal;
  resolve: (answer: SegmentAnswer) => void;
  reject: (error: Error) => void;
}

function fakeSegmenter() {
  const calls: Call[] = [];
  const segmenter: Segmenter = (points, progress, signal) =>
    new Promise<SegmentAnswer>((resolve, reject) => {
      calls.push({ points, progress, signal, resolve, reject });
      signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  return { segmenter, calls };
}

const answer = (mask: Mask): SegmentAnswer => ({ mask, areaPct: 1, ms: 300, cold: false });

function setup(segmenter: Segmenter | null) {
  const onCommit = jest.fn();
  render(
    <ImageSelectEditor
      name="street"
      src="/images/street.png"
      pixels={{ w, h, rgba: streetPixels() }}
      initial={null}
      label="region 5%"
      onCommit={onCommit}
      onAttach={jest.fn()}
      onClose={jest.fn()}
      segmenter={segmenter}
    />,
  );
  const stage = screen.getByTestId('image-select-stage');
  const tap = (x: number, y: number, shiftKey = false) => {
    const init = { clientX: x * SCALE, clientY: y * SCALE, pointerId: 1, button: 0, shiftKey };
    fireEvent.pointerDown(stage, init);
    fireEvent.pointerUp(stage, init);
  };
  const lastMask = (): Mask => onCommit.mock.calls[onCommit.mock.calls.length - 1][0];
  fireEvent.click(screen.getByTestId('image-tool-wand'));
  return { tap, onCommit, lastMask };
}

const carTap: [number, number] = [CAR[0] + 10, CAR[1] + 5];

it('shows the local fill at once, then the object mask in its place', async () => {
  const { segmenter, calls } = fakeSegmenter();
  const { tap, onCommit, lastMask } = setup(segmenter);
  tap(...carTap);
  expect(onCommit).toHaveBeenCalledTimes(1);
  expect(countSet(lastMask())).toBe(CAR[2] * CAR[3]);
  expect(calls).toHaveLength(1);
  expect(calls[0].points).toEqual([{ x: carTap[0], y: carTap[1], positive: true }]);
  expect(screen.getByTestId('image-smart-note')).toHaveTextContent('com_ui_image_smart_working');
  act(() => calls[0].progress('loading the segmenter on GPU'));
  expect(screen.getByTestId('image-smart-note')).toHaveTextContent('com_ui_image_smart_warming');
  expect(screen.getByTestId('image-smart-note')).not.toHaveTextContent('GPU');
  await act(async () => calls[0].resolve(answer(CAR_AND_SHADOW)));
  expect(onCommit).toHaveBeenCalledTimes(2);
  expect(onCommit.mock.calls[1][1]).toBe('wand');
  expect(countSet(lastMask())).toBe(countSet(CAR_AND_SHADOW));
  expect(screen.queryByTestId('image-smart-note')).toBeNull();
});

it('turns shift and Minus taps into negative points on the same object', async () => {
  const { segmenter, calls } = fakeSegmenter();
  const { tap, lastMask } = setup(segmenter);
  tap(...carTap);
  await act(async () => calls[0].resolve(answer(CAR_AND_SHADOW)));
  tap(CAR[0] + 10, CAR[1] + CAR[3] + 2, true);
  expect(calls[1].points).toEqual([
    { x: carTap[0], y: carTap[1], positive: true },
    { x: CAR[0] + 10, y: CAR[1] + CAR[3] + 2, positive: false },
  ]);
  const carOnly = rectMask(w, h, CAR);
  await act(async () => calls[1].resolve(answer(carOnly)));
  expect(countSet(lastMask())).toBe(CAR[2] * CAR[3]);

  fireEvent.click(screen.getByTestId('image-mode-subtract'));
  tap(CAR[0] + 30, CAR[1] + 10);
  expect(calls[2].points.map((p) => p.positive)).toEqual([true, false, false]);
});

it('starts a new object for a tap off the current one, added to the selection', async () => {
  const { segmenter, calls } = fakeSegmenter();
  const { tap, lastMask } = setup(segmenter);
  tap(...carTap);
  await act(async () => calls[0].resolve(answer(rectMask(w, h, CAR))));
  tap(100, 10);
  expect(calls[1].points).toEqual([{ x: 100, y: 10, positive: true }]);
  const sky = rectMask(w, h, [0, 0, w, 20]);
  await act(async () => calls[1].resolve(answer(sky)));
  expect(countSet(lastMask())).toBe(CAR[2] * CAR[3] + w * 20);
});

it('a negative tap with no object is a local subtract only', () => {
  const { segmenter, calls } = fakeSegmenter();
  const { tap } = setup(segmenter);
  fireEvent.click(screen.getByTestId('image-mode-subtract'));
  tap(...carTap);
  expect(calls).toHaveLength(0);
});

it('keeps the local fill with a note when the segmenter is unavailable', async () => {
  const { segmenter, calls } = fakeSegmenter();
  const { tap, onCommit, lastMask } = setup(segmenter);
  tap(...carTap);
  await act(async () => calls[0].reject(new Error('503')));
  expect(onCommit).toHaveBeenCalledTimes(1);
  expect(countSet(lastMask())).toBe(CAR[2] * CAR[3]);
  expect(screen.getByTestId('image-smart-note')).toHaveTextContent(
    'com_ui_image_smart_unavailable',
  );
  expect(screen.getByTestId('image-smart-note')).toHaveAttribute('data-tone', 'warn');
});

it('drops a stalled answer and says so', async () => {
  jest.useFakeTimers();
  try {
    const { segmenter, calls } = fakeSegmenter();
    const { tap, onCommit } = setup(segmenter);
    tap(...carTap);
    await act(async () => {
      jest.advanceTimersByTime(8100);
    });
    expect(calls[0].signal.aborted).toBe(true);
    expect(screen.getByTestId('image-smart-note')).toHaveTextContent('com_ui_image_smart_slow');
    expect(onCommit).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it('waits past the slow mark while the segmenter reports progress', async () => {
  jest.useFakeTimers();
  try {
    const { segmenter, calls } = fakeSegmenter();
    const { tap, onCommit } = setup(segmenter);
    tap(...carTap);
    act(() => calls[0].progress('freeing the GPU: unloading the image models'));
    await act(async () => {
      jest.advanceTimersByTime(20_000);
    });
    expect(calls[0].signal.aborted).toBe(false);
    await act(async () => calls[0].resolve(answer(CAR_AND_SHADOW)));
    expect(onCommit).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});

it('ignores an answer a newer tap replaced', async () => {
  const { segmenter, calls } = fakeSegmenter();
  const { tap, lastMask } = setup(segmenter);
  tap(...carTap);
  tap(100, 10);
  expect(calls[0].signal.aborted).toBe(true);
  const sky = rectMask(w, h, [0, 0, w, 20]);
  await act(async () => calls[1].resolve(answer(sky)));
  expect(countSet(lastMask())).toBe(CAR[2] * CAR[3] + w * 20);
});

it('a drawn shape ends the smart object, so a late answer does not undo it', async () => {
  const { segmenter, calls } = fakeSegmenter();
  const { tap, lastMask } = setup(segmenter);
  tap(...carTap);
  fireEvent.click(screen.getByTestId('image-tool-rect'));
  const stage = screen.getByTestId('image-select-stage');
  const at = (x: number, y: number) => ({
    clientX: x * SCALE,
    clientY: y * SCALE,
    pointerId: 1,
    button: 0,
  });
  fireEvent.pointerDown(stage, at(150, 80));
  fireEvent.pointerMove(stage, at(170, 100));
  fireEvent.pointerUp(stage, at(170, 100));
  expect(calls[0].signal.aborted).toBe(true);
  await act(async () => calls[0].resolve(answer(CAR_AND_SHADOW)));
  expect(countSet(lastMask())).toBe(CAR[2] * CAR[3] + 20 * 20);
});

it('turns smart off and on, and remembers it', () => {
  const { segmenter, calls } = fakeSegmenter();
  const { tap } = setup(segmenter);
  const toggle = screen.getByTestId('image-wand-smart');
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(localStorage.getItem('imageWandSmart')).toBe('0');
  tap(...carTap);
  expect(calls).toHaveLength(0);
});

it('has no smart toggle without a segmenter', () => {
  setup(null);
  expect(screen.queryByTestId('image-wand-smart')).toBeNull();
});
