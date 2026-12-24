import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import useTrashUndo, { TRASH_UNDO_MS } from '../useTrashUndo';

const mockShowToast = jest.fn();
const mockRestore = jest.fn();

jest.mock('@librechat/client', () => ({
  useToastContext: () => ({ showToast: mockShowToast }),
}));

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      restoreTrashedConversations: (...args: unknown[]) => mockRestore(...args),
    },
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, vars?: Record<string, string>) =>
    vars ? `${key}:${Object.values(vars).join(',')}` : key,
}));

const client = new QueryClient();
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

describe('useTrashUndo', () => {
  beforeEach(() => jest.clearAllMocks());

  it('offers Undo after a trash and restores the same chats', async () => {
    mockRestore.mockResolvedValue({ restoredCount: 1, conversationIds: ['c1'] });
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useTrashUndo(), { wrapper });

    result.current({ acknowledged: true, deletedCount: 1, conversationIds: ['c1'], trashed: true });

    const toast = mockShowToast.mock.calls[0][0];
    expect(toast.message).toBe('com_ui_trash_moved');
    expect(toast.duration).toBe(TRASH_UNDO_MS);
    expect(toast.action.label).toBe('com_ui_undo');

    await act(async () => {
      toast.action.onClick();
    });
    expect(mockRestore).toHaveBeenCalledWith(['c1']);
    expect(mockShowToast.mock.calls[1][0].message).toBe('com_ui_trash_restored');
    expect(invalidate).toHaveBeenCalled();
  });

  it('counts the chats a delete-all moved', () => {
    const { result } = renderHook(() => useTrashUndo(), { wrapper });
    result.current({
      acknowledged: true,
      deletedCount: 3,
      conversationIds: ['a', 'b', 'c'],
      trashed: true,
    });
    expect(mockShowToast.mock.calls[0][0].message).toBe('com_ui_trash_moved_count:3');
  });

  it('keeps the plain success toast when the trash is off', () => {
    const { result } = renderHook(() => useTrashUndo(), { wrapper });
    result.current({ acknowledged: true, deletedCount: 1 });
    const toast = mockShowToast.mock.calls[0][0];
    expect(toast.message).toBe('com_ui_convo_delete_success');
    expect(toast.action).toBeUndefined();
  });

  it('reports a failed undo', async () => {
    mockRestore.mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useTrashUndo(), { wrapper });
    result.current({ acknowledged: true, deletedCount: 1, conversationIds: ['c1'], trashed: true });
    await act(async () => {
      mockShowToast.mock.calls[0][0].action.onClick();
    });
    expect(mockShowToast.mock.calls[1][0].message).toBe('com_ui_trash_restore_error');
  });
});
