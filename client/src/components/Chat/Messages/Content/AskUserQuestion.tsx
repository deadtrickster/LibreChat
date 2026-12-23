import { AskUserQuestion as Question } from '@librechat/chat/components';
import type { ComponentProps } from 'react';
import { useApprovalContext, useResumeSubmit } from './ApprovalContext';

type QuestionProps = ComponentProps<typeof Question>;

/** The app's ask card: answered on the card itself, with the draft the approval host keeps. */
export default function AskUserQuestion(
  props: Omit<
    QuestionProps,
    'answerMode' | 'submitAskAnswer' | 'getAskAnswerDraft' | 'setAskAnswerDraft'
  >,
) {
  const { getAskAnswerDraft, setAskAnswerDraft } = useApprovalContext();
  const { submitAskAnswer } = useResumeSubmit();
  return (
    <Question
      {...props}
      submitAskAnswer={submitAskAnswer}
      getAskAnswerDraft={getAskAnswerDraft}
      setAskAnswerDraft={setAskAnswerDraft}
    />
  );
}
