import React from 'react';
import userEvent from '@testing-library/user-event';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomMenu, CustomMenuItem } from '../CustomMenu';

jest.mock('~/utils', () => ({ cn: (...values: unknown[]) => values.filter(Boolean).join(' ') }));

const labels = { trigger: 'Choices', model: 'Model' };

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

it('keeps the menu open when a greyed row is clicked, and closes on a healthy one', async () => {
  render(
    <CustomMenu trigger={<button>{labels.trigger}</button>} searchValue="" onSearch={() => {}}>
      <CustomMenuItem aria-disabled="true">Broke</CustomMenuItem>
      <CustomMenuItem>Mock</CustomMenuItem>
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
