import { fireEvent, render, screen } from '@testing-library/react';
import { Provider, createStore } from 'jotai';
import type { LetibotProject } from '~/data-provider/Letibot/projects';

let mockAnswer: { isSuccess: boolean; data?: { projects: Partial<LetibotProject>[] } };
jest.mock('~/data-provider/Letibot/projects', () => ({
  useLetibotProjectsQuery: () => mockAnswer,
}));
jest.mock('~/hooks/Letibot/useLetibotEndpoint', () => ({
  __esModule: true,
  default: () => 'letibot',
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, vars?: { count?: number }) =>
    vars?.count != null ? `${key}:${vars.count}` : key,
}));

import { activePanelAtom } from '~/Providers/ActivePanelContext';
import { letibotOpenProjectAtom } from '../state';
import LetibotSidebarProjects, { SIDEBAR_PROJECTS } from '../SidebarRows';

const project = (name: string, live = 0, at = 0): Partial<LetibotProject> => ({
  name,
  live,
  last_activity_ms: at,
  folders: {},
});

function renderRows() {
  const store = createStore();
  render(
    <Provider store={store}>
      <ul>
        <LetibotSidebarProjects />
      </ul>
    </Provider>,
  );
  return store;
}

describe('LetibotSidebarProjects', () => {
  it('lists the head projects newest first, with live counts', () => {
    mockAnswer = {
      isSuccess: true,
      data: { projects: [project('fleet', 0, 1), project('stroppy', 2, 5)] },
    };
    renderRows();
    const rows = screen.getAllByTestId('sidebar-letibot-project');
    expect(rows.map((r) => r.getAttribute('data-project'))).toEqual(['stroppy', 'fleet']);
    expect(screen.getByTestId('sidebar-letibot-project-live')).toHaveTextContent(
      'com_ui_letibot_projects_live:2',
    );
  });

  it('opens the project in the Projects panel', () => {
    mockAnswer = { isSuccess: true, data: { projects: [project('stroppy')] } };
    const store = renderRows();
    fireEvent.click(screen.getByRole('button', { name: 'stroppy' }));
    expect(store.get(letibotOpenProjectAtom)).toBe('stroppy');
    expect(store.get(activePanelAtom)).toBe('letibot-projects');
  });

  it('shows nothing while the head has not answered or refused', () => {
    mockAnswer = { isSuccess: false };
    renderRows();
    expect(screen.queryAllByTestId('sidebar-letibot-project')).toHaveLength(0);
  });

  it('caps the list and offers the rest in the panel', () => {
    const many = Array.from({ length: SIDEBAR_PROJECTS + 2 }, (_, i) => project(`p${i}`, 0, i));
    mockAnswer = { isSuccess: true, data: { projects: many } };
    const store = renderRows();
    expect(screen.getAllByTestId('sidebar-letibot-project')).toHaveLength(SIDEBAR_PROJECTS);
    fireEvent.click(screen.getByTestId('sidebar-letibot-projects-all'));
    expect(store.get(letibotOpenProjectAtom)).toBeNull();
    expect(store.get(activePanelAtom)).toBe('letibot-projects');
  });
});
