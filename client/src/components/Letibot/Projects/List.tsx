import { useTranslation } from 'react-i18next';
import { Pin, PinOff } from 'lucide-react';
import { Skeleton } from '@librechat/client';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import type { LetibotProject } from '~/data-provider/Letibot/projects';
import { relativeActivity } from '../activity';

export function ProjectRowSkeleton() {
  return (
    <li aria-hidden="true" className="flex items-center gap-2 px-2 py-2">
      <Skeleton className="size-2 rounded-full" />
      <div className="flex-1">
        <Skeleton className="h-3.5 w-1/2 rounded" />
        <Skeleton className="mt-1 h-3 w-2/3 rounded" />
      </div>
    </li>
  );
}

function Count({
  value,
  label,
  testId,
  warn = false,
}: {
  value: number;
  label: string;
  testId: string;
  warn?: boolean;
}) {
  if (value <= 0) {
    return null;
  }
  return (
    <span
      data-testid={testId}
      className={cn(
        'shrink-0 rounded-full px-1.5 text-xs tabular-nums',
        warn
          ? 'bg-status-warning-subtle text-status-warning'
          : 'bg-surface-secondary text-text-secondary',
      )}
    >
      {label}
    </span>
  );
}

function ProjectRow({
  project,
  pinned,
  onOpen,
  onPin,
}: {
  project: LetibotProject;
  pinned: boolean;
  onOpen: (name: string) => void;
  onPin: (name: string) => void;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const boxes = Object.keys(project.folders).length;
  const activity =
    project.last_activity_ms > 0 ? relativeActivity(project.last_activity_ms, i18n.language) : '';
  return (
    <li
      data-testid="letibot-project-row"
      data-project={project.name}
      data-live={project.live > 0}
      data-pinned={pinned}
      className="flex items-center gap-1"
    >
      <button
        type="button"
        onClick={() => onOpen(project.name)}
        className="hover:bg-surface-hover focus-visible:ring-text-primary flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-hidden focus-visible:ring-2"
      >
        <span
          aria-hidden="true"
          className={cn(
            'size-2 shrink-0 rounded-full',
            project.live > 0 ? 'bg-status-success' : 'bg-border-light',
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="text-text-primary truncate text-sm font-medium">{project.name}</span>
            {!project.registered && (
              <span
                data-testid="letibot-project-auto"
                className="text-text-secondary shrink-0 text-xs"
              >
                {localize('com_ui_letibot_projects_auto')}
              </span>
            )}
          </span>
          <span
            data-testid="letibot-project-detail"
            className="text-text-secondary block truncate text-xs"
          >
            {[
              project.live > 0
                ? localize('com_ui_letibot_projects_live', { count: project.live })
                : '',
              localize('com_ui_letibot_projects_boxes', { count: boxes }),
              activity,
            ]
              .filter((part) => part !== '')
              .join(' · ')}
          </span>
        </span>
        <Count
          value={project.open_cards}
          testId="letibot-project-cards"
          warn
          label={localize('com_ui_letibot_projects_cards', { count: project.open_cards })}
        />
        <Count
          value={project.open_rows}
          testId="letibot-project-rows"
          label={localize('com_ui_letibot_projects_rows', { count: project.open_rows })}
        />
      </button>
      <button
        type="button"
        data-testid="letibot-project-pin"
        aria-pressed={pinned}
        aria-label={localize(
          pinned ? 'com_ui_letibot_projects_unpin' : 'com_ui_letibot_projects_pin',
          { name: project.name },
        )}
        onClick={() => onPin(project.name)}
        className={cn(
          'hover:bg-surface-hover focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg outline-hidden focus-visible:ring-2',
          pinned ? 'text-text-primary' : 'text-text-tertiary',
        )}
      >
        {pinned ? (
          <PinOff className="size-4" aria-hidden="true" />
        ) : (
          <Pin className="size-4" aria-hidden="true" />
        )}
      </button>
    </li>
  );
}

export default function ProjectList({
  projects,
  pinned,
  onOpen,
  onPin,
}: {
  projects: LetibotProject[];
  pinned: readonly string[];
  onOpen: (name: string) => void;
  onPin: (name: string) => void;
}) {
  return (
    <ul data-testid="letibot-projects-list" className="space-y-0.5">
      {projects.map((project) => (
        <ProjectRow
          key={project.name}
          project={project}
          pinned={pinned.includes(project.name)}
          onOpen={onOpen}
          onPin={onPin}
        />
      ))}
    </ul>
  );
}
