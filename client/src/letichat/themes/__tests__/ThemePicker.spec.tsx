import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ThemePicker from '../ThemePicker';

let mockAnswer: { choice: string; roleDefault: string | null; choices: string[] } | undefined;
const mockMutate = jest.fn();
const mockToast = jest.fn();

jest.mock('../api', () => ({
  useThemeQuery: () => ({ data: mockAnswer }),
  useSaveThemeMutation: () => ({ mutate: mockMutate }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, options?: { look?: string }) =>
    options?.look ? `${key}:${options.look}` : key,
}));

jest.mock('@librechat/client', () => ({
  useToastContext: () => ({ showToast: mockToast }),
  disabledFillClasses: 'theme-disabled:opacity-100',
}));

const choices = ['auto', 'default', 'bananas', 'dinos', 'race-cars'];
const radio = (choice: string) => screen.getByTestId(`letichat-look-${choice}`);

beforeEach(() => {
  mockMutate.mockReset();
  mockToast.mockReset();
  mockAnswer = { choice: 'auto', roleDefault: null, choices };
});

describe('ThemePicker', () => {
  it('offers automatic and every look as one radio group', () => {
    render(<ThemePicker />);
    const group = screen.getByRole('radiogroup');
    expect(group).toHaveAttribute('aria-labelledby', 'letichat-look-label');
    expect(screen.getAllByRole('radio').map((el) => el.getAttribute('data-choice'))).toEqual(
      choices,
    );
    expect(radio('auto')).toHaveAttribute('aria-checked', 'true');
    expect(radio('auto')).toHaveTextContent('com_nav_letichat_look_auto:Standard');
  });

  it('names the role default in the automatic choice', () => {
    mockAnswer = { choice: 'auto', roleDefault: 'bananas', choices };
    render(<ThemePicker />);
    expect(radio('auto')).toHaveTextContent('com_nav_letichat_look_auto:Bananas');
  });

  it('marks the stored pick and saves a new one', () => {
    mockAnswer = { choice: 'dinos', roleDefault: 'bananas', choices };
    render(<ThemePicker />);
    expect(radio('dinos')).toHaveAttribute('aria-checked', 'true');
    expect(radio('dinos')).toHaveAttribute('tabindex', '0');
    expect(radio('auto')).toHaveAttribute('tabindex', '-1');
    fireEvent.click(radio('race-cars'));
    expect(mockMutate).toHaveBeenCalledWith('race-cars', expect.any(Object));
    fireEvent.click(radio('dinos'));
    expect(mockMutate).toHaveBeenCalledTimes(1);
  });

  it('moves the pick with the arrow keys and wraps', () => {
    mockAnswer = { choice: 'race-cars', roleDefault: null, choices };
    render(<ThemePicker />);
    fireEvent.keyDown(screen.getByRole('radiogroup'), { key: 'ArrowRight' });
    expect(mockMutate).toHaveBeenLastCalledWith('auto', expect.any(Object));
    fireEvent.keyDown(screen.getByRole('radiogroup'), { key: 'ArrowLeft' });
    expect(mockMutate).toHaveBeenLastCalledWith('dinos', expect.any(Object));
  });

  it('tells the user when the save fails', () => {
    render(<ThemePicker />);
    fireEvent.click(radio('bananas'));
    const [, handlers] = mockMutate.mock.calls[0];
    handlers.onError(new Error('500'));
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ status: 'error' }));
  });

  it('waits for the stored pick before it lets anyone choose', () => {
    mockAnswer = undefined;
    render(<ThemePicker />);
    for (const el of screen.getAllByRole('radio')) {
      expect(el).toBeDisabled();
    }
  });
});
