import React from 'react';
import userEvent from '@testing-library/user-event';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomMenu, CustomMenuItem } from '../CustomMenu';

jest.mock('~/utils', () => ({ cn: (...values: unknown[]) => values.filter(Boolean).join(' ') }));

const labels = { trigger: 'Choices', model: 'Model', broke: 'Broke', mock: 'Mock' };

it.each(['pointer', 'keyboard'])('reports menu opening by %s and closing', async (interaction) => {
  const onOpenChange = jest.fn();
  render(
    <CustomMenu trigger={<button>{labels.trigger}</button>} onOpenChange={onOpenChange}>
      <CustomMenuItem>{labels.model}</CustomMenuItem>
    </CustomMenu>,
  );
  expect(onOpenChange).not.toHaveBeenCalled();
  const trigger = screen.getByRole('button', { name: 'Choices' });
  if (interaction === 'keyboard') {
    trigger.focus();
    await userEvent.keyboard('{Enter}');
  } else {
    await userEvent.click(trigger);
  }
  const menu = await screen.findByRole('menu');
  expect(onOpenChange).toHaveBeenLastCalledWith(true);
  fireEvent.keyDown(menu, { key: 'Escape', code: 'Escape' });
  await waitFor(() => expect(onOpenChange).toHaveBeenLastCalledWith(false));
});

it('keeps a greyed row within the pointer, so a press cannot reach the list behind it', async () => {
  render(
    <CustomMenu trigger={<button>{labels.trigger}</button>} searchValue="" onSearch={() => {}}>
      <CustomMenuItem aria-disabled="true">{labels.broke}</CustomMenuItem>
    </CustomMenu>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Choices' }));
  const broke = await screen.findByRole('option', { name: 'Broke' });

  // A browser routes a press to the element under the cursor: a row with pointer-events removed
  // hands the press to the listbox behind it, and that press blurs the combobox and dismisses
  // the picker. fireEvent cannot see this, because jsdom does no hit-testing.
  expect(broke).not.toHaveStyle({ pointerEvents: 'none' });
});

it('keeps the menu open when a greyed row is clicked, and closes on a healthy one', async () => {
  render(
    <CustomMenu trigger={<button>{labels.trigger}</button>} searchValue="" onSearch={() => {}}>
      <CustomMenuItem aria-disabled="true">{labels.broke}</CustomMenuItem>
      <CustomMenuItem>{labels.mock}</CustomMenuItem>
    </CustomMenu>,
  );
  await userEvent.click(screen.getByRole('button', { name: 'Choices' }));
  const broke = await screen.findByRole('option', { name: 'Broke' });
  expect(broke).toHaveAttribute('aria-disabled', 'true');

  // A pointer press on the greyed row does nothing, and leaves the other rows there.
  fireEvent.click(broke);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getByRole('option', { name: 'Mock' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('option', { name: 'Mock' }));
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
});
