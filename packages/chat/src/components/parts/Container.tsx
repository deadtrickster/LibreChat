import type { TMessage } from 'librechat-data-provider';
import MessageQuotes from './MessageQuotes';
import SkillPills from './SkillPills';

/** Text after a tool run or a card (media, diffs) adds to the card's own bottom margin, so the two never touch.
 *  Text after a note line keeps a paragraph's gap from it. */
const Container = ({
  children,
  message,
}: {
  children: React.ReactNode;
  message?: TMessage;
}): React.ReactElement => (
  <div
    data-message-text
    className="flex min-h-[1.25rem] flex-col items-start gap-3 overflow-visible [[data-card]+&]:mt-2 [[data-fold-root]+&]:mt-2 [[data-message-text]+&]:mt-5 [[data-note-line]+&]:mt-1.5"
    dir="auto"
  >
    {message?.isCreatedByUser === true && (
      <>
        <MessageQuotes quotes={message.quotes} />
        <SkillPills skills={message.alwaysAppliedSkills} source="always-apply" />
        <SkillPills skills={message.manualSkills} source="manual" />
      </>
    )}
    {children}
  </div>
);

export default Container;
