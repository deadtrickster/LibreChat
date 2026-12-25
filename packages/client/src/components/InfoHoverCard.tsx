import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CircleHelpIcon, InfoIcon } from 'lucide-react';
import type { JSX } from 'react/jsx-runtime';
import type { ReactNode } from 'react';
import { HoverCard, HoverCardTrigger, HoverCardPortal, HoverCardContent } from './HoverCard';
/* Relative: client/tsconfig.json also compiles this file, where `~` is the app's own src. */
import { resolveSide } from '../utils/direction';
import { disabledInkClasses } from '../utils/theme';
import { ESide } from '~/common';
import { cn } from '~/utils';

type InfoHoverCardContentProps =
  | {
      /** Plain text hint. Also used as the trigger's accessible name unless `label` is given. */
      text: string;
      /** Rich hint content (e.g. multiple paragraphs). */
      content?: ReactNode;
      /** Accessible name for the trigger button; defaults to `text`. */
      label?: string;
    }
  | {
      text?: undefined;
      /** Rich hint content (e.g. multiple paragraphs). */
      content: ReactNode;
      /** Accessible name for the trigger button. */
      label: string;
    };

export type InfoHoverCardProps = InfoHoverCardContentProps & {
  side?: ESide;
  icon?: 'help' | 'info';
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  contentClassName?: string;
  /** Custom trigger content replacing the stock icon (e.g. a status glyph);
   *  the hover text (or `label`) stays the trigger's accessible name either way. */
  children?: ReactNode;
};

const InfoHoverCard = ({
  side,
  text,
  content,
  label,
  icon = 'help',
  disabled = false,
  onOpenChange,
  className,
  contentClassName,
  children,
}: InfoHoverCardProps): JSX.Element => {
  const [isOpen, setIsOpen] = useState(false);
  const contentId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const dismissedWhileFocusedRef = useRef(false);
  const pointerDownRef = useRef<{ wasOpen: boolean; pointerType: string } | null>(null);
  const touchTapRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    wasOpen: boolean;
    handled: boolean;
  } | null>(null);
  const Icon = icon === 'info' ? InfoIcon : CircleHelpIcon;
  const open = !disabled && isOpen;
  const accessibleName = label ?? text;
  const hasSeparateDescription = content != null || (label != null && label !== text);

  const setOpenState = useCallback(
    (next: boolean) => {
      setIsOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (triggerRef.current?.contains(target) || contentRef.current?.contains(target)) {
        return;
      }
      setOpenState(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      dismissedWhileFocusedRef.current = true;
      setOpenState(false);
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, setOpenState]);

  return (
    <HoverCard
      openDelay={50}
      open={open}
      onOpenChange={(next) => {
        if (disabled) {
          return;
        }
        if (next && dismissedWhileFocusedRef.current) {
          return;
        }
        setOpenState(next);
      }}
    >
      <HoverCardTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          className="focus-visible:ring-focus-control inline-flex cursor-help items-center justify-center rounded-sm focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-hidden max-lg:-m-2.5 max-lg:min-h-10 max-lg:min-w-10"
          /* Up to the tablet width the box is 40px for a finger; the negative margin hands the
             row back the 10px each side, so the label and the row keep their places. */
          onFocus={() => setIsOpen(true)}
          onBlur={() => setIsOpen(false)}
          aria-label={text}
        >
          {children ?? <Icon className="h-4 w-4" aria-hidden="true" />}
        </button>
      </HoverCardTrigger>
      <HoverCardPortal>
        <HoverCardContent
          ref={contentRef}
          id={contentId}
          side={side && resolveSide(side, triggerRef.current)}
          onPointerDownOutside={(event) => {
            if (triggerRef.current?.contains(event.target as Node)) {
              event.preventDefault();
            }
          }}
          onEscapeKeyDown={(event) => {
            event.stopPropagation();
          }}
          className={cn('z-[999] w-80', contentClassName)}
        >
          <div className="text-text-secondary max-h-[80vh] space-y-2 overflow-y-auto text-sm leading-relaxed">
            {content ?? <p>{text}</p>}
          </div>
        </HoverCardContent>
      </HoverCardPortal>
    </HoverCard>
  );
};

export default InfoHoverCard;
