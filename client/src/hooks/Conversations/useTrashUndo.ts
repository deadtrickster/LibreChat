import { useCallback } from 'react';
import { dataService } from 'librechat-data-provider';
import { useQueryClient } from '@tanstack/react-query';
import { useToastContext } from '@librechat/client';
import type { TDeleteConversationResponse } from 'librechat-data-provider';
import { invalidateConversationLists } from '~/data-provider/Trash';
import { NotificationSeverity } from '~/common';
import { useLocalize } from '~/hooks';

export const TRASH_UNDO_MS = 8000;
const RESTORE_BATCH = 500;

/**
 * The toast after a delete: with the trash on it says where the chats went and offers Undo.
 * Undo calls the API directly because the menu or dialog that deleted is usually gone by then.
 */
/* Some hosts render a delete control outside a QueryClientProvider; the lists then refresh on mount. */
function useOptionalQueryClient() {
  try {
    return useQueryClient();
  } catch {
    return null;
  }
}

export default function useTrashUndo() {
  const localize = useLocalize();
  const queryClient = useOptionalQueryClient();
  const { showToast } = useToastContext();

  return useCallback(
    (response: TDeleteConversationResponse | undefined, fallbackIds: string[] = []) => {
      if (response?.trashed !== true) {
        showToast({
          message: localize('com_ui_convo_delete_success'),
          severity: NotificationSeverity.SUCCESS,
          showIcon: true,
        });
        return;
      }
      const ids = response.conversationIds?.length ? response.conversationIds : fallbackIds;
      const undo = async () => {
        try {
          for (let i = 0; i < ids.length; i += RESTORE_BATCH) {
            await dataService.restoreTrashedConversations(ids.slice(i, i + RESTORE_BATCH));
          }
          showToast({
            message: localize('com_ui_trash_restored'),
            severity: NotificationSeverity.SUCCESS,
            showIcon: false,
          });
        } catch {
          showToast({
            message: localize('com_ui_trash_restore_error'),
            severity: NotificationSeverity.ERROR,
            showIcon: true,
          });
        } finally {
          if (queryClient != null) {
            invalidateConversationLists(queryClient);
          }
        }
      };
      showToast({
        message:
          ids.length === 1
            ? localize('com_ui_trash_moved')
            : localize('com_ui_trash_moved_count', { 0: String(ids.length) }),
        severity: NotificationSeverity.SUCCESS,
        showIcon: false,
        duration: TRASH_UNDO_MS,
        action:
          ids.length > 0
            ? {
                label: localize('com_ui_undo'),
                onClick: () => {
                  void undo();
                },
              }
            : undefined,
      });
    },
    [localize, queryClient, showToast],
  );
}
