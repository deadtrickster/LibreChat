import { render, screen, act } from '@testing-library/react';
import RenameForm from '../RenameForm';

jest.mock('@librechat/client', () => {
  const { forwardRef } = jest.requireActual('react');
  return {
    Input: forwardRef(
      (
        { variant: _variant, ...props }: React.ComponentProps<'input'> & { variant?: string },
        ref: React.Ref<HTMLInputElement>,
      ) => <input ref={ref} {...props} />,
    ),
    Button: ({
      variant: _variant,
      size: _size,
      ...props
    }: React.ComponentProps<'button'> & { variant?: string; size?: string }) => (
      <button type="button" {...props} />
    ),
  };
});

describe('RenameForm', () => {
  it('selects the title and shows its start, not its end', () => {
    jest.useFakeTimers();
    try {
      render(
        <RenameForm
          titleInput="Heat pump research for the house"
          setTitleInput={jest.fn()}
          onSubmit={jest.fn()}
          onCancel={jest.fn()}
          localize={(key: string) => key}
        />,
      );
      const input = screen.getByLabelText('com_ui_new_conversation_title') as HTMLInputElement;
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(input.value.length);
      input.scrollLeft = 120;
      act(() => {
        jest.advanceTimersByTime(50);
      });
      expect(input.scrollLeft).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
