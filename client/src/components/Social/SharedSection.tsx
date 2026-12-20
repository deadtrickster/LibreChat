import { memo, useId } from 'react';
import { Users } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { MouseEvent } from 'react';
import { useSharedConversationsQuery } from 'librechat-data-provider/react-query';
import { useSocialEnabled } from '~/data-provider/Social';
import { useAuthContext, useLocalize } from '~/hooks';
import { cn } from '~/utils';

/** Conversations other people invited this user to. Their owners' rows live in the owners' lists. */
function SharedSection({ toggleNav }: { toggleNav: (afterSlide?: () => void) => void }) {
  const localize = useLocalize();
  const headingId = useId();
  const navigate = useNavigate();
  const { conversationId: current } = useParams();
  const enabled = useSocialEnabled();
  const { data = [] } = useSharedConversationsQuery({ enabled });
  const { user } = useAuthContext();
  const shared = data.filter((c) => c.owner !== user?.id);

  if (!enabled || shared.length === 0) {
    return null;
  }

  const open = (e: MouseEvent<HTMLAnchorElement>, conversationId: string) => {
    if (e.ctrlKey || e.metaKey) {
      return;
    }
    e.preventDefault();
    toggleNav(() => navigate(`/c/${conversationId}`));
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col px-3 pt-3 text-sm">
      <h2 id={headingId} className="text-text-secondary px-2 py-1 text-xs font-semibold">
        {localize('com_social_shared_with_me')}
      </h2>
      <ul className="m-0 list-none p-0">
        {shared.map((c) => {
          const title = c.title || localize('com_ui_untitled');
          const active = c.conversationId === current;
          return (
            <li key={c.conversationId} className="list-none">
              <Link
                to={`/c/${c.conversationId}`}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => open(e, c.conversationId)}
                className={cn(
                  'text-text-primary flex h-12 w-full items-center gap-2 rounded-lg px-2 md:h-9',
                  active ? 'bg-surface-nav-selected' : 'hover:bg-surface-nav-hover',
                )}
              >
                <Users className="icon-sm text-text-secondary shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{title}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default memo(SharedSection);
