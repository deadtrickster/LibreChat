import { cn } from '@librechat/client';
import type { ReactNode } from 'react';
import { floatingFooterClasses, revealOnRowHoverClasses, messageFooterClasses } from './styles';
import type { StreamProgress } from './Elapsed';
import Elapsed, { shouldShowElapsed } from './Elapsed';
import SiblingSwitch from './SiblingSwitch';
import SubRow from './SubRow';

/** What a message row's footer needs: the row's place in its thread and its toolbar. */
export type MessageFooterProps = {
  /** The pane the row renders in. */
  index: number;
  isSubmitting: boolean;
  isLatestMessage: boolean;
  isCreatedByUser?: boolean;
  /** Whether the row sits on the user's side, which aligns the footer to the end. */
  isUserSide: boolean;
  /** Whether the sibling navigation sits at the outer edge, after the toolbar. */
  siblingsLast?: boolean;
  siblingIdx?: number;
  siblingCount?: number;
  setSiblingIdx?: ((value: number) => void) | null;
  /** The row's hover actions (the package's `HoverButtons`). */
  toolbar: ReactNode;
  /** What the streaming reply holds so far, for the wait and stall hints. */
  progress?: StreamProgress;
  /** What the live reply waits on, kept in this row beside the elapsed time. */
  status?: ReactNode;
};

/** A message row's footer: elapsed time while it streams, sibling navigation and the toolbar. */
export default function MessageFooter({
  index,
  isSubmitting,
  isLatestMessage,
  isCreatedByUser,
  isUserSide,
  siblingsLast = false,
  siblingIdx,
  siblingCount,
  setSiblingIdx,
  toolbar,
  progress,
  status,
}: MessageFooterProps): ReactNode {
  /* An earlier row's actions only show on hover: on a pointer screen they float under the row
     instead of holding an empty band between turns. Sibling arrows stay in place: always drawn. */
  const floating = !isLatestMessage && (siblingCount ?? 1) <= 1;
  return (
    <SubRow
      classes={cn(
        messageFooterClasses,
        isUserSide && 'justify-end',
        floating && floatingFooterClasses,
      )}
    >
      {/* The reading holds the column start: it takes over the slot the streaming
          dot vacates, so the retry navigation beside it, whose width the footer
          reserves whether or not hover has revealed it, must never push the
          timer inboard of that column. */}
      {shouldShowElapsed({
        isSubmitting,
        isLatestMessage,
        isCreatedByUser,
        siblingIdx,
        siblingCount,
      }) && (
        <>
          <Elapsed index={index} progress={progress} />
          {status}
        </>
      )}
      {/* A user turn is right-aligned, so its retry navigation can belong at the
          outer edge under the bubble rather than inboard of the actions.

          While the answer is generating every other action is withheld, which
          would otherwise leave this counter sitting alone under a half-written
          response. It reveals on hover there, like the actions it sits with. */}
      <SiblingSwitch
        siblingIdx={siblingIdx}
        siblingCount={siblingCount}
        setSiblingIdx={setSiblingIdx}
        className={cn(
          siblingsLast && 'order-last',
          isSubmitting && isLatestMessage && revealOnRowHoverClasses,
        )}
      />
      {toolbar}
    </SubRow>
  );
}
