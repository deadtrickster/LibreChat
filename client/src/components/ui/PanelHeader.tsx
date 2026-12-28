import { useId } from 'react';
import type { ReactNode } from 'react';
import {
  WorkspaceActions,
  WorkspaceSearch,
  useWorkspace,
} from '~/components/Workspace/presentation';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import { cn } from '~/utils';

/**
 * The head of a side panel, and the reason every panel reads the same way: a title,
 * the one thing this panel creates, then the field that narrows what is below.
 *
 * The title and the create action share a row so the search keeps the full width, and
 * the whole header stays out of the scroll. A panel with nothing to create passes no
 * `action`; a list short enough to read at a glance passes no `search`.
 *
 * In the full-page workspace the page header already names the section and carries its
 * search and actions, so the title stays only as the region's label.
 *
 * `titleId` is handed back so the panel's landmark can point `aria-labelledby` at this
 * heading instead of repeating the same words in an `aria-label`, which a screen reader
 * would otherwise announce twice on entering the region.
 */
export default function PanelHeader({
  title,
  titleId,
  action,
  admin,
  search,
  children,
  className,
  page = false,
  meta,
}: {
  title: string;
  /** Pass the id the surrounding region references, so the two cannot drift. */
  titleId?: string;
  action?: ReactNode;
  /** Admin settings trigger. Only the full-page workspace shows it here; the sidebar
   *  keeps it in the panel footer, so pass it unconditionally. */
  admin?: ReactNode;
  search?: ReactNode;
  /** Controls that belong to this panel alone, below the search. */
  children?: ReactNode;
  className?: string;
  /** A page inside the panel (one project, one seat): the switcher names only the panel, so the
   *  page's own title stays visible in the phone drawer too. */
  page?: boolean;
  /** What stands beside a page's title, such as a seat's live state. */
  meta?: ReactNode;
}) {
  const fallbackId = useId();
  const workspace = useWorkspace();
  /* In the phone drawer the switcher above already names the panel: the heading stays for
     screen readers and the row only holds an action. */
  const inDrawer = useDrawerViewport() && !page;

  if (workspace) {
    return (
      <>
        {/* The page's h1 is the header bar's; this only names the region. Kept outside
          the controls wrapper so a panel without controls adds no gap above its list. A page
          inside the section (one seat) is not named by the bar, so its title shows. */}
        {page ? (
          <div className="flex min-w-0 shrink-0 items-center gap-2 px-3 pb-2">
            <h2
              id={titleId ?? fallbackId}
              className="text-text-primary min-w-0 truncate text-sm font-medium"
            >
              {title}
            </h2>
            {meta}
          </div>
        ) : (
          <span id={titleId ?? fallbackId} className="sr-only">
            {title}
          </span>
        )}
        <WorkspaceActions>
          {admin}
          {action}
        </WorkspaceActions>
        {search && (
          <WorkspaceSearch>
            <div className="min-w-0 flex-1">{search}</div>
          </WorkspaceSearch>
        )}
        {Boolean(children) && (
          <div className={cn('shrink-0 space-y-4 pb-5', className)}>{children}</div>
        )}
      </>
    );
  }

  const heading = inDrawer ? (
    <h2
      id={titleId ?? fallbackId}
      className="text-text-primary sr-only truncate text-sm font-medium"
    >
      {title}
    </h2>
  ) : (
    <div className="flex min-w-0 items-center gap-2">
      <h2 id={titleId ?? fallbackId} className="text-text-primary truncate text-sm font-medium">
        {title}
      </h2>
      {meta}
    </div>
  );

  return (
    <div className={cn('shrink-0 space-y-2 px-3 pb-2', className)}>
      <div
        className={cn(
          'flex items-center justify-between gap-2',
          inDrawer && action == null ? 'h-0' : 'h-9',
        )}
      >
        {heading}
        {action}
      </div>
      {search && <div>{search}</div>}
      {children}
    </div>
  );
}
