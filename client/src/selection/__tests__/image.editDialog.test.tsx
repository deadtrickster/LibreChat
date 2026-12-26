/**
 * The edit toolbar dialog: every tool is named in words (a phone shows the caption, not only an
 * icon), rotate and crop change the picture, undo and redo walk the ops, recolour runs on a tap,
 * and Save hands the result and the ops to the caller.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ImageEditDialog from '../image/edit/ImageEditDialog';
import { SUNSET, sunsetPixels } from '../testkit/imageFixtures';

jest.mock('~/hooks/useLocalize', () => () => (key: string) => key);

const { w, h } = SUNSET;

beforeAll(() => {
  if (typeof window.PointerEvent === 'undefined') {
    class PointerEventShim extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    }
    (window as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventShim;
  }
});

beforeEach(() => {
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(w);
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(h);
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: w,
    height: h,
    right: w,
    bottom: h,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
});

afterAll(() => jest.restoreAllMocks());

function setup() {
  const onSave = jest.fn(async () => undefined);
  const onClose = jest.fn();
  render(
    <ImageEditDialog
      name="sunset"
      pixels={{ w, h, rgba: sunsetPixels() }}
      version={1}
      onSave={onSave}
      onClose={onClose}
      text={(tw, th) => new Uint8ClampedArray(tw * th)}
    />,
  );
  const stage = screen.getByTestId('image-edit-stage');
  const at = (x: number, y: number) => ({ clientX: x, clientY: y, pointerId: 1, button: 0 });
  const drag = (a: [number, number], b: [number, number]) => {
    fireEvent.pointerDown(stage, at(...a));
    fireEvent.pointerMove(stage, at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2));
    fireEvent.pointerMove(stage, at(...b));
    fireEvent.pointerUp(stage, at(...b));
  };
  const tap = (x: number, y: number) => {
    fireEvent.pointerDown(stage, at(x, y));
    fireEvent.pointerUp(stage, at(x, y));
  };
  const box = () => screen.getByTestId('image-edit-box');
  return { onSave, onClose, drag, tap, box };
}

test('names every tool in words, not only with an icon', () => {
  setup();
  for (const tool of [
    'crop',
    'rotate',
    'resize',
    'adjust',
    'recolour',
    'pen',
    'arrow',
    'box',
    'text',
    'eraser',
  ]) {
    const button = screen.getByTestId(`image-edit-tool-${tool}`);
    expect(button).toHaveTextContent(`com_ui_image_edit_${tool}`);
  }
  expect(screen.getByTestId('image-edit-save')).toBeDisabled();
});

test('rotate, undo, redo, then Save hands over the rotated picture and its ops', async () => {
  const { onSave, box } = setup();
  fireEvent.click(screen.getByTestId('image-edit-tool-rotate'));
  fireEvent.click(screen.getByTestId('image-edit-right'));
  expect(box()).toHaveAttribute('data-w', String(h));
  fireEvent.click(screen.getByTestId('image-edit-undo'));
  expect(box()).toHaveAttribute('data-w', String(w));
  fireEvent.click(screen.getByTestId('image-edit-redo'));
  expect(box()).toHaveAttribute('data-w', String(h));
  await act(async () => {
    fireEvent.click(screen.getByTestId('image-edit-save'));
  });
  expect(onSave).toHaveBeenCalledTimes(1);
  const [raster, ops] = onSave.mock.calls[0] as unknown as [{ w: number; h: number }, unknown[]];
  expect([raster.w, raster.h]).toEqual([h, w]);
  expect(ops).toEqual([{ op: 'rotate', turns: 1 }]);
});

test('a dragged crop box is applied only on Apply', () => {
  const { drag, box } = setup();
  drag([10, 20], [110, 80]);
  expect(screen.getByTestId('image-edit-crop-box')).toBeInTheDocument();
  expect(box()).toHaveAttribute('data-w', String(w));
  fireEvent.click(screen.getByTestId('image-edit-crop-apply'));
  expect(box()).toHaveAttribute('data-w', '100');
  expect(box()).toHaveAttribute('data-h', '60');
});

test('recolour: a tap picks the area, Apply makes it an op, and Save carries it', async () => {
  const { tap, onSave } = setup();
  fireEvent.click(screen.getByTestId('image-edit-tool-recolour'));
  expect(screen.getByTestId('image-edit-recolour-apply')).toBeDisabled();
  tap(10, 10);
  expect(screen.getByTestId('image-edit-recolour-hint')).toHaveTextContent(
    'com_ui_image_edit_recolour_ready',
  );
  fireEvent.click(screen.getByTestId('image-edit-swatch-8e4ec6'));
  fireEvent.click(screen.getByTestId('image-edit-recolour-apply'));
  await act(async () => {
    fireEvent.click(screen.getByTestId('image-edit-save'));
  });
  const [raster, ops] = onSave.mock.calls[0] as unknown as [
    { rgba: Uint8ClampedArray },
    { op: string; target: number[] }[],
  ];
  expect(ops[0]).toMatchObject({ op: 'recolour', target: [0x8e, 0x4e, 0xc6], lightness: 'keep' });
  /* The sky changed, the hill did not. */
  const sky = (50 * w + 100) * 4;
  const hill = (170 * w + 100) * 4;
  expect(raster.rgba[sky + 1]).not.toBe(sunsetPixels()[sky + 1]);
  expect(raster.rgba[hill + 1]).toBe(sunsetPixels()[hill + 1]);
});

