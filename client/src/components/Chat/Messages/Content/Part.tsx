import { memo } from 'react';
import { clickHouseToolInfo } from '@librechat/chat/clickhouse';
import { isAnsweredAskUserQuestionPart, getAskUserQuestionPart } from '@librechat/chat';
import {
  Text,
  Container,
  EmptyText,
  Part as ChatPart,
  partRenderers,
  extendPartRenderers,
} from '@librechat/chat/components';
import { ContentTypes, isCardContentPart } from 'librechat-data-provider';
import type { StoredContentPart, TAttachment } from 'librechat-data-provider';
import type { PartRenderers, ToolRenderer, ToolRenderProps } from '@librechat/chat/components';
import type { ReactNode } from 'react';
/** Registers the key dialog and recovery actions an error part draws through the host. */
import '~/components/Messages/Content/Error/register';
import { LetibotFilesPart, LetibotMediaPart, LetibotNoticePart, LetibotText } from './LetibotParts';
import { ApprovalCardLine, CardPartLine, NativeAskCardLine } from './Card/CardPart';
import { hasLetibotPanel, LetibotToolPayload, WithLetibotExtras } from '~/components/Letibot/ToolExtras';
import { cadRenderLocation } from '~/components/Cad/cadToolResult';
import MessageTextSurface from '~/selection/MessageTextSurface';
import { QuestionCardPart, isCardPart } from './QuestionCard';
import CadToolCall from '~/components/Cad/CadToolCall';
import SentSelection from '~/selection/SentSelection';
import { useChatApprovalHost } from './ApprovalContext';
import type { AppApprovalHooks } from './Parts/slots';
import { fileEditsFromPart } from './Parts/FileDiff';
import { setAppApprovalHooks } from './Parts/slots';
import PacedText from './PacedText';
import './toolCallSlots';

/** A paused tool call resumes through the chat's approval host. Composer text is always a prompt,
 *  so no answer mode is lent to a question: the package draws its card without one. */
setAppApprovalHooks({
  useApprovalResumeHost: useChatApprovalHost,
  useAskAnswerMode: (() => undefined) as unknown as AppApprovalHooks['useAskAnswerMode'],
});

const base = partRenderers();

const renderCad: ToolRenderer = ({
  toolCall,
  toolCallId,
  attachments,
  isSubmitting,
  isLast,
  hideAttachments,
  onToolExpand,
}) => (
  <CadToolCall
    toolCall={toolCall}
    toolCallId={toolCallId}
    stepId={toolCall.stepId}
    attachments={attachments}
    isSubmitting={isSubmitting}
    isLast={isLast}
    hideAttachments={hideAttachments}
    onToolExpand={onToolExpand}
  />
);

/**
 * Any paused agent tool, not just the generic card, carries the approval card's line, so a policy
 * that gates a specialized tool (bash, code, file...) still reaches the pinned card that decides it.
 * Only while the call is unresolved (no output yet).
 */
const wrapTool = (card: ReactNode, props: ToolRenderProps): ReactNode => {
  const { toolCall } = props;
  const pending = toolCall.approval != null && (toolCall.output?.length ?? 0) === 0;
  const extras = <WithLetibotExtras toolCall={toolCall}>{card}</WithLetibotExtras>;
  const framed =
    base.wrapTool?.(extras, pending ? { ...props, toolCall: { ...toolCall, approval: undefined } } : props) ??
    extras;
  if (!pending || toolCall.approval == null) {
    return framed;
  }
  return (
    <>
      {framed}
      <ApprovalCardLine
        approval={toolCall.approval}
        toolCallId={toolCall.id ?? ''}
        args={toolCall.args}
      />
    </>
  );
};

/** The chat package's renderers, with this app's cards, letibot's parts and the tools of a
 *  ClickHouse server drawn with the package's card for them. */
