/**
 * The SVG editor: a tap picks an element, Bigger and Fill change it with the type's own edits,
 * a text element's words can be changed, Delete removes, Undo steps back, and Save hands over
 * the new source with a short account of the edits.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import SvgEditDialog from '../SvgEditDialog';

jest.mock('~/hooks/useLocalize', () => () => (key: string) => key);

const LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><title>Shop logo</title>' +
  '<rect id="bg" width="100" height="50" fill="#eee"/><text id="name" x="10" y="30">Alex</text></svg>';

function setup() {
  const onSave = jest.fn(async () => undefined);
  render(
    <SvgEditDialog
      name="Shop logo"
      source={LOGO}
      version={1}
      onSave={onSave}
      onClose={jest.fn()}
    />,
  );
  const pick = (path: string) => {
    const el = document.querySelector(`[data-sel-path="${path}"]`)!;
    fireEvent.pointerDown(el, { clientX: 5, clientY: 5, pointerId: 1 });
    fireEvent.pointerUp(el, { clientX: 5, clientY: 5, pointerId: 1 });
  };
  return { onSave, pick };
}

test('nothing is editable until an element is picked; every tool says its name', () => {
  setup();
  for (const id of ['bigger', 'smaller', 'fill', 'stroke', 'text', 'delete']) {
    expect(screen.getByTestId(`svg-edit-${id}`)).toBeDisabled();
  }
  expect(screen.getByTestId('svg-edit-bigger')).toHaveTextContent('com_ui_svg_bigger');
  expect(screen.getByTestId('svg-edit-save')).toBeDisabled();
});

test('bigger, fill, words, then Save gives the new source and the account', async () => {
  const { onSave, pick } = setup();
  pick('node/bg');
  expect(screen.getByTestId('svg-edit-hint')).toHaveTextContent('bg');
  fireEvent.click(screen.getByTestId('svg-edit-bigger'));
  fireEvent.click(screen.getByTestId('svg-edit-fill'));
  fireEvent.click(screen.getByTestId('svg-edit-swatch-0090ff'));
  pick('label/name');
  fireEvent.change(screen.getByTestId('svg-edit-words'), { target: { value: 'Sam' } });
  fireEvent.click(screen.getByTestId('svg-edit-words-apply'));
  await act(async () => {
    fireEvent.click(screen.getByTestId('svg-edit-save'));
  });
  const [source, summary] = onSave.mock.calls[0] as unknown as [string, string];
  expect(summary).toBe('resize, fill, text');
  expect(source).toContain('width="120"');
  expect(source).toContain('fill="#0090ff"');
  expect(source).toContain('>Sam</text>');
});

test('delete removes the element, and undo brings it back', () => {
  const { pick } = setup();
  pick('node/bg');
  fireEvent.click(screen.getByTestId('svg-edit-delete'));
  expect(document.querySelector('[data-sel-path="node/bg"]')).toBeNull();
  fireEvent.click(screen.getByTestId('svg-edit-undo'));
  expect(document.querySelector('[data-sel-path="node/bg"]')).not.toBeNull();
});
