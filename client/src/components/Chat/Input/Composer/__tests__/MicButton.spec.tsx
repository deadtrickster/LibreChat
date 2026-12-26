import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Dictation } from '~/hooks/Input/useDictation';
import MicButton from '../MicButton';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('@librechat/chat/react', () => ({
  useAudioLevels: () => () => 0.5,
}));

function dictation(overrides: Partial<Dictation> = {}): Dictation {
  return {
    active: false,
    transcribing: false,
    startDisabled: false,
    elapsed: 0,
    micError: null,
    start: jest.fn(),
    cancel: jest.fn(),
    stopToComposer: jest.fn(),
    stopAndSend: jest.fn(),
    finish: jest.fn(),
    unattended: false,
    unavailable: null,
    listen: jest.fn(() => true),
    hold: jest.fn(),
    abandon: jest.fn(),
    spokenTurns: 0,
    ...overrides,
  };
}

/** Renders the button and lets a test flip the take on, as the engine does once the mic opens. */
function setup(initial: Partial<Dictation> = {}, disabled = false) {
  let current = dictation(initial);
  const view = render(<MicButton dictation={current} disabled={disabled} />);
  const update = (overrides: Partial<Dictation>) => {
    current = { ...current, ...overrides };
    view.rerender(<MicButton dictation={current} disabled={disabled} />);
  };
  return { ...view, get: () => current, update, button: () => screen.getByRole('button') };
}

/* jsdom has no PointerEvent; without one the pointer fields never reach the handlers. */
if (typeof window.PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? '';
    }
  }
  window.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
}

describe('MicButton', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('offers hold-to-talk when idle', () => {
    const { button } = setup();
    expect(button()).toHaveAttribute('aria-label', 'com_ui_use_micrphone');
    expect(button()).toHaveAttribute('title', 'com_ui_hold_to_talk');
    expect(button()).toHaveAttribute('aria-pressed', 'false');
    expect(button()).not.toBeDisabled();
  });

  it('reads as pressed and stoppable while recording', () => {
    const { button } = setup({ active: true });
    expect(button()).toHaveAttribute('aria-pressed', 'true');
    expect(button()).toHaveAttribute('aria-label', 'com_ui_stop');
    expect(screen.getByTestId('mic-level')).toBeInTheDocument();
  });

  it('is disabled while the take is transcribed', () => {
    expect(setup({ transcribing: true }).button()).toBeDisabled();
  });

  it('is disabled when the host turns speech off', () => {
    expect(setup({}, true).button()).toBeDisabled();
  });

  it('names a microphone problem on the button itself', () => {
    const { button } = setup({ micError: 'denied' });
    expect(button()).toHaveAttribute('aria-label', 'com_ui_mic_unavailable');
    expect(button()).toHaveAttribute('data-mic-error', 'denied');
  });

  it('holds to talk: press starts, a release after a hold finishes the take', () => {
    const { button, get, update } = setup();
    fireEvent.pointerDown(button(), { pointerId: 1, pointerType: 'touch' });
    expect(get().start).toHaveBeenCalledTimes(1);
    update({ active: true });

    act(() => {
      jest.advanceTimersByTime(800);
    });
    fireEvent.pointerUp(button(), { pointerId: 1, pointerType: 'touch' });

    expect(get().finish).toHaveBeenCalledTimes(1);
    expect(get().stopToComposer).not.toHaveBeenCalled();
  });

  it('taps to toggle: a quick release keeps recording, the next press finishes', () => {
    const { button, get, update } = setup();
    fireEvent.pointerDown(button(), { pointerId: 1, pointerType: 'mouse', button: 0 });
    update({ active: true });
    act(() => {
      jest.advanceTimersByTime(120);
    });
    fireEvent.pointerUp(button(), { pointerId: 1, pointerType: 'mouse', button: 0 });
    expect(get().finish).not.toHaveBeenCalled();

    fireEvent.pointerDown(button(), { pointerId: 2, pointerType: 'mouse', button: 0 });
    expect(get().finish).toHaveBeenCalledTimes(1);
    expect(get().start).toHaveBeenCalledTimes(1);
  });

  /* The permission prompt takes the finger off the button: that is no hold. */
  it('keeps a take running when the press ended before the microphone opened', () => {
    const { button, get, update } = setup();
    fireEvent.pointerDown(button(), { pointerId: 1, pointerType: 'touch' });
    act(() => {
      jest.advanceTimersByTime(2000);
    });
    fireEvent.pointerUp(button(), { pointerId: 1, pointerType: 'touch' });
    update({ active: true });

    expect(get().finish).not.toHaveBeenCalled();
  });

  it('never sends a take whose gesture the browser cancelled', () => {
    const { button, get, update } = setup();
    fireEvent.pointerDown(button(), { pointerId: 1, pointerType: 'touch' });
    update({ active: true });
    act(() => {
      jest.advanceTimersByTime(800);
    });
    fireEvent.pointerCancel(button(), { pointerId: 1, pointerType: 'touch' });

    expect(get().stopToComposer).toHaveBeenCalledTimes(1);
    expect(get().finish).not.toHaveBeenCalled();
  });

  it('ignores a secondary mouse button', () => {
    const { button, get } = setup();
    fireEvent.pointerDown(button(), { pointerId: 1, pointerType: 'mouse', button: 2 });
    expect(get().start).not.toHaveBeenCalled();
  });

  it('toggles from the keyboard', () => {
    const { button, get, update } = setup();
    fireEvent.click(button(), { detail: 0 });
    expect(get().start).toHaveBeenCalledTimes(1);
    update({ active: true });
    fireEvent.click(button(), { detail: 0 });
    expect(get().finish).toHaveBeenCalledTimes(1);
  });

  it('does not double-handle the click that follows a pointer press', () => {
    const { button, get } = setup();
    fireEvent.pointerDown(button(), { pointerId: 1, pointerType: 'mouse', button: 0 });
    fireEvent.pointerUp(button(), { pointerId: 1, pointerType: 'mouse', button: 0 });
    fireEvent.click(button(), { detail: 1 });
    expect(get().start).toHaveBeenCalledTimes(1);
  });
});
