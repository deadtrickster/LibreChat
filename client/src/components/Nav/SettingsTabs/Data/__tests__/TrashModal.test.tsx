import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { TrashPanel, daysUntilPurge } from '../TrashModal';

const mockRestore = jest.fn();
const mockDeleteForever = jest.fn();
const mockEmpty = jest.fn();
const mockShowToast = jest.fn();
let mockTrash: unknown;

jest.mock('@librechat/client', () => {
  const actual = jest.requireActual('@librechat/client');
  return { ...actual, useToastContext: () => ({ showToast: mockShowToast }) };
});

jest.mock('~/data-provider/Trash', () => ({
  useConversationTrashQuery: () => ({ data: mockTrash, isLoading: false }),
  useRestoreConversationsMutation: () => ({ mutate: mockRestore, isLoading: false }),
  useDeleteTrashedConversationsMutation: () => ({ mutate: mockDeleteForever, isLoading: false }),
  useEmptyTrashMutation: () => ({ mutate: mockEmpty, isLoading: false }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, vars?: Record<string, string>) =>
    vars ? `${key}:${Object.values(vars).join(',')}` : key,
}));

const DAY = 24 * 60 * 60 * 1000;
const row = (id: string, title: string, daysLeft: number) => ({
  conversationId: id,
  title,
  trashedAt: new Date(Date.now() - DAY).toISOString(),
  purgeAt: new Date(Date.now() + daysLeft * DAY - 60_000).toISOString(),
});

describe('TrashPanel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTrash = {
      retentionDays: 30,
      conversations: [row('a', 'Alpha plan', 29), row('b', 'Beta notes', 1)],
    };
  });

  it('lists trashed chats with their purge countdown', () => {
    render(<TrashPanel />);
    const rows = screen.getAllByTestId('trash-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('Alpha plan')).toBeInTheDocument();
    expect(within(rows[0]).getByTestId('trash-purge')).toHaveTextContent(
      'com_ui_trash_purge_in:29',
    );
    expect(within(rows[1]).getByTestId('trash-purge')).toHaveTextContent('com_ui_trash_purge_soon');
    expect(screen.getByText('com_ui_trash_retention:30')).toBeInTheDocument();
  });

  it('restores one chat without a confirm', () => {
    render(<TrashPanel />);
    fireEvent.click(within(screen.getAllByTestId('trash-row')[0]).getByTestId('trash-restore'));
    expect(mockRestore).toHaveBeenCalledWith(['a'], expect.any(Object));
  });

  it('deletes forever only after the confirm', () => {
    render(<TrashPanel />);
    fireEvent.click(
      within(screen.getAllByTestId('trash-row')[1]).getByTestId('trash-delete-forever'),
    );
    expect(mockDeleteForever).not.toHaveBeenCalled();
    expect(screen.getByTestId('trash-confirm-text')).toHaveTextContent(
      'com_ui_trash_confirm_delete:Beta notes',
    );
    fireEvent.click(screen.getAllByText('com_ui_trash_delete_forever').at(-1) as HTMLElement);
    expect(mockDeleteForever).toHaveBeenCalledWith(['b'], expect.any(Object));
  });

  it('acts on a multi-selection and empties the trash after a confirm', () => {
    render(<TrashPanel />);
    fireEvent.click(screen.getByTestId('trash-select-all'));
    fireEvent.click(screen.getByTestId('trash-restore-selected'));
    expect(mockRestore).toHaveBeenCalledWith(['a', 'b'], expect.any(Object));

    fireEvent.click(screen.getByTestId('trash-empty-all'));
    expect(mockEmpty).not.toHaveBeenCalled();
    expect(screen.getByTestId('trash-confirm-text')).toHaveTextContent(
      'com_ui_trash_confirm_empty',
    );
    fireEvent.click(screen.getAllByText('com_ui_trash_delete_forever').at(-1) as HTMLElement);
    expect(mockEmpty).toHaveBeenCalled();
  });

  it('says the trash is empty', () => {
    mockTrash = { retentionDays: 30, conversations: [] };
    render(<TrashPanel />);
    expect(screen.getByTestId('trash-empty')).toHaveTextContent('com_ui_trash_empty_state');
    expect(screen.queryByTestId('trash-empty-all')).toBeNull();
  });

  it('counts days until purge, rounding up, with zero inside the last day', () => {
    const now = Date.parse('2026-12-24T00:00:00Z');
    expect(daysUntilPurge('2027-01-23T00:00:00Z', now)).toBe(30);
    expect(daysUntilPurge('2026-12-24T12:00:00Z', now)).toBe(0);
    expect(daysUntilPurge('2026-12-20T00:00:00Z', now)).toBe(0);
    expect(daysUntilPurge(null, now)).toBeNull();
  });
});
