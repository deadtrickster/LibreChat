import React from 'react';
import { getDefaultStore } from 'jotai';
import { render } from '@testing-library/react';
import '@testing-library/jest-dom/extend-expect';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { MessagesSquare, Inbox, BarChart3 } from 'lucide-react';
import type { NavLink } from '~/common';
import { DEFAULT_PANEL, activePanelAtom } from '~/Providers/ActivePanelContext';
import usePanelRestore, { DRAWER_OPEN_KEY } from '../usePanelRestore';

const mockSetSidebarOpen = jest.fn();
jest.mock('../useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: mockSetSidebarOpen, toggleSidebar: jest.fn() }),
}));

const Panel = () => null;
const chats: NavLink = {
  title: 'com_ui_chat_history',
  icon: MessagesSquare,
  id: DEFAULT_PANEL,
  Component: Panel,
};
const rooms: NavLink = {
  title: 'com_ui_letibot_rooms',
  icon: Inbox,
  id: 'letibot-rooms',
  Component: Panel,
};
const insights: NavLink = {
  title: 'com_insights_navigation',
  icon: BarChart3,
  id: 'insights',
  onClick: jest.fn(),
};

let seen = '';
function Probe({
  links,
  small = false,
  expanded = false,
}: {
  links: NavLink[];
  small?: boolean;
  expanded?: boolean;
}) {
  usePanelRestore(links, small, expanded);
  const location = useLocation();
  seen = `${location.pathname}${location.search}`;
  return null;
}

const at = (url: string, links: NavLink[], small = false, expanded = false) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Probe links={links} small={small} expanded={expanded} />
    </MemoryRouter>,
  );

/** jsdom has no Navigation Timing, so the entry the hook reads is put in place here. */
const navigationType = (type: string) =>
  Object.defineProperty(performance, 'getEntriesByType', {
    configurable: true,
    value: () => [{ type }],
  });

describe('usePanelRestore', () => {
  beforeEach(() => {
    navigationType('navigate');
    mockSetSidebarOpen.mockClear();
    getDefaultStore().set(activePanelAtom, DEFAULT_PANEL);
    localStorage.clear();
    sessionStorage.clear();
  });

  it('opens the panel a deep link names, over the stored one, and drops the parameter', () => {
    localStorage.setItem('side:panel', 'conversations');
    at('/c/new?panel=letibot-rooms&agent_id=a1', [chats, rooms]);
    expect(getDefaultStore().get(activePanelAtom)).toBe('letibot-rooms');
    expect(mockSetSidebarOpen).toHaveBeenCalledWith(true);
    expect(seen).toBe('/c/new?agent_id=a1');
  });

  it('waits for a panel the head has not offered yet', () => {
    const view = at('/c/abc?panel=letibot-rooms', [chats]);
    expect(getDefaultStore().get(activePanelAtom)).toBe(DEFAULT_PANEL);
    expect(seen).toBe('/c/abc?panel=letibot-rooms');

    view.rerender(
      <MemoryRouter initialEntries={['/c/abc?panel=letibot-rooms']}>
        <Probe links={[chats, rooms]} />
      </MemoryRouter>,
    );
    expect(getDefaultStore().get(activePanelAtom)).toBe('letibot-rooms');
  });

  it('ignores a deep link to a link that is a route, not a panel', () => {
    at('/c/new?panel=insights', [chats, insights]);
    expect(getDefaultStore().get(activePanelAtom)).toBe(DEFAULT_PANEL);
    expect(mockSetSidebarOpen).not.toHaveBeenCalled();
  });

  it('reopens the phone drawer a reload closed', () => {
    navigationType('reload');
    sessionStorage.setItem(DRAWER_OPEN_KEY, '1');
    at('/c/abc', [chats], true, false);
    expect(mockSetSidebarOpen).toHaveBeenCalledWith(true);
  });

  it('keeps the drawer shut on a fresh launch, and records that it is shut', () => {
    navigationType('navigate');
    sessionStorage.setItem(DRAWER_OPEN_KEY, '1');
    at('/c/abc', [chats], true, false);
    expect(mockSetSidebarOpen).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(DRAWER_OPEN_KEY)).toBe('0');
  });

  it('records the drawer opening so the next reload can restore it', () => {
    navigationType('navigate');
    const view = at('/c/abc', [chats], true, false);
    view.rerender(
      <MemoryRouter initialEntries={['/c/abc']}>
        <Probe links={[chats]} small expanded />
      </MemoryRouter>,
    );
    expect(sessionStorage.getItem(DRAWER_OPEN_KEY)).toBe('1');
  });

  it('leaves the desktop sidebar to its own stored state', () => {
    navigationType('reload');
    sessionStorage.setItem(DRAWER_OPEN_KEY, '1');
    at('/c/abc', [chats], false, true);
    expect(mockSetSidebarOpen).not.toHaveBeenCalled();
  });
});