test('a pen stroke becomes an op, and a failed save says so and keeps the edits', async () => {
  const { drag, onSave } = setup();
  onSave.mockRejectedValueOnce(new Error('409'));
  fireEvent.click(screen.getByTestId('image-edit-tool-pen'));
  drag([20, 20], [120, 60]);
  await act(async () => {
    fireEvent.click(screen.getByTestId('image-edit-save'));
  });
  expect(screen.getByTestId('image-edit-failed')).toBeInTheDocument();
  expect(screen.getByTestId('image-edit-undo')).toBeEnabled();
});

test('Escape closes', () => {
  const { onClose } = setup();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(onClose).toHaveBeenCalled();
});

test('Escape or Close with unsaved edits asks first; Keep editing stays, Discard closes', () => {
  const { onClose } = setup();
  fireEvent.click(screen.getByTestId('image-edit-tool-rotate'));
  fireEvent.click(screen.getByTestId('image-edit-right'));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByTestId('image-edit-discard')).toBeInTheDocument();
  expect(screen.getByTestId('image-edit-discard-keep')).toHaveFocus();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByTestId('image-edit-discard')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('image-edit-close'));
  expect(screen.getByTestId('image-edit-discard')).toBeInTheDocument();
  fireEvent.click(screen.getByTestId('image-edit-discard-keep'));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('image-edit-close'));
  fireEvent.click(screen.getByTestId('image-edit-discard-confirm'));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('another tool with an unapplied adjust asks first; Discard switches, Keep editing stays', () => {
  const { onClose } = setup();
  fireEvent.click(screen.getByTestId('image-edit-tool-adjust'));
  fireEvent.change(screen.getByTestId('image-edit-brightness'), { target: { value: '40' } });
  fireEvent.click(screen.getByTestId('image-edit-tool-pen'));
  expect(screen.getByTestId('image-edit-discard')).toHaveTextContent(
    'com_ui_image_edit_discard_draft_info',
  );
  fireEvent.click(screen.getByTestId('image-edit-discard-keep'));
  expect(screen.getByTestId('image-edit-tool-adjust')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByTestId('image-edit-brightness')).toHaveValue('40');
  fireEvent.click(screen.getByTestId('image-edit-tool-pen'));
  fireEvent.click(screen.getByTestId('image-edit-discard-confirm'));
  expect(screen.getByTestId('image-edit-tool-pen')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByTestId('image-edit-discard')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});

test('a tool switch with nothing pending does not ask', () => {
  setup();
  fireEvent.click(screen.getByTestId('image-edit-tool-adjust'));
  fireEvent.click(screen.getByTestId('image-edit-tool-pen'));
  expect(screen.queryByTestId('image-edit-discard')).toBeNull();
  expect(screen.getByTestId('image-edit-tool-pen')).toHaveAttribute('aria-pressed', 'true');
});
