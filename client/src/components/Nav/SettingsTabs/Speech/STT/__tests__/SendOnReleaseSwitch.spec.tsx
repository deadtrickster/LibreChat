import React from 'react';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { fireEvent, render, screen } from '@testing-library/react';
import SendOnReleaseSwitch from '../SendOnReleaseSwitch';
import store from '~/store';

let mockCoarse = false;
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useMediaQuery: () => mockCoarse,
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

let saved: boolean | null | undefined;
function Probe() {
  saved = useRecoilValue(store.sendOnRelease);
  return null;
}

function setup(initial: boolean | null) {
  return render(
    <RecoilRoot initializeState={({ set }) => set(store.sendOnRelease, initial)}>
      <SendOnReleaseSwitch />
      <Probe />
    </RecoilRoot>,
  );
}

describe('SendOnReleaseSwitch', () => {
  it('shows the touch default as on until the user chooses', () => {
    mockCoarse = true;
    setup(null);
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  });

  it('shows the mouse default as off', () => {
    mockCoarse = false;
    setup(null);
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  });

  it('saves an explicit choice', () => {
    mockCoarse = true;
    setup(null);
    fireEvent.click(screen.getByRole('switch'));
    expect(saved).toBe(false);
  });
});
