import { useMemo } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { FolderKanban } from 'lucide-react';
import { useLocalize } from '~/hooks';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import { useLetibotProjectsQuery } from '~/data-provider/Letibot/projects';
import { activePanelAtom } from '~/Providers/ActivePanelContext';
import { sortProjects } from './model';
import { letibotOpenProjectAtom, letibotPinnedProjectsAtom } from './state';

/** How many head projects the chats list shows before "All letibot projects". */
export const SIDEBAR_PROJECTS = 8;

export const LETIBOT_PROJECTS_PANEL = 'letibot-projects';

/** The head's projects for the chats list's Projects section; empty until the head answers. */
export function useLetibotSidebarProjects() {
  const endpoint = useLetibotEndpoint();
  const pinned = useAtomValue(letibotPinnedProjectsAtom);
  const { data, isSuccess } = useLetibotProjectsQuery(endpoint, { enabled: endpoint !== '' });
  return useMemo(
    () => (isSuccess ? sortProjects(data?.projects ?? [], pinned) : []),
    [isSuccess, data, pinned],
  );
}

/**
 * The head's projects as rows of the chats list's Projects section, so an owner finds them where
 * the word Projects already is. A row opens the project in the Projects panel.
 */
export default function LetibotSidebarProjects() {
  const localize = useLocalize();
  const projects = useLetibotSidebarProjects();
  const setOpen = useSetAtom(letibotOpenProjectAtom);
  const setActive = useSetAtom(activePanelAtom);

  if (projects.length === 0) {
    return null;
  }
  const show = (name: string | null) => {
    setOpen(name);
    setActive(LETIBOT_PROJECTS_PANEL);
  };
  return (
    <>
      {projects.slice(0, SIDEBAR_PROJECTS).map((project) => (
        <li
          key={project.name}
          data-testid="sidebar-letibot-project"
          data-project={project.name}
          className="max-w-full min-w-0 list-none"
        >
          <button
            type="button"
            onClick={() => show(project.name)}
            className="hover:bg-surface-hover focus-visible:ring-text-primary flex w-full max-w-full min-w-0 items-center gap-2 rounded-lg py-1.5 ps-1.5 pe-2 text-start outline-hidden focus-visible:ring-2 focus-visible:ring-inset max-md:min-h-10"
          >
            <FolderKanban className="text-text-secondary h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="max-w-full min-w-0 flex-1 truncate">{project.name}</span>
            {project.live > 0 && (
              <span
                data-testid="sidebar-letibot-project-live"
                className="text-text-secondary shrink-0 text-xs tabular-nums"
              >
                {localize('com_ui_letibot_projects_live', { count: project.live })}
              </span>
            )}
          </button>
        </li>
      ))}
      {projects.length > SIDEBAR_PROJECTS && (
        <li className="list-none">
          <button
            type="button"
            data-testid="sidebar-letibot-projects-all"
            onClick={() => show(null)}
            className="hover:bg-surface-hover text-text-secondary focus-visible:ring-text-primary flex w-full items-center rounded-lg py-1.5 ps-1.5 text-start text-xs outline-hidden focus-visible:ring-2 focus-visible:ring-inset max-md:min-h-10"
          >
            {localize('com_ui_letibot_projects_all')}
          </button>
        </li>
      )}
    </>
  );
}
