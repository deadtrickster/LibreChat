import { memo, useId, useMemo, useState } from 'react';
import { Button, IconButton } from '@librechat/client';
import { ChevronDown, Download, Files } from 'lucide-react';
import { useExpandCollapse } from '@librechat/chat/components';
import type {
  TAttachment,
  TFile,
  WorkspaceChange as WorkspaceChangeMetadata,
} from 'librechat-data-provider';
import { useAttachmentLink } from './LogLink';
import { FileChangesRows } from './FileChangesSummary';
import type { FileChangeRow } from './FileChangesSummary';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

type StatefulWorkspaceAttachment = TAttachment & {
  workspaceChange: WorkspaceChangeMetadata;
};

export function partitionWorkspaceChanges(attachments?: TAttachment[]): {
  inlineAttachments: TAttachment[];
  workspaceChanges: StatefulWorkspaceAttachment[];
} {
  const inlineAttachments: TAttachment[] = [];
  const changesByFile = new Map<string, StatefulWorkspaceAttachment>();

  for (const attachment of attachments ?? []) {
    const change = attachment.workspaceChange;
    if (change?.profile !== 'stateful' || !attachment.filepath) {
      inlineAttachments.push(attachment);
      continue;
    }

    const file = attachment as Partial<TFile> & { agentId?: string };
    const key = file.file_id ?? `${file.agentId ?? ''}:${change.path}`;
    changesByFile.delete(key);
    changesByFile.set(key, attachment as StatefulWorkspaceAttachment);
  }

  return { inlineAttachments, workspaceChanges: Array.from(changesByFile.values()) };
}

const WorkspaceChangeDownload = memo(
  ({ attachment }: { attachment: StatefulWorkspaceAttachment }) => {
    const localize = useLocalize();
    const file = attachment as TFile;
    const path = attachment.workspaceChange.path;
    const filename = path.split('/').pop() || path;
    const { handleDownload } = useAttachmentLink({
      href: attachment.filepath ?? '',
      filename,
      file_id: file.file_id,
      user: file.user,
      source: file.source,
    });

    return (
      <IconButton
        onClick={(event) => void handleDownload(event)}
        label={`${localize('com_ui_download')} ${filename}`}
        title={localize('com_ui_download')}
        variant="ghost"
        size="sm"
        shape="square"
        className="text-text-secondary shrink-0"
      >
        <Download className="size-4" aria-hidden="true" />
      </IconButton>
    );
  },
);

WorkspaceChangeDownload.displayName = 'WorkspaceChangeDownload';

export default function WorkspaceChanges({
  attachments,
}: {
  attachments: StatefulWorkspaceAttachment[];
}) {
  const localize = useLocalize();
  const panelId = useId();
  const [isExpanded, setIsExpanded] = useState(false);
  const { style, ref } = useExpandCollapse(isExpanded);
  const count = attachments.length;
  const countLabel = localize(count === 1 ? 'com_ui_one_file_changed' : 'com_ui_n_files_changed', {
    0: String(count),
  });
  const summary = useMemo(
    () => attachments.map((attachment) => attachment.workspaceChange.path).join(', '),
    [attachments],
  );
  /** The same rows a remote session's files fence draws; a workspace file brings its own download. */
  const rows = useMemo<FileChangeRow[]>(
    () =>
      attachments.map((attachment) => ({
        path: attachment.workspaceChange.path,
        created: attachment.workspaceChange.operation === 'created',
        trailing: <WorkspaceChangeDownload attachment={attachment} />,
      })),
    [attachments],
  );

  if (count === 0) {
    return null;
  }

  return (
    <div className="my-2 max-w-xl">
      <Button
        variant="disclosure"
        aria-expanded={isExpanded}
        aria-controls={panelId}
        aria-label={`${localize('com_ui_workspace_changes')}: ${countLabel}`}
        onClick={() => setIsExpanded((previous) => !previous)}
        className="text-text-secondary max-w-full py-1 pr-2 font-normal"
      >
        <Files className="size-4 shrink-0" aria-hidden="true" />
        <span className="shrink-0 font-medium">{localize('com_ui_workspace_changes')}</span>
        <span className="min-w-0 truncate text-xs" title={summary}>
          {'— '}
          {countLabel}
        </span>
        <ChevronDown
          className={cn(
            'size-4 shrink-0 transition-transform duration-200 ease-out',
            isExpanded && 'rotate-180',
          )}
          aria-hidden="true"
        />
      </Button>
      <div id={panelId} style={style} inert={!isExpanded ? '' : undefined}>
        <div className="overflow-hidden" ref={ref} aria-hidden={!isExpanded}>
          <div className="mt-1">
            <FileChangesRows rows={rows} />
          </div>
        </div>
      </div>
    </div>
  );
}
