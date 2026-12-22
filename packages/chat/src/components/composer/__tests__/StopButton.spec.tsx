/**
 * @jest-environment jsdom
 */
import { render, screen, fireEvent, act } from '@testing-library/react';
import StopButton from '../StopButton';

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useLocalize: () => (key: string) => key,
}));

describe('StopButton', () => {
  it('uses contrasted theme roles for its fill and inherited glyph ink', () => {
    render(<StopButton stop={jest.fn()} setShowStopButton={jest.fn()} />);

    const button = screen.getByTestId('stop-generation-button');
    expect(button).toHaveClass('bg-surface-inverted', 'text-text-inverted');
    expect(button.querySelector('rect')).toHaveAttribute('fill', 'currentColor');
  });

  it('hides itself and aborts the run on click', () => {
    const stop = jest.fn();
    const setShowStopButton = jest.fn();
    render(<StopButton stop={stop} setShowStopButton={setShowStopButton} />);

    fireEvent.click(screen.getByTestId('stop-generation-button'));

    expect(setShowStopButton).toHaveBeenCalledWith(false);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('stays visible but inert while the abort would be a no-op', () => {
    const stop = jest.fn();
    const setShowStopButton = jest.fn();
    render(<StopButton stop={stop} setShowStopButton={setShowStopButton} canStop={false} />);

    const button = screen.getByTestId('stop-generation-button');
    expect(button).toBeDisabled();

    fireEvent.click(button);

    expect(setShowStopButton).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it('keeps an out-of-layout control the stop shortcut can still reach', () => {
    const stop = jest.fn();
    const setShowStopButton = jest.fn();
    render(<StopButton stop={stop} setShowStopButton={setShowStopButton} hidden />);

    const button = screen.getByTestId('stop-generation-button');
    /* The preflight hides `[hidden]` with `!important`, over the slot's `flex`. */
    expect(button).toHaveAttribute('hidden');

    button.click();

    expect(setShowStopButton).toHaveBeenCalledWith(false);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('keeps its slot, spinning, while a stop that must ask a remote session first is pending', async () => {
    let settle: () => void = () => undefined;
    const stop = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    const setShowStopButton = jest.fn();
    render(<StopButton stop={stop} setShowStopButton={setShowStopButton} />);

    fireEvent.click(screen.getByTestId('stop-generation-button'));

    const button = screen.getByTestId('stop-generation-button');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-label', 'com_ui_stopping');
    expect(button).toHaveAttribute('data-stopping', 'true');
    expect(button.querySelector('.spinner')).not.toBeNull();
    expect(setShowStopButton).not.toHaveBeenCalled();

    fireEvent.click(button);
    expect(stop).toHaveBeenCalledTimes(1);

    await act(async () => {
      settle();
    });

    expect(setShowStopButton).toHaveBeenCalledWith(false);
    expect(screen.getByTestId('stop-generation-button')).toHaveAttribute(
      'aria-label',
      'com_nav_stop_generating',
    );
    expect(screen.getByTestId('stop-generation-button').querySelector('.spinner')).toBeNull();
  });

  it('gives the slot back when the pending stop is refused', async () => {
    const stop = jest.fn(() => Promise.reject(new Error('unknown session')));
    const setShowStopButton = jest.fn();
    render(<StopButton stop={stop} setShowStopButton={setShowStopButton} />);

    fireEvent.click(screen.getByTestId('stop-generation-button'));
    await act(async () => {
      await Promise.resolve();
    });

    expect(setShowStopButton).toHaveBeenCalledWith(false);
  });
});
