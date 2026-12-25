import {
  memo,
  useRef,
  useEffect,
  forwardRef,
  useCallback,
  useLayoutEffect,
  useMemo,
  RefAttributes,
  ForwardRefExoticComponent,
} from 'react';
import DOMPurify from 'dompurify';
import * as Ariakit from '@ariakit/react';
import { AnimatePresence, motion } from 'framer-motion';
import type { FocusOutline } from './Focus';
import { useDialogDepth, usePopoverZIndex } from './OriginalDialog';
import { focusOutlineVariants } from './Focus';
import { cn, resolveSide } from '~/utils';
import './Tooltip.css';

interface TooltipAnchorProps extends Ariakit.TooltipAnchorProps {
  focusOutline?: FocusOutline;
  role?: string;
  className?: string;
  description: string;
  enableHTML?: boolean;
  portalElement?: Ariakit.TooltipProps['portalElement'];
  /** Overrides the popup's z-index, for anchors inside a host layer above the default. */
  zIndex?: number;
  side?: 'top' | 'bottom' | 'left' | 'right';
}

/**
 * Isolated component that subscribes to tooltip store state independently,
 * so the anchor element never re-renders when the tooltip mounts/unmounts.
 */
const TooltipPopup = memo(function TooltipPopup({
  store,
  description,
  enableHTML,
  portalElement,
  zIndex,
}: {
  store: Ariakit.TooltipStore;
  description: string;
  enableHTML: boolean;
  portalElement?: Ariakit.TooltipProps['portalElement'];
  zIndex?: number;
}) {
  const mounted = Ariakit.useStoreState(store, (state) => state.mounted);
  const placement = Ariakit.useStoreState(store, (state) => state.placement);

  /** An anchor that slides off screen (a closing drawer, a route change) takes its tooltip with
   *  it; otherwise the label stays pinned to the screen's edge with nothing under the pointer. */
  useEffect(() => {
    const anchor = store.getState().anchorElement;
    if (mounted !== true || anchor == null || typeof IntersectionObserver === 'undefined') {
      return;
    }
    /* Half on screen counts as gone: a drawer that slid shut can leave a sliver of its edge. */
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry != null && (!entry.isIntersecting || entry.intersectionRatio < 0.5)) {
          store.hide();
        }
      },
      { threshold: [0, 0.5, 1] },
    );
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [mounted, store]);
  /** Tooltips portal to body at z-150, which nested dialogs (z 200+) cover —
   * inside a dialog, borrow the popover's depth-aware z-index; outside, keep
   * the stylesheet default so tooltips never outrank freshly opened dialogs. */
  const dialogDepth = useDialogDepth();
  const popoverZIndex = usePopoverZIndex();
  const resolvedZIndex = zIndex ?? (dialogDepth > 0 ? popoverZIndex : undefined);

  const sanitizer = useMemo(() => {
    const instance = DOMPurify();
    instance.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName && node.tagName === 'A') {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    });
    return instance;
  }, []);

  const sanitizedHTML = useMemo(() => {
    if (!enableHTML) {
      return '';
    }
    try {
      return sanitizer.sanitize(description, {
        ALLOWED_TAGS: ['a', 'strong', 'b', 'em', 'i', 'br', 'code'],
        ALLOWED_ATTR: ['href', 'class', 'target', 'rel'],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
      });
    } catch (error) {
      console.error('Sanitization failed', error);
      return description;
    }
  }, [enableHTML, description, sanitizer]);

  const { x, y } = useMemo(() => {
    const dir = placement.split('-')[0];
    switch (dir) {
      case 'top':
        return { x: 0, y: -8 };
      case 'bottom':
        return { x: 0, y: 8 };
      case 'left':
        return { x: -8, y: 0 };
      case 'right':
        return { x: 8, y: 0 };
      default:
        return { x: 0, y: 0 };
    }
  }, [placement]);

  return (
    <AnimatePresence>
      {mounted === true && (
        <Ariakit.Tooltip
          gutter={4}
          alwaysVisible
          portalElement={portalElement}
          className="tooltip"
          render={
            <motion.div
              style={resolvedZIndex != null ? { zIndex: resolvedZIndex } : undefined}
              initial={{ opacity: 0, x, y }}
              animate={{ opacity: 1, x: 0, y: 0 }}
              /* Leaving is quick: tabbing down the rail otherwise left a stack of fading labels. */
              exit={{ opacity: 0, x, y, transition: { duration: 0.05 } }}
            />
          }
        >
          <Ariakit.TooltipArrow />
          {enableHTML ? (
            <div
              dangerouslySetInnerHTML={{
                __html: sanitizedHTML,
              }}
            />
          ) : (
            description
          )}
        </Ariakit.Tooltip>
      )}
    </AnimatePresence>
  );
});

