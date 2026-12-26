import { PausedQuestion } from '@librechat/chat/components';
import type { PausedQuestionProps } from '@librechat/chat/components';
import { useChatApprovalHost } from './ApprovalContext';

/** The ask card for views outside a message, such as a response review: the chat package's card
 *  with this app's resume host. Composer text is always a prompt, so the card is answered on the
 *  card alone. */
export default function AskUserQuestion(
  props: Omit<PausedQuestionProps, 'answerMode' | 'resumeHost'>,
) {
  const resumeHost = useChatApprovalHost();
  return <PausedQuestion {...props} resumeHost={resumeHost} />;
}
