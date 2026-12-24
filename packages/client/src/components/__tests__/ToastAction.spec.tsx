import { useEffect } from 'react';
import { Provider } from 'jotai';
import * as RadixToast from '@radix-ui/react-toast';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useToast } from '~/hooks';
import { Toast } from '../Toast';

function ShowWithAction({ onUndo }: { onUndo: () => void }): null {
  const { showToast } = useToast(0);
  useEffect(() => {
    showToast({
      message: 'Moved to Trash',
      duration: 8000,
      action: { label: 'Undo', onClick: onUndo },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

function ShowPlain(): null {
  const { showToast } = useToast(0);
  useEffect(() => {
    showToast({ message: 'Saved' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

const renderWith = (trigger: JSX.Element) =>
  render(
    <Provider>
      <RadixToast.Provider>
        {trigger}
        <Toast />
        <RadixToast.Viewport />
      </RadixToast.Provider>
    </Provider>,
  );

describe('Toast action', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('renders the action and runs it once on press, closing the toast', () => {
    const onUndo = jest.fn();
    renderWith(<ShowWithAction onUndo={onUndo} />);
    act(() => {
      jest.advanceTimersByTime(10);
    });
    const button = screen.getByTestId('toast-action');
    expect(button).toHaveTextContent('Undo');
    fireEvent.click(button);
    expect(onUndo).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(500);
    });
    expect(screen.queryByText('Moved to Trash')).toBeNull();
  });

  it('shows no action on an ordinary toast', () => {
    renderWith(<ShowPlain />);
    act(() => {
      jest.advanceTimersByTime(10);
    });
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.queryByTestId('toast-action')).toBeNull();
  });
});
