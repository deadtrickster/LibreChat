import { useSetAtom } from 'jotai';
import { FolderKanban } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { PROJECTS_PATH, isPlainClick } from '~/components/Projects/links';
import { useLetibotModelProjects } from '~/data-provider/Letibot/projects';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { activePanelAtom } from '~/Providers/ActivePanelContext';
import { LETIBOT_PROJECTS_PANEL } from './SidebarRows';
import { letibotOpenProjectAtom } from './state';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/**
 * The header's session picker as the last crumb after its project: "letibot › artifacts@box". The
 * project crumb opens the project; under width pressure it shortens to its icon before the session
 * handle shortens. A session with no project is the picker alone.
 */
export default function LetibotBreadcrumb({
  endpoint,
  model,
  className,
  children,
}: {
  endpoint?: string | null;
  model?: string | null;
  /** The share of the header row the picker had on its own. */
  className?: string;
  /** The session picker; this component carries its `header-model-selector` box. */
  children: ReactNode;
}) {
  const localize = useLocalize();
  const projects = useLetibotModelProjects(endpoint ?? '');
  const setOpen = useSetAtom(letibotOpenProjectAtom);
  const setActive = useSetAtom(activePanelAtom);
  const { setSidebarOpen } = useSidebarToggle();
  const project = model ? (projects.data?.[model] ?? '').trim() : '';

  if (project === '') {
    return (
      <div data-testid="header-model-selector" className={className}>
        {children}
      </div>
    );
  }
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainClick(event)) {
      return;
    }
    event.preventDefault();
    setOpen(project);
    setActive(LETIBOT_PROJECTS_PANEL);
    setSidebarOpen(true);
  };
  return (
    <nav aria-label={localize('com_ui_breadcrumb')} className={cn('flex', className)}>
      <ol className="m-0 flex w-full min-w-0 list-none items-center gap-0.5 p-0">
        <li className="flex min-w-10 shrink-[1000] items-center">
          <a
            href={PROJECTS_PATH}
            onClick={open}
            data-testid="header-project-crumb"
            title={project}
            aria-label={localize('com_ui_letibot_open_project', { 0: project })}
            className="text-text-secondary hover:text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary rounded-theme-control flex h-10 max-w-full min-w-10 items-center justify-center gap-1.5 px-2 text-sm font-medium outline-hidden focus-visible:ring-2 md:[@media(pointer:fine)]:h-9"
          >
            <FolderKanban className="size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{project}</span>
          </a>
        </li>
        <li aria-hidden="true" className="text-text-tertiary shrink-0 text-sm">
          ›
        </li>
        <li aria-current="page" className="flex min-w-0 flex-auto items-center">
          <div data-testid="header-model-selector" className="w-full min-w-0">
            {children}
          </div>
        </li>
      </ol>
    </nav>
  );
}
