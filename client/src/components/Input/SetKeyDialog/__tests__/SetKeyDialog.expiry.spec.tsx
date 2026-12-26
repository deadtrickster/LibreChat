import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SetKeyDialog } from '..';

let mockStartupConfig: { interface?: { userKeyExpiry?: string } } | undefined;
const mockSaveUserKey = jest.fn();

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: mockStartupConfig }),
}));

jest.mock('~/hooks', () => ({
  useUserKey: () => ({ getExpiry: () => undefined, saveUserKey: mockSaveUserKey }),
  useLocalize: () => (key: string) => key,
  useClockFormat: () => false,
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: jest.fn() }),
  // The ariakit select keeps updates outside act; a plain select carries the same value and options.
  Dropdown: ({
    value,
    options,
    onChange,
  }: {
    value: string;
    options: string[];
    onChange: (label: string) => void;
  }) => (
    <select aria-label="expiry" value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  ),
}));

function mount() {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <SetKeyDialog open onOpenChange={() => undefined} endpoint="anthropic" />
    </QueryClientProvider>,
  );
}

describe('Set API key dialog expiry', () => {
  beforeEach(() => {
    mockStartupConfig = undefined;
    mockSaveUserKey.mockReset();
  });

  it('offers "never" when the deployment sets no default', () => {
    mount();
    expect(screen.getByLabelText('expiry')).toHaveValue('never');
  });

  it('keeps the dropdown so a shorter expiry can still be picked', () => {
    mount();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'in 30 minutes',
      'in 2 hours',
      'in 12 hours',
      'in 1 day',
      'in 7 days',
      'in 30 days',
      'never',
    ]);
  });

  it.each([
    ['30m', 'in 30 minutes'],
    ['2h', 'in 2 hours'],
    ['12h', 'in 12 hours'],
    ['1d', 'in 1 day'],
    ['7d', 'in 7 days'],
    ['30d', 'in 30 days'],
    ['never', 'never'],
  ])('offers %s when interface.userKeyExpiry names it', (configured, label) => {
    mockStartupConfig = { interface: { userKeyExpiry: configured } };
    mount();
    expect(screen.getByLabelText('expiry')).toHaveValue(label);
  });

  it('keeps "never" for a value this client does not know', () => {
    mockStartupConfig = { interface: { userKeyExpiry: '1h' } };
    mount();
    expect(screen.getByLabelText('expiry')).toHaveValue('never');
  });

  it('saves the key without an expiry when the default is left alone', async () => {
    mount();
    fireEvent.change(screen.getByTestId('input-anthropic'), { target: { value: 'sk-test' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));

    await waitFor(() => expect(mockSaveUserKey).toHaveBeenCalledWith('sk-test', null));
  });

  it('saves the expiry the user picked from the dropdown', async () => {
    const now = 1_750_000_000_000;
    jest.spyOn(Date, 'now').mockReturnValue(now);
    mount();
    fireEvent.change(screen.getByTestId('input-anthropic'), { target: { value: 'sk-test' } });
    fireEvent.change(screen.getByLabelText('expiry'), { target: { value: 'in 30 minutes' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));

    await waitFor(() =>
      expect(mockSaveUserKey).toHaveBeenCalledWith('sk-test', now + 30 * 60 * 1000),
    );
  });
});
