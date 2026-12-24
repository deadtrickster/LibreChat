import { Link } from 'react-router-dom';
import { LayoutGrid } from 'lucide-react';
import { Button, TooltipAnchor } from '@librechat/client';
import { RailText, useLongPressLabel } from '~/components/UnifiedSidebar/RailLabel';
import useDirection, { inlineSide } from '~/hooks/Nav/useDirection';
import { useLocalize, useShowMarketplace } from '~/hooks';
import { cn } from '~/utils';

interface AgentMarketplaceButtonProps {
  /** Which way the tooltip opens: the desktop rail is a left edge, the mobile
   *  drawer header is a top edge. Ignored by the `row` layout, which has no
   *  tooltip to place. */
  side?: 'right' | 'bottom';
  /** Mobile dismisses the drawer on navigation; the desktop rail stays put. */
  onNavigate?: () => void;
  /**
   * `icon` is the rail's square, labelled by a tooltip. `row` is a full-width
   * entry carrying its own label, for the mobile drawer: an icon in a header
   * strip is the easiest thing there to miss, and the list it now heads is
   * where someone already looks for somewhere to go.
   */
  layout?: 'icon' | 'row';
  /** The rail's label row: the icon's word under it. */
  labelled?: boolean;
}

/** Agent Marketplace entry in the sidebar. Self-gated on marketplace
 *  permissions, so a deployment without access is left with no gap. */
export default function AgentMarketplaceButton({
  side = 'right',
  onNavigate,
  layout = 'icon',
  labelled = false,
}: AgentMarketplaceButtonProps) {
  const localize = useLocalize();
  const showAgentMarketplace = useShowMarketplace();
  const label = localize('com_agents_marketplace');
  const { handlers, peek } = useLongPressLabel(label, inlineSide(useDirection(), 'end'));

  if (!showAgentMarketplace) {
    return null;
  }

  const isRow = layout === 'row';
  const railSize = labelled ? 'rail-labelled' : 'rail';

  /** Composed through the shared button so the focus ring, hover fill and theme
   *  timing come from the primitive rather than being restated: a hand-rolled
   *  version of this had no focus ring at all. `asChild` keeps it a router Link,
   *  so modifier- and middle-clicks still open the marketplace in a new tab, and
   *  those stay on the current page and so must not dismiss. */
  const button = (
    <Button
      asChild
      variant="nav"
      size={isRow ? 'row' : railSize}
      className={cn(
        'shrink-0',
        isRow && 'w-full justify-start',
        !isRow && 'select-none [-webkit-touch-callout:none]',
      )}
    >
      <Link
        to="/agents"
        data-testid="nav-agents-marketplace-button"
        aria-label={isRow ? undefined : label}
        {...(isRow ? {} : handlers)}
        onClick={(event) => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
            return;
          }
          onNavigate?.();
        }}
      >
        <LayoutGrid className="text-text-primary h-5 w-5 shrink-0" aria-hidden="true" />
        {isRow && (
          <span className="text-text-primary min-w-0 truncate text-sm font-medium">{label}</span>
        )}
        {!isRow && labelled && <RailText text={localize('com_nav_rail_marketplace')} />}
      </Link>
    </Button>
  );

  if (isRow) {
    return button;
  }

  return (
    <>
      <TooltipAnchor side={side} description={label} render={button} />
      {peek}
    </>
  );
}
