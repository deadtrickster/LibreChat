import React from 'react';
import { Provider, createStore, getDefaultStore } from 'jotai';
import { act, render, fireEvent, screen } from '@testing-library/react';
import '@testing-library/jest-dom/extend-expect';
import {
  DEFAULT_PANEL,
  ACTIVE_PANEL_KEY,
  activePanelAtom,
  useActivePanel,
  resolveActivePanel,
  ActivePanelProvider,
} from '~/Providers/ActivePanelContext';

const LEGACY_KEY = 'side:active-panel';

function TestConsumer() {
  const { active, setActive } = useActivePanel();
  return (
    <div>
      <span data-testid="active">{active}</span>
      <button data-testid="switch-btn" onClick={() => setActive('bookmarks')} />
    </div>
  );
}

const dispatchPageShow = (persisted: boolean) =>
  act(() => {
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
  });

describe('ActivePanelContext', () => {
  beforeEach(() => {
    getDefaultStore().set(activePanelAtom, DEFAULT_PANEL);
    localStorage.clear();
    sessionStorage.clear();
  });

  /** A fresh store is a fresh document: nothing chosen yet, only what storage kept. */
  const renderFreshDocument = () =>
    render(
      <Provider store={createStore()}>
        <ActivePanelProvider>
          <TestConsumer />
        </ActivePanelProvider>
      </Provider>,
    );

  const renderProvider = () =>
    render(
      <ActivePanelProvider>
        <TestConsumer />
      </ActivePanelProvider>,
    );

  it('lands a first visit on conversations', () => {
    renderFreshDocument();
    expect(screen.getByTestId('active')).toHaveTextContent('conversations');
  });

  it('lands a reload on the panel chosen before it', () => {
    const first = renderFreshDocument();
    fireEvent.click(screen.getByTestId('switch-btn'));
    first.unmount();

    renderFreshDocument();
    expect(screen.getByTestId('active')).toHaveTextContent('bookmarks');
  });

  it('ignores a panel persisted by an earlier version and leaves it for older tabs', () => {
    localStorage.setItem(LEGACY_KEY, 'skills');
    sessionStorage.setItem(LEGACY_KEY, 'skills');
    renderFreshDocument();
    expect(screen.getByTestId('active')).toHaveTextContent('conversations');
    expect(localStorage.getItem(LEGACY_KEY)).toBe('skills');
  });

  it('keeps the chosen panel when the provider remounts in the same document', () => {
    const { unmount } = renderProvider();
    fireEvent.click(screen.getByTestId('switch-btn'));
    unmount();

    renderProvider();
    expect(screen.getByTestId('active')).toHaveTextContent('bookmarks');
  });

  it('keeps the chosen panel when the page is restored from the back-forward cache', () => {
    renderProvider();
    fireEvent.click(screen.getByTestId('switch-btn'));

    dispatchPageShow(true);
    expect(screen.getByTestId('active')).toHaveTextContent('bookmarks');
  });

  it('setActive keeps the choice under its own key, not the legacy one', () => {
    renderProvider();
    fireEvent.click(screen.getByTestId('switch-btn'));
    expect(screen.getByTestId('active')).toHaveTextContent('bookmarks');
    expect(localStorage.getItem(ACTIVE_PANEL_KEY)).toBe('bookmarks');
    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
    expect(sessionStorage.getItem(LEGACY_KEY)).toBeNull();
  });

  it('throws when useActivePanel is called outside provider', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<TestConsumer />)).toThrow(
      'useActivePanel must be used within an ActivePanelProvider',
    );
    spy.mockRestore();
  });
});

describe('resolveActivePanel', () => {
  const links = [{ id: 'conversations' }, { id: 'prompts' }, { id: 'files' }];

  it('returns active when it matches a link', () => {
    expect(resolveActivePanel('prompts', links)).toBe('prompts');
  });

  it('falls back to first link when active does not match', () => {
    expect(resolveActivePanel('hide-panel', links)).toBe('conversations');
  });

  it('returns active unchanged when links is empty', () => {
    expect(resolveActivePanel('agents', [])).toBe('agents');
  });

  it('falls back to the only link when active is stale', () => {
    expect(resolveActivePanel('agents', [{ id: 'conversations' }])).toBe('conversations');
  });
});
