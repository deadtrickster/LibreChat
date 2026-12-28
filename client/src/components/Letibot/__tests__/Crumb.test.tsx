import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getDefaultStore } from 'jotai';

const mockSetSidebarOpen = jest.fn();
jest.mock('~/hooks/Nav/useSidebarToggle', () => () => ({
  setSidebarOpen: mockSetSidebarOpen,
  toggleSidebar: jest.fn(),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, args?: Record<string, string>) =>
    args ? `${key}:${Object.values(args).join(',')}` : key,
}));

import ProjectCrumb from '../Projects/Crumb';
import { letibotOpenProjectAtom } from '../Projects/state';
import { activePanelAtom } from '~/Providers/ActivePanelContext';

function renderCrumb(iconOnly = false) {
  return render(
    <MemoryRouter initialEntries={['/c/abc']}>
      <ProjectCrumb name="notes" iconOnly={iconOnly} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockSetSidebarOpen.mockClear();
  getDefaultStore().set(letibotOpenProjectAtom, null);
});

test("the project crumb opens that project's page in the Projects panel", () => {
  renderCrumb();
  const link = screen.getByRole('link', { name: 'com_ui_letibot_project_open:notes' });
  expect(link).toHaveTextContent('notes');
  /* A real link: a new tab still lands on the Projects panel through its deep link. */
  expect(link).toHaveAttribute('href', '/c/abc?panel=letibot-projects');
  fireEvent.click(link);
  const store = getDefaultStore();
  expect(store.get(letibotOpenProjectAtom)).toBe('notes');
  expect(store.get(activePanelAtom)).toBe('letibot-projects');
  expect(mockSetSidebarOpen).toHaveBeenCalledWith(true);
});

test('a modified click is left to the browser', () => {
  renderCrumb();
  fireEvent.click(screen.getByRole('link'), { ctrlKey: true });
  expect(getDefaultStore().get(letibotOpenProjectAtom)).toBeNull();
  expect(mockSetSidebarOpen).not.toHaveBeenCalled();
});

test('under width pressure the crumb is an icon with the same name and a 40px touch target', () => {
  renderCrumb(true);
  const link = screen.getByRole('link', { name: 'com_ui_letibot_project_open:notes' });
  expect(link).not.toHaveTextContent('notes');
  expect(link.querySelector('svg')).not.toBeNull();
  expect(link.className).toContain('[@media(pointer:coarse)]:min-w-10');
  expect(link.className).toContain('[@media(pointer:coarse)]:h-10');
});
