import { useSetAtom } from 'jotai';
import { FolderKanban } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import type { MouseEvent } from 'react';
import { activePanelAtom } from '~/Providers/ActivePanelContext';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { PANEL_PARAM } from '~/hooks/Nav/usePanelRestore';
import { LETIBOT_PROJECTS_PANEL } from './SidebarRows';
import { letibotOpenProjectAtom } from './state';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/**
 * The header breadcrumb's project crumb: opens the project's page in the Projects panel. The href
 * is the panel's deep link, so a new tab still lands on the Projects panel.
 */
export default function ProjectCrumb({ name, iconOnly }: { name: string; iconOnly: boolean }) {
  const localize = useLocalize();
  const location = useLocation();
  const setOpen = useSetAtom(letibotOpenProjectAtom);
  const setActive = useSetAtom(activePanelAtom);
  const { setSidebarOpen } = useSidebarToggle();
  const label = localize('com_ui_letibot_project_open', { 0: name });

  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    setOpen(name);
    setActive(LETIBOT_PROJECTS_PANEL);
    setSidebarOpen(true);
  };

  return (
    <a
      href={`${location.pathname}?${PANEL_PARAM}=${LETIBOT_PROJECTS_PANEL}`}
      onClick={onClick}
      aria-label={label}
      title={name}
      data-testid="letibot-crumb-project"
      data-icon-only={iconOnly || undefined}
      className={cn(
        /* `!`: a list link is styled by an unlayered `.dark li a` rule that outranks utilities. */
        'letibot-ident text-text-secondary! hover:text-text-primary! hover:bg-surface-hover rounded-theme-control focus-visible:ring-text-primary flex h-9 min-w-9 items-center justify-center gap-1.5 text-sm font-medium no-underline outline-hidden focus-visible:ring-2 max-lg:h-10 max-lg:min-w-10 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:min-w-10',
        iconOnly ? 'px-0' : 'max-w-full px-2',
      )}
    >
      {iconOnly ? (
        <FolderKanban aria-hidden="true" className="size-4 shrink-0" />
      ) : (
        <span className="min-w-0 truncate">{name}</span>
      )}
    </a>
  );
}