export const renderers: PartRenderers = extendPartRenderers({
  matchToolInfo: clickHouseToolInfo(),
  /** A remote session's call shows its own payload; an edit that names its lines draws them. */
  toolInfoBody: (toolCall) =>
    hasLetibotPanel(toolCall) ? <LetibotToolPayload toolCall={toolCall} /> : undefined,
  fileEdits: (toolCall) => fileEditsFromPart(toolCall),
  matchTool: (toolCall) =>
    base.matchTool?.(toolCall) ??
    (cadRenderLocation(toolCall.name, toolCall.output) ? renderCad : undefined),
  /** The CAD card draws the model, so the render keeps its files in its own row. */
  ownsAttachments: (toolCall) => cadRenderLocation(toolCall.name, toolCall.output) != null,
  wrapTool,
  claim: ({ part }) => {
    /** `card` is a letibot part type outside the upstream content union. */
    const maybeCard: unknown = part;
    if (isCardPart(maybeCard)) {
      return <QuestionCardPart key={maybeCard.card.id} part={maybeCard} />;
    }
    const askUserQuestion = getAskUserQuestionPart(part);
    if (!askUserQuestion) {
      return undefined;
    }
    return (
      <NativeAskCardLine
        key={askUserQuestion.ask_user_question.actionId}
        actionId={askUserQuestion.ask_user_question.actionId}
        question={askUserQuestion.ask_user_question.question}
        questions={askUserQuestion.ask_user_question.questions}
        answered={isAnsweredAskUserQuestionPart(part)}
      />
    );
  },
  parts: {
    [ContentTypes.CARD]: ({ part }) =>
      isCardContentPart(part) ? <CardPartLine part={part} /> : null,
    /** The run saying what happened to the turn, in the same line a remote session's notice
     *  wears; a failure of the turn itself is the error level of the same component. */
    [ContentTypes.NOTICE]: ({ part, isSubmitting }) => {
      const notice = part[ContentTypes.NOTICE];
      if (!notice?.text) {
        return null;
      }
      return <LetibotNoticePart notice={notice} isSubmitting={isSubmitting} />;
    },
    [ContentTypes.CHANGED_FILES]: ({ part }) =>
      Array.isArray(part.changed_files) && part.changed_files.length > 0 ? (
        <LetibotFilesPart files={part.changed_files} />
      ) : null,
    [ContentTypes.MEDIA]: ({ part }) =>
      Array.isArray(part.tool_media) ? <LetibotMediaPart media={part.tool_media} /> : null,
    [ContentTypes.TEXT]: ({ part, isLast, showCursor, isCreatedByUser }) => {
      const text = typeof part.text === 'string' ? part.text : part.text?.value;

      if (typeof text !== 'string') {
        return null;
      }
      if (part.tool_call_ids != null && !text) {
        return null;
      }
      /** Handle whitespace-only text to avoid layout shift */
      if (text.length > 0 && /^\s*$/.test(text)) {
        /** Show placeholder for whitespace-only last part during streaming */
        if (isLast && showCursor) {
          return (
            <Container>
              <EmptyText />
            </Container>
          );
        }
        /** Skip rendering non-last whitespace-only parts to avoid empty Container */
        if (!isLast) {
          return null;
        }
      }
      return (
        <Container>
          {isCreatedByUser ? (
            <SentSelection
              text={text}
              render={(words) => (
                <Text text={words} isCreatedByUser={isCreatedByUser} showCursor={showCursor} />
              )}
            />
          ) : (
            <PacedText text={text} live={isLast === true && showCursor === true}>
              {(shown) => (
                <MessageTextSurface text={shown}>
                  <LetibotText isLast={isLast}>
                    <Text text={shown} isCreatedByUser={isCreatedByUser} showCursor={showCursor} />
                  </LetibotText>
                </MessageTextSurface>
              )}
            </PacedText>
          )}
        </Container>
      );
    },
  },
});

type PartProps = {
  part?: StoredContentPart;
  isLast?: boolean;
  isSubmitting: boolean;
  showCursor: boolean;
  isCreatedByUser: boolean;
  attachments?: TAttachment[];
  hideAttachments?: boolean;
  onToolExpand?: () => void;
};

/** One content part, drawn with the chat package's renderers. */
const Part = memo(function Part(props: PartProps) {
  return <ChatPart {...props} renderers={renderers} />;
});
Part.displayName = 'Part';

export default Part;
