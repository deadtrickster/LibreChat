import { useMemo, useState } from 'react';
import { ArchiveRestore, Check, Trash2 } from 'lucide-react';
import {
  Button,
  OGDialog,
  OGDialogContent,
  OGDialogHeader,
  OGDialogTitle,
  OGDialogTemplate,
  Spinner,
  useToastContext,
} from '@librechat/client';
import type { RefObject } from 'react';
import type { TTrashedConversation } from 'librechat-data-provider';
import {
  useConversationTrashQuery,
  useDeleteTrashedConversationsMutation,
  useEmptyTrashMutation,
  useRestoreConversationsMutation,
} from '~/data-provider/Trash';
import { NotificationSeverity } from '~/common';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

const DAY_MS = 24 * 60 * 60 * 1000;

type Confirm = { kind: 'delete'; ids: string[]; title?: string } | { kind: 'empty' } | null;

/** Whole days until the purge, rounded up; 0 means it goes within a day. */
export function daysUntilPurge(purgeAt: string | null, now = Date.now()): number | null {
  if (purgeAt == null) {
    return null;
  }
  const at = new Date(purgeAt).getTime();
  if (Number.isNaN(at)) {
    return null;
  }
  const left = at - now;
  return left <= DAY_MS ? 0 : Math.ceil(left / DAY_MS);
}

/** A checkbox with a 40px target around a 16px box, so a thumb can hit it on a phone. */
function SelectBox({
  checked,
  onToggle,
  label,
  testId,
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      data-testid={testId}
      className="focus-visible:ring-text-primary flex h-10 w-10 shrink-0 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:outline-hidden"
    >
      <span
        aria-hidden="true"
        className={cn(
          'flex h-4 w-4 items-center justify-center rounded-sm border',
          checked
            ? 'border-text-primary bg-text-primary text-surface-primary'
            : 'border-border-heavy',
        )}
      >
        {checked && <Check className="h-3 w-3" strokeWidth={3} />}
      </span>
    </button>
  );
}

