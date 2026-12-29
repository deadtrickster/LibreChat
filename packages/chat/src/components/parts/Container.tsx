import type { TMessage } from 'librechat-data-provider';
import MessageQuotes from './MessageQuotes';
import SkillPills from './SkillPills';

/** A block of text; the space around it comes from the reply's table (`data-reply-flow`). */
const Container = ({
  children,
  message,
}: {
  children: React.ReactNode;
  message?: TMessage;
}): React.ReactElement => (
  <div
    data-message-text
    className="flex min-h-[1.25rem] flex-col items-start gap-3 overflow-visible"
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
