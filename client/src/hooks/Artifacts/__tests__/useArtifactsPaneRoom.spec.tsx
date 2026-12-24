import React from 'react';
import { act, render } from '@testing-library/react';
import { RecoilRoot, useRecoilValue } from 'recoil';
import useArtifactsPaneRoom, {
  ARTIFACT_PANE_ROOM_WIDTH,
  escapeClosesPane,
  shouldFoldSidebarForPane,
} from '../useArtifactsPaneRoom';
import store from '~/store';

jest.mock('~/hooks/Nav/useDrawerSwipe', () => ({
  kickDrawerAnimation: (_next: boolean, apply: () => void) => {
    apply();
    return 'instant';
  },
  getPendingDrawerFlip: () => null,
}));

let expandedSeen: boolean[] = [];
function Probe({ active, onClose }: { active: boolean; onClose: () => void }) {
  useArtifactsPaneRoom(active, onClose);
  expandedSeen.push(useRecoilValue(store.sidebarExpanded));
  return null;
}

const key = (k: string) => new KeyboardEvent('keydown', { key: k, cancelable: true });

describe('useArtifactsPaneRoom', () => {
  beforeEach(() => {
    expandedSeen = [];
    localStorage.setItem('unifiedSidebarExpanded', 'true');
  });

  it('folds an open sidebar only when the window is too narrow for both', () => {
    expect(shouldFoldSidebarForPane(true, 1440)).toBe(true);
    expect(shouldFoldSidebarForPane(true, ARTIFACT_PANE_ROOM_WIDTH)).toBe(false);
    expect(shouldFoldSidebarForPane(false, 1024)).toBe(false);
  });

  it('folds the sidebar while the pane is open and opens it again on close', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    const onClose = jest.fn();
    const { rerender } = render(
      <RecoilRoot>
        <Probe active={true} onClose={onClose} />
      </RecoilRoot>,
    );
    expect(expandedSeen[expandedSeen.length - 1]).toBe(false);

    rerender(
      <RecoilRoot>
        <Probe active={false} onClose={onClose} />
      </RecoilRoot>,
    );
    expect(expandedSeen[expandedSeen.length - 1]).toBe(true);
  });

  it('closes on Escape, but not while typing or under a dialog or menu', () => {
    const onClose = jest.fn();
    render(
      <RecoilRoot>
        <Probe active={true} onClose={onClose} />
      </RecoilRoot>,
    );
    act(() => {
      document.dispatchEvent(key('Escape'));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    const input = document.createElement('textarea');
    document.body.appendChild(input);
    input.focus();
    expect(escapeClosesPane(key('Escape'))).toBe(false);
    input.remove();

    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.appendChild(menu);
    /* jsdom lays nothing out: a menu with no box is a closed one that stays mounted. */
    expect(escapeClosesPane(key('Escape'))).toBe(true);
    menu.getClientRects = () => [{}] as unknown as DOMRectList;
    expect(escapeClosesPane(key('Escape'))).toBe(false);
    menu.remove();
    expect(escapeClosesPane(key('Enter'))).toBe(false);
    expect(escapeClosesPane(key('Escape'))).toBe(true);
  });
});