function TrashRow({
  row,
  selected,
  busy,
  onToggle,
  onRestore,
  onDelete,
}: {
  row: TTrashedConversation;
  selected: boolean;
  busy: boolean;
  onToggle: () => void;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const localize = useLocalize();
  const title = row.title || localize('com_ui_trash_untitled');
  const days = daysUntilPurge(row.purgeAt);
  const deleted = new Date(row.trashedAt).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  return (
    <li
      className="border-border-light flex flex-wrap items-center gap-x-2 gap-y-1 border-b py-2"
      data-testid="trash-row"
      data-conversation-id={row.conversationId}
    >
      <SelectBox
        checked={selected}
        onToggle={onToggle}
        label={localize('com_ui_trash_select', { 0: title })}
      />
      <div className="min-w-0 flex-1 basis-40">
        <div className="text-text-primary truncate text-sm font-medium" title={title}>
          {title}
        </div>
        <div className="text-text-secondary text-xs">
          {localize('com_ui_trash_deleted_on', { 0: deleted })}
          {days != null && (
            <>
              {' · '}
              <span data-testid="trash-purge">
                {days === 0
                  ? localize('com_ui_trash_purge_soon')
                  : localize('com_ui_trash_purge_in', { 0: String(days) })}
              </span>
            </>
          )}
        </div>
      </div>
      <div className="ms-auto flex max-w-full flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          className="min-h-[40px]"
          onClick={onRestore}
          disabled={busy}
          data-testid="trash-restore"
        >
          <ArchiveRestore className="icon-sm" aria-hidden="true" />
          {localize('com_ui_trash_restore')}
        </Button>
        <Button
          variant="destructive-soft"
          className="min-h-[40px]"
          onClick={onDelete}
          disabled={busy}
          data-testid="trash-delete-forever"
        >
          <Trash2 className="icon-sm" aria-hidden="true" />
          {localize('com_ui_trash_delete_forever')}
        </Button>
      </div>
    </li>
  );
}

/** The list of deleted chats: restore, delete forever, or empty it, each forever-delete confirmed. */
export function TrashPanel() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data, isLoading } = useConversationTrashQuery();
  const restore = useRestoreConversationsMutation();
  const deleteForever = useDeleteTrashedConversationsMutation();
  const emptyTrash = useEmptyTrashMutation();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<Confirm>(null);

  const rows = useMemo(() => data?.conversations ?? [], [data]);
  const liveSelection = useMemo(
    () => rows.map((row) => row.conversationId).filter((id) => selected.has(id)),
    [rows, selected],
  );
  const busy = restore.isLoading || deleteForever.isLoading || emptyTrash.isLoading;
  const allSelected = rows.length > 0 && liveSelection.length === rows.length;

  const fail = () =>
    showToast({
      message: localize('com_ui_trash_error'),
      severity: NotificationSeverity.ERROR,
      showIcon: true,
    });
  const clearSelection = (ids: string[]) =>
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.delete(id));
      return next;
    });

  const doRestore = (ids: string[]) =>
    restore.mutate(ids, {
      onSuccess: () => {
        clearSelection(ids);
        showToast({
          message: localize('com_ui_trash_restored'),
          severity: NotificationSeverity.SUCCESS,
          showIcon: false,
        });
      },
      onError: fail,
    });

  const runConfirmed = () => {
    if (confirm == null) {
      return;
    }
    if (confirm.kind === 'empty') {
      emptyTrash.mutate(undefined, {
        onSuccess: () => setSelected(new Set()),
        onError: fail,
      });
    } else {
      const ids = confirm.ids;
      deleteForever.mutate(ids, { onSuccess: () => clearSelection(ids), onError: fail });
    }
    setConfirm(null);
  };

  let confirmText = '';
  if (confirm?.kind === 'empty') {
    confirmText = localize('com_ui_trash_confirm_empty');
  } else if (confirm?.kind === 'delete' && confirm.ids.length === 1) {
    confirmText = localize('com_ui_trash_confirm_delete', { 0: confirm.title ?? '' });
  } else if (confirm?.kind === 'delete') {
    confirmText = localize('com_ui_trash_confirm_delete_count', { 0: String(confirm.ids.length) });
  }

  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.conversationId)));

  if (isLoading) {
    return (
      <div className="flex justify-center p-6">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-col gap-2" data-testid="trash-panel">
      {data != null && data.retentionDays > 0 && (
        <p className="text-text-secondary text-sm">
          {localize('com_ui_trash_retention', { 0: String(data.retentionDays) })}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="text-text-secondary py-8 text-center text-sm" data-testid="trash-empty">
          {localize('com_ui_trash_empty_state')}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <SelectBox
              checked={allSelected}
              onToggle={toggleAll}
              label={localize('com_ui_select_all')}
              testId="trash-select-all"
            />
            {liveSelection.length > 0 && (
              <>
                <Button
                  variant="outline"
                  className="min-h-[40px]"
                  disabled={busy}
                  onClick={() => doRestore(liveSelection)}
                  data-testid="trash-restore-selected"
                >
                  {localize('com_ui_trash_restore_selected')}
                </Button>
                <Button
                  variant="destructive-soft"
                  className="min-h-[40px]"
                  disabled={busy}
                  onClick={() => setConfirm({ kind: 'delete', ids: liveSelection })}
                  data-testid="trash-delete-selected"
                >
                  {localize('com_ui_trash_delete_selected')}
                </Button>
              </>
            )}
            <Button
              variant="destructive"
              className="ms-auto min-h-[40px]"
              disabled={busy}
              onClick={() => setConfirm({ kind: 'empty' })}
              data-testid="trash-empty-all"
            >
              {localize('com_ui_trash_empty')}
            </Button>
          </div>
          <ul className="max-h-[60vh] min-h-0 min-w-0 overflow-y-auto" data-testid="trash-list">
            {rows.map((row) => (
              <TrashRow
                key={row.conversationId}
                row={row}
                busy={busy}
                selected={selected.has(row.conversationId)}
                onToggle={() =>
                  setSelected((prev) => {
                    const next = new Set(prev);
                    if (next.has(row.conversationId)) {
                      next.delete(row.conversationId);
                    } else {
                      next.add(row.conversationId);
                    }
                    return next;
                  })
                }
                onRestore={() => doRestore([row.conversationId])}
                onDelete={() =>
                  setConfirm({
                    kind: 'delete',
                    ids: [row.conversationId],
                    title: row.title || localize('com_ui_trash_untitled'),
                  })
                }
              />
            ))}
          </ul>
        </>
      )}
      <OGDialog open={confirm != null} onOpenChange={(open) => !open && setConfirm(null)}>
        <OGDialogTemplate
          showCloseButton={false}
          title={
            confirm?.kind === 'empty'
              ? localize('com_ui_trash_empty')
              : localize('com_ui_trash_delete_forever')
          }
          className="max-w-[28.125rem]"
          main={
            <p className="text-sm break-words" data-testid="trash-confirm-text">
              {confirmText}
            </p>
          }
          selection={{
            selectHandler: runConfirmed,
            selectClasses:
              'bg-surface-destructive text-text-on-status transition-all duration-200 hover:bg-surface-destructive-hover',
            selectText: localize('com_ui_trash_delete_forever'),
          }}
        />
      </OGDialog>
    </div>
  );
}

export function TrashModal({
  open,
  onOpenChange,
  triggerRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef?: RefObject<HTMLButtonElement | HTMLDivElement | null>;
}) {
  const localize = useLocalize();
  return (
    <OGDialog open={open} onOpenChange={onOpenChange} triggerRef={triggerRef}>
      <OGDialogContent className="w-11/12 max-w-3xl" data-testid="trash-dialog">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_nav_trash')}</OGDialogTitle>
        </OGDialogHeader>
        <TrashPanel />
      </OGDialogContent>
    </OGDialog>
  );
}

/** The Settings > Data row that opens the trash. */
export function TrashSettings() {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center justify-between">
      <span id="trash-settings-label" className="text-sm">
        {localize('com_ui_settings_label_trash')}
      </span>
      <Button
        variant="outline"
        aria-labelledby="trash-settings-label"
        onClick={() => setOpen(true)}
        data-testid="trash-settings-open"
      >
        {localize('com_ui_trash_open')}
      </Button>
      {open && <TrashModal open={open} onOpenChange={setOpen} />}
    </div>
  );
}

export default TrashModal;
