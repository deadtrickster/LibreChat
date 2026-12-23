/**
 * The image selection editor's gestures (S4, S5): a dragged rect and a lasso become regions, a
 * wand tap fills, the slider re-runs the last tap, subtract takes pixels out, two fingers zoom
 * without selecting anything, and Escape closes.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ImageSelectEditor from '../image/ImageSelectEditor';
import type { Mask } from '../image/mask';
import { countSet } from '../image/mask';
import { SKY_ROWS, STREET, streetPixels, TREE } from '../testkit/imageFixtures';

jest.mock('~/hooks/useLocalize', () => () => (key: string) => key);

const { w, h } = STREET;
/* The stage is 400x240 on screen: the 200x120 street at twice its size. */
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

/* The jest config resets mocks before each test, so the layout is stubbed per test. */
beforeEach(() => {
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

function setup() {
  const onCommit = jest.fn();
  const onClose = jest.fn();
  const onAttach = jest.fn();
  render(
    <ImageSelectEditor
      name="street"
      src="/images/street.png"
      pixels={{ w, h, rgba: streetPixels() }}
      initial={null}
      label="region 5%"
      onCommit={onCommit}
      onAttach={onAttach}
      onClose={onClose}
    />,
  );
  const stage = screen.getByTestId('image-select-stage');
  /** A pointer at a point of the picture, in its own pixels. */
  const at = (x: number, y: number, pointerId = 1, pointerType = 'mouse') => ({
    clientX: x * SCALE,
    clientY: y * SCALE,
    pointerId,
    pointerType,
    button: 0,
  });
  const drag = (points: [number, number][], pointerType = 'mouse') => {
    fireEvent.pointerDown(stage, at(...points[0], 1, pointerType));
    for (const point of points.slice(1)) {
      fireEvent.pointerMove(stage, at(...point, 1, pointerType));
    }
    fireEvent.pointerUp(stage, at(...points[points.length - 1], 1, pointerType));
  };
  const lastMask = (): Mask => onCommit.mock.calls[onCommit.mock.calls.length - 1][0];
  return { stage, at, drag, onCommit, onClose, onAttach, lastMask };
}

it('turns a dragged rectangle into a region with its exact box', () => {
  const { drag, onCommit, lastMask } = setup();
  fireEvent.click(screen.getByTestId('image-tool-rect'));
  drag([
    [10, 20],
    [40, 35],
    [60, 50],
  ]);
  expect(onCommit).toHaveBeenCalledTimes(1);
  expect(onCommit.mock.calls[0][1]).toBe('rect');
  expect(onCommit.mock.calls[0][2]).toEqual({ kind: 'rect', box: [10, 20, 50, 30] });
  expect(countSet(lastMask())).toBe(1500);
});

it('closes a one-finger lasso into a region', () => {
  const { drag, onCommit, lastMask } = setup();
  expect(screen.getByTestId('image-tool-lasso')).toHaveAttribute('aria-pressed', 'true');
  drag(
    [
      [20, 20],
      [80, 20],
      [80, 60],
      [20, 60],
    ],
    'touch',
  );
  expect(onCommit).toHaveBeenCalledTimes(1);
  expect(onCommit.mock.calls[0][1]).toBe('lasso');
  expect(onCommit.mock.calls[0][2]).toBeNull();
  expect(countSet(lastMask())).toBe(60 * 40);
});

it('fills the sky with a wand tap, and the slider re-runs that tap', () => {
  jest.useFakeTimers();
  try {
    const { stage, at, onCommit, lastMask } = setup();
    fireEvent.click(screen.getByTestId('image-tool-wand'));
    fireEvent.pointerDown(stage, at(100, 10, 1, 'touch'));
    fireEvent.pointerUp(stage, at(100, 10, 1, 'touch'));
    expect(onCommit.mock.calls[0][1]).toBe('wand');
    const sky = w * SKY_ROWS - TREE[2] * (SKY_ROWS - TREE[1]);
    expect(countSet(lastMask())).toBe(sky);
    fireEvent.change(screen.getByTestId('image-tolerance'), { target: { value: '128' } });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(onCommit).toHaveBeenCalledTimes(2);
    expect(countSet(lastMask())).toBeGreaterThan(sky);
    fireEvent.change(screen.getByTestId('image-tolerance'), { target: { value: '32' } });
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(countSet(lastMask())).toBe(sky);
  } finally {
    jest.useRealTimers();
  }
});

it('subtracts a shape from the region, and a press that moves is no wand tap', () => {
  const { stage, at, drag, onCommit, lastMask } = setup();
  fireEvent.click(screen.getByTestId('image-tool-rect'));
  drag([
    [0, 0],
    [100, 100],
  ]);
  fireEvent.click(screen.getByTestId('image-mode-subtract'));
  drag([
    [0, 0],
    [50, 100],
  ]);
  expect(countSet(lastMask())).toBe(50 * 100);
  /* The second shape changes a region that already existed: no exact box for it. */
  expect(onCommit.mock.calls[1][2]).toBeNull();
  fireEvent.click(screen.getByTestId('image-tool-wand'));
  fireEvent.pointerDown(stage, at(100, 10));
  fireEvent.pointerMove(stage, at(120, 30));
  fireEvent.pointerUp(stage, at(120, 30));
  expect(onCommit).toHaveBeenCalledTimes(2);
});

it('zooms with two fingers and selects nothing', () => {
  const { stage, at, onCommit } = setup();
  fireEvent.pointerDown(stage, at(80, 60, 1, 'touch'));
  fireEvent.pointerDown(stage, at(120, 60, 2, 'touch'));
  fireEvent.pointerMove(stage, at(60, 60, 1, 'touch'));
  fireEvent.pointerMove(stage, at(140, 60, 2, 'touch'));
  fireEvent.pointerUp(stage, at(60, 60, 1, 'touch'));
  fireEvent.pointerUp(stage, at(140, 60, 2, 'touch'));
  expect(screen.getByTestId('image-select-box').style.transform).toMatch(/scale\(2\)/);
  expect(onCommit).not.toHaveBeenCalled();
});

it('closes on Escape and on Done, and attaches from its button', () => {
  const { drag, onClose, onAttach } = setup();
  expect(screen.getByTestId('image-select-attach')).toBeDisabled();
  fireEvent.click(screen.getByTestId('image-tool-rect'));
  drag([
    [10, 10],
    [30, 30],
  ]);
  fireEvent.click(screen.getByTestId('image-select-attach'));
  expect(onAttach).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.click(screen.getByTestId('image-select-done'));
  expect(onClose).toHaveBeenCalledTimes(2);
});
