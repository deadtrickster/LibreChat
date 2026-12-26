import React from 'react';
import { render, screen } from '@testing-library/react';
import { Constants, ContentTypes, Tools } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import Part from '../Part';

/** An error part is the chat package's card now; this stands in for its module. */
jest.mock('@librechat/chat/dist/components/errors/ErrorMessage.cjs', () => ({
  ...jest.requireActual('@librechat/chat/dist/components/errors/ErrorMessage.cjs'),
  __esModule: true,
  default: ({ text }: { text: string }) => <div data-testid="error-message">{text}</div>,
}));
jest.mock('~/components/Messages/Content/Error/register', () => ({}));
/** The paused question and the approval controls are the chat package's; the app supplies only
 *  how they resume, so they stand in by their package module here. */
jest.mock('@librechat/chat/dist/components/approval/hosted.cjs', () => ({
  HostedQuestion: ({ actionId, question }: { actionId: string; question?: string }) => (
    <div data-testid="ask-user-question" data-action-id={actionId}>
      {question}
    </div>
  ),
  HostedToolApproval: ({ toolCallId }: { toolCallId: string }) => (
    <div data-testid="tool-approval" data-tool-call-id={toolCallId} />
  ),
}));
/** Web search is the chat package's card now; this stands in for its module. */
jest.mock('@librechat/chat/dist/components/parts/WebSearch.cjs', () => ({
  ...jest.requireActual('@librechat/chat/dist/components/parts/WebSearch.cjs'),
  WebSearchCall: () => <div data-testid="web-search" />,
}));
/** The subagent card is the chat package's now; this stands in for its module. */
jest.mock('@librechat/chat/dist/components/parts/SubagentCall.cjs', () => ({
  ...jest.requireActual('@librechat/chat/dist/components/parts/SubagentCall.cjs'),
  __esModule: true,
  default: ({ toolCallId }: { toolCallId: string }) => (
    <div data-testid="subagent-call" data-tool-call-id={toolCallId} />
  ),
}));
jest.mock('../toolCallSlots', () => ({}));
jest.mock('@librechat/chat/components', () => ({
  ...jest.requireActual('@librechat/chat/components'),
}));
/** Letibot's own parts stand in by name: which part reaches which card is what is under test. */
jest.mock('../LetibotParts', () => ({
  ...jest.requireActual('../LetibotParts'),
  LetibotNoticePart: () => <div data-testid="letibot-notice" />,
  LetibotFilesPart: () => <div data-testid="file-changes" />,
  LetibotMediaPart: ({ media }: { media: unknown[] }) =>
    media.length > 0 ? <div data-testid="letibot-tool-media" /> : null,
}));
jest.mock('../Card/CardPart', () => ({
  ...jest.requireActual('../Card/CardPart'),
  CardPartLine: () => <div data-testid="card-part-line" />,
}));
jest.mock('../QuestionCard', () => ({
  ...jest.requireActual('../QuestionCard'),
  QuestionCardPart: () => <div data-testid="question-card" />,
}));

const asPart = (part: Record<string, unknown>) => part as unknown as TMessageContentParts;

const call = (name: string, toolCall: Record<string, unknown> = {}) =>
  asPart({
    type: ContentTypes.TOOL_CALL,
    [ContentTypes.TOOL_CALL]: {
      id: 'call_1',
      name,
      args: '{}',
      output: 'done',
      progress: 1,
      ...toolCall,
    },
  });

const draw = (part: TMessageContentParts) =>
  render(<Part part={part} isSubmitting={false} showCursor={false} isCreatedByUser={false} />);

