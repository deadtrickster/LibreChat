import React from 'react';
import { getDefaultStore } from 'jotai';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import QuietChatArchiveDays, { QUIET_CHAT_ARCHIVE_CHOICES } from '../QuietChatArchiveDays';
import { chatsPageSizeAtom } from '~/components/Conversations/chatFilters';
import ChatsPageSize from '../ChatsPageSize';

let mockUser: { personalization?: { quietChatArchiveDays?: number } } | undefined;
const mockMutate = jest.fn();

jest.mock('~/data-provider', () => ({
  useGetUserQuery: () => ({ data: mockUser }),
  useUpdateUserPreferencesMutation: () => ({ mutate: mockMutate, isLoading: false }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, options?: { count?: number }) =>
    options?.count != null ? `${key}:${options.count}` : key,
}));

jest.mock('@librechat/client', () => ({
  useToastContext: () => ({ showToast: jest.fn() }),
  Dropdown: ({
    value,
    options,
    onChange,
    disabled,
    testId,
  }: {
    value: string;
    options: Array<{ value: string; label: string }>;
    onChange: (value: string) => void;
    disabled?: boolean;
    testId?: string;
  }) => (
    <select
      data-testid={testId}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

beforeEach(() => {
  mockUser = undefined;
  mockMutate.mockClear();
  localStorage.clear();
  getDefaultStore().set(chatsPageSizeAtom, 30);
});

describe('QuietChatArchiveDays', () => {
  it('starts switched off and offers the day windows', () => {
    render(<QuietChatArchiveDays />);

    const select = screen.getByTestId('quiet-chat-archive-days');
    expect(select).toHaveValue('0');
    expect(screen.getByText('com_nav_quiet_chat_archive_never')).toBeInTheDocument();
    expect(screen.getByText('com_nav_quiet_chat_archive_days:7')).toBeInTheDocument();
    expect(select.querySelectorAll('option')).toHaveLength(QUIET_CHAT_ARCHIVE_CHOICES.length);
  });

  it('persists the chosen window through the user preferences', () => {
    render(<QuietChatArchiveDays />);

    fireEvent.change(screen.getByTestId('quiet-chat-archive-days'), { target: { value: '14' } });

    expect(mockMutate).toHaveBeenCalledWith({ quietChatArchiveDays: 14 });
  });

  it('restores the saved window from the user record', () => {
    mockUser = { personalization: { quietChatArchiveDays: 30 } };
    render(<QuietChatArchiveDays />);

    expect(screen.getByTestId('quiet-chat-archive-days')).toHaveValue('30');
  });

  it('persists switching the archive back off', () => {
    mockUser = { personalization: { quietChatArchiveDays: 7 } };
    render(<QuietChatArchiveDays />);

    fireEvent.change(screen.getByTestId('quiet-chat-archive-days'), { target: { value: '0' } });

    expect(mockMutate).toHaveBeenCalledWith({ quietChatArchiveDays: 0 });
  });
});

describe('ChatsPageSize', () => {
  it('defaults to 30 chats per page', () => {
    render(<ChatsPageSize />);

    expect(screen.getByTestId('chats-per-page')).toHaveValue('30');
  });

  it('stores the chosen page size', () => {
    render(<ChatsPageSize />);

    fireEvent.change(screen.getByTestId('chats-per-page'), { target: { value: '50' } });

    expect(getDefaultStore().get(chatsPageSizeAtom)).toBe(50);
    expect(localStorage.getItem('chatListPageSize')).toBe('50');
  });
});
