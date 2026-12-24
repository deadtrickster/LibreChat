import React, { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useClearConversationsMutation } from 'librechat-data-provider/react-query';
import {
  OGDialogTemplate,
  Label,
  Button,
  OGDialog,
  OGDialogTrigger,
  Spinner,
} from '@librechat/client';
import type { TDeleteConversationResponse } from 'librechat-data-provider';
import { invalidateConversationLists, useConversationTrashQuery } from '~/data-provider/Trash';
import useTrashUndo from '~/hooks/Conversations/useTrashUndo';
import { clearAllConversationStorage } from '~/utils';
import { useLocalize, useNewConvo } from '~/hooks';

export const ClearChats = () => {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const { newConversation } = useNewConvo();
  const announceDelete = useTrashUndo();
  const clearConvosMutation = useClearConversationsMutation();
  /* Read only while the dialog is open, to word it for the trash or for an immediate delete. */
  const { data: trash } = useConversationTrashQuery(open);
  const retentionDays = trash?.retentionDays ?? 0;

  const clearConvos = () => {
    clearConvosMutation.mutate(
      {},
      {
        onSuccess: (data) => {
          const response = data as TDeleteConversationResponse | undefined;
          if (response?.trashed !== true) {
            clearAllConversationStorage();
          }
          newConversation();
          invalidateConversationLists(queryClient);
          announceDelete(response);
        },
      },
    );
  };

  return (
    <div className="flex items-center justify-between">
      <Label id="clear-all-chats-label">{localize('com_nav_clear_all_chats')}</Label>
      <OGDialog open={open} onOpenChange={setOpen}>
        <OGDialogTrigger asChild>
          <Button
            aria-labelledby="clear-all-chats-label"
            variant="destructive-soft"
            onClick={() => setOpen(true)}
          >
            {localize('com_ui_delete')}
          </Button>
        </OGDialogTrigger>
        <OGDialogTemplate
          showCloseButton={false}
          title={localize('com_nav_confirm_clear')}
          className="max-w-[28.125rem]"
          main={
            <Label className="break-words">
              {retentionDays > 0
                ? localize('com_nav_clear_conversation_trash_message', {
                    0: String(retentionDays),
                  })
                : localize('com_nav_clear_conversation_confirm_message')}
            </Label>
          }
          selection={{
            selectHandler: clearConvos,
            selectClasses:
              'bg-surface-destructive text-text-on-status transition-all duration-200 hover:bg-surface-destructive-hover',
            selectText: clearConvosMutation.isLoading ? <Spinner /> : localize('com_ui_delete'),
          }}
        />
      </OGDialog>
    </div>
  );
};
