import { useId, useMemo } from 'react';
import { useAtom } from 'jotai';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import { seatRefusal } from '~/data-provider/Letibot/seats';
import { useLetibotProjectsQuery } from '~/data-provider/Letibot/projects';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import ProjectList, { ProjectRowSkeleton } from './List';
import ProjectView from './Project';
import { sortProjects, togglePin } from './model';
import { letibotOpenProjectAtom, letibotPinnedProjectsAtom } from './state';

/**
 * Projects in the sidebar: one row per project across boxes (pinned first, then by activity), and
 * a project's page. Owner-only like the boards: the link is added once the list has answered.
 */
export default function LetibotProjectsPanel() {
  const localize = useLocalize();
  const headingId = useId();
  const endpoint = useLetibotEndpoint();
  const [open, setOpen] = useAtom(letibotOpenProjectAtom);
  const [pinned, setPinned] = useAtom(letibotPinnedProjectsAtom);
  const { data, isLoading, isError, error, refetch } = useLetibotProjectsQuery(endpoint);
  const projects = useMemo(() => sortProjects(data?.projects ?? [], pinned), [data, pinned]);
  const refusal = isError ? seatRefusal(error) : null;

  return (
    <div
      role="region"
      aria-labelledby={headingId}
      data-testid="letibot-projects-panel"
      className="letibot-ident flex h-full w-full flex-col overflow-hidden pt-2"
    >
      {open == null ? (
        <>
          <PanelHeader title={localize('com_ui_letibot_projects')} titleId={headingId} />
          <PanelContent
            isLoading={isLoading}
            isEmpty={projects.length === 0}
            skeleton={
              <ul aria-hidden="true">
                {[0, 1, 2].map((slot) => (
                  <ProjectRowSkeleton key={slot} />
                ))}
              </ul>
            }
            empty={
              <div className="space-y-2 px-3 py-2">
                <p data-testid="letibot-projects-empty" className="text-text-secondary text-xs">
                  {isError
                    ? refusal?.message || localize('com_ui_letibot_projects_failed')
                    : localize('com_ui_letibot_projects_empty')}
                </p>
                {isError && (
                  <button
                    type="button"
                    data-testid="letibot-projects-retry"
                    onClick={() => void refetch()}
                    className="text-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-md px-2 text-xs font-medium underline"
                  >
                    {localize('com_ui_letibot_sessions_retry')}
                  </button>
                )}
              </div>
            }
            className="px-1 pb-3"
          >
            <ProjectList
              projects={projects}
              pinned={pinned}
              onOpen={(name) => setOpen(name)}
              onPin={(name) => setPinned(togglePin(pinned, name))}
            />
          </PanelContent>
        </>
      ) : (
        <ProjectView
          key={open}
          endpoint={endpoint}
          name={open}
          row={projects.find((project) => project.name === open) ?? null}
          headingId={headingId}
          onBack={() => setOpen(null)}
        />
      )}
    </div>
  );
}