/** How long after a touch the emulated mouse events of that tap keep arriving. */
const TOUCH_HOVER_MS = 1000;

export const TooltipAnchor: ForwardRefExoticComponent<
  Omit<TooltipAnchorProps, 'ref'> & RefAttributes<HTMLDivElement>
> = forwardRef<HTMLDivElement, TooltipAnchorProps>(function TooltipAnchor(
  {
    description,
    side = 'top',
    className,
    focusOutline,
    role,
    enableHTML = false,
    portalElement,
    zIndex,
    onKeyDown,
    onClick,
    onPointerDown,
    showOnHover = true,
    tabIndex,
    ...props
  },
  ref,
) {
  const tooltip = Ariakit.useTooltipStore({ placement: side });

  /**
   * A tap fires emulated mouse events after it, which read as a hover that never ends: the label
   * stayed on screen after the page under it changed. Hover opens only for a real mouse, and a
   * tap closes whatever is open.
   */
  const touchedAt = useRef(0);
  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      onPointerDown?.(event);
      if (event.pointerType !== 'mouse') {
        touchedAt.current = Date.now();
      }
    },
    [onPointerDown],
  );
  const handleShowOnHover = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      if (Date.now() - touchedAt.current < TOUCH_HOVER_MS) {
        return false;
      }
      return typeof showOnHover === 'function' ? showOnHover(event) : showOnHover;
    },
    [showOnHover],
  );
  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      onClick?.(event);
      if (Date.now() - touchedAt.current < TOUCH_HOVER_MS) {
        tooltip.hide();
      }
    },
    [onClick, tooltip],
  );

  /** `side` is physical; resolve it against the anchor's own direction so `right` stays the
   *  inline-end side in an RTL layout without every caller having to know. The selector re-runs
   *  on every store change, opening included, so a language switch that flips the direction
   *  without remounting is still picked up. Selecting the resolved side, not the anchor element,
   *  keeps each anchor to one render on mount: message rows mount hundreds of them at once. */
  const placement = Ariakit.useStoreState(tooltip, (state) =>
    resolveSide(side, state.anchorElement),
  );
  useLayoutEffect(() => {
    tooltip.setState('placement', placement);
  }, [tooltip, placement]);

  /**
   * `role="button"` renders a plain element with no native activation, so Enter and
   * Space must both be handled to match a real button (WCAG 2.1.1). Space is always
   * preventDefault'd (including key-repeat) to suppress page scroll. Activation
   * ignores event.repeat so a held Space does not fire click() repeatedly.
   *
   * Default tabIndex to 0 for role="button" so keyboard users can reach consumers
   * that forget an explicit tabIndex (e.g. MCP card actions). Explicit values win.
   */
  const resolvedTabIndex = role === 'button' ? (tabIndex ?? 0) : tabIndex;

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      onKeyDown?.(event);
      if (role !== 'button' || event.defaultPrevented) {
        return;
      }
      if (event.key !== 'Enter' && event.key !== ' ') {
        return;
      }
      event.preventDefault();
      if (event.repeat) {
        return;
      }
      event.currentTarget.click();
    },
    [role, onKeyDown],
  );

  return (
    <Ariakit.TooltipProvider store={tooltip} hideTimeout={0}>
      <Ariakit.TooltipAnchor
        {...props}
        ref={ref}
        role={role}
        tabIndex={resolvedTabIndex}
        onKeyDown={handleKeyDown}
        onClick={handleClick}
        onPointerDown={handlePointerDown}
        showOnHover={handleShowOnHover}
        className={cn('cursor-pointer', focusOutlineVariants({ focusOutline }), className)}
      />
      <TooltipPopup
        store={tooltip}
        description={description}
        enableHTML={enableHTML}
        portalElement={portalElement}
        zIndex={zIndex}
      />
    </Ariakit.TooltipProvider>
  );
});