describe('the app’s part renderers, over the chat package’s', () => {
  it('draws an error part with the package’s error message, from whichever field holds the text', () => {
    const { unmount } = draw(asPart({ type: ContentTypes.ERROR, [ContentTypes.ERROR]: 'bad' }));
    expect(screen.getByTestId('error-message')).toHaveTextContent('bad');
    unmount();
    draw(asPart({ type: ContentTypes.ERROR, text: { value: 'worse' } }));
    expect(screen.getByTestId('error-message')).toHaveTextContent('worse');
  });

  /* The question is answered from the card dock; the transcript keeps a card line for it. */
  it('draws a paused question as the card line, not the package’s ask card', () => {
    draw(
      asPart({
        type: 'ask_user_question',
        ask_user_question: { actionId: 'action-1', question: { question: 'Which?' } },
      }),
    );
    expect(screen.queryByTestId('ask-user-question')).not.toBeInTheDocument();
    expect(screen.getByTestId('card-text')).toHaveTextContent('Which?');
  });

  it('draws a subagent call and a web search with the package’s cards', () => {
    const { unmount } = draw(call(Constants.SUBAGENT as string));
    expect(screen.getByTestId('subagent-call')).toHaveAttribute('data-tool-call-id', 'call_1');
    unmount();
    draw(call(Tools.web_search));
    expect(screen.getByTestId('web-search')).toBeInTheDocument();
  });

  /* Approvals are answered from the card dock, so a paused call draws no inline controls. */
  it('leaves a paused tool call its own card and no inline approval controls', () => {
    draw(call(Tools.web_search, { output: '', approval: { actionId: 'a1' } }));
    expect(screen.getByTestId('web-search')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-approval')).not.toBeInTheDocument();
  });

  it('shows no approval controls once the call has output, or when it never paused', () => {
    const { unmount } = draw(call(Tools.web_search, { approval: { actionId: 'a1' } }));
    expect(screen.queryByTestId('tool-approval')).not.toBeInTheDocument();
    unmount();
    draw(call(Tools.web_search, { output: '' }));
    expect(screen.queryByTestId('tool-approval')).not.toBeInTheDocument();
  });

  /** A remote turn's notice, file list and media, and the two card shapes, mapped by the api. */
  it.each<[string, Record<string, unknown>, string | null]>([
    [
      'notice',
      {
        type: ContentTypes.NOTICE,
        [ContentTypes.NOTICE]: { level: 'warn', text: 'The provider is slow.', kind: 'stall' },
      },
      'letibot-notice',
    ],
    ['notice without a sentence', { type: ContentTypes.NOTICE }, null],
    [
      'changed files',
      {
        type: ContentTypes.CHANGED_FILES,
        changed_files: [{ path: 'a.ts', added: 1, removed: 0, created: true }],
      },
      'file-changes',
    ],
    ['no changed files', { type: ContentTypes.CHANGED_FILES, changed_files: [] }, null],
    [
      'media',
      {
        type: ContentTypes.MEDIA,
        tool_media: [
          { file_id: 'm-1', filename: 'a.png', filepath: '/m/a.png', type: 'image/png' },
        ],
      },
      'letibot-tool-media',
    ],
    ['no media', { type: ContentTypes.MEDIA, tool_media: [] }, null],
    ['question card', { type: 'card', card: { id: 'card_1', choices: [] } }, 'question-card'],
    ['malformed card', { type: 'card', card: { prompt: 'no id' } }, null],
    [
      'shared card',
      {
        type: ContentTypes.CARD,
        card: {
          kind: 'question',
          title: 'T',
          body: 'B',
          decision: { id: '', status: 'open', answer: '' },
        },
      },
      'card-part-line',
    ],
  ])('routes a %s part to its card', (_label, part, expected) => {
    const { container } = draw(asPart(part));
    const testIds = Array.from(container.querySelectorAll('[data-testid]')).map((node) =>
      node.getAttribute('data-testid'),
    );
    if (expected == null) {
      expect(testIds).toEqual([]);
    } else {
      expect(testIds).toContain(expected);
    }
  });

  it('leaves every other part to the chat package', () => {
    draw(asPart({ type: ContentTypes.ACTIVITY_LABEL, [ContentTypes.ACTIVITY_LABEL]: 'Searched' }));
    expect(screen.getByText('Searched')).toBeInTheDocument();
  });
});
