import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import { ChatContext, MessageContext } from '@librechat/chat/react';
import { ContentTypes } from 'librechat-data-provider';
import type { TAttachment, TMessageContentParts } from 'librechat-data-provider';
import Part from '../Part';
import { LetibotText } from '../LetibotParts';
import { letibotNoticeArrivedAtom } from '~/components/Letibot/state';

jest.mock('@librechat/chat/components', () => {
  /** The shared attachment renderer has its own suite; here only what it is handed matters. */
  const AttachmentGroup = ({ attachments }: { attachments?: TAttachment[] }) => (
    <div data-testid="attachment-group">
      {(attachments ?? []).map((attachment) => {
        const fileId = (attachment as { file_id?: string }).file_id;
        return (
          <div
            key={fileId}
            data-testid="attachment"
            data-file-id={fileId}
            data-call-id={attachment.toolCallId}
          />
        );
      })}
    </div>
  );
  return { ...jest.requireActual('@librechat/chat/components'), AttachmentGroup };
});

jest.mock('~/components/Letibot/ReplyRecovery', () => ({
  __esModule: true,
  default: () => <div data-testid="reply-recovery" />,
}));

const WORDS = 'hello';

const shot = (id: string, call: string) =>
  ({ file_id: id, filename: `${id}.png`, filepath: `/m/${id}`, toolCallId: call }) as TAttachment;

function renderIn(node: React.ReactNode, endpoint = 'letibot') {
  const store = createStore();
  const view = render(
    <Provider store={store}>
      <ChatContext.Provider value={{ ask: jest.fn(), conversation: { endpoint } } as never}>
        <MessageContext.Provider
          value={{ messageId: 'm-1', conversationId: 'c-1', isExpanded: false } as never}
        >
          {node}
        </MessageContext.Provider>
      </ChatContext.Provider>
    </Provider>,
  );
  return { ...view, store };
}

const drawPart = (part: Record<string, unknown>, isSubmitting = false, endpoint = 'letibot') =>
  renderIn(
    <Part
      part={part as unknown as TMessageContentParts}
      isSubmitting={isSubmitting}
      showCursor={false}
      isCreatedByUser={false}
    />,
    endpoint,
  );

describe('letibot parts', () => {
  test("a letibot reply's prose sits in the bounded message box; another chat's does not", () => {
    const { unmount } = renderIn(
      <LetibotText isLast>
        <p>{WORDS}</p>
      </LetibotText>,
    );
    expect(screen.getByTestId('letibot-message')).toHaveAttribute('data-latest', 'true');
    unmount();
    renderIn(
      <LetibotText>
        <p>{WORDS}</p>
      </LetibotText>,
      'openAI',
    );
    expect(screen.queryByTestId('letibot-message')).toBeNull();
    expect(screen.getByText('hello')).toBeInTheDocument();
  });

  test('the message endpoint names a letibot reply whatever chat draws it', () => {
    renderIn(
      <LetibotText letibot>
        <p>{WORDS}</p>
      </LetibotText>,
      'openAI',
    );
    expect(screen.getByTestId('letibot-message')).toBeInTheDocument();
  });

  test('a changed-file part is the summary card, one row per file', () => {
    drawPart({
      type: ContentTypes.CHANGED_FILES,
      changed_files: [
        { path: 'src/app.ts', added: 3, removed: 1, created: false },
        { path: 'notes.md', added: 2, removed: 0, created: true },
      ],
    });
    expect(screen.getByTestId('file-changes')).toBeInTheDocument();
    expect(screen.getAllByTestId('file-change-row')).toHaveLength(2);
  });

  test('a media part is one attachment group, matched to its call', () => {
    drawPart({
      type: ContentTypes.MEDIA,
      tool_media: [shot('m-1', 'call_a'), shot('m-2', 'call_b')],
    });
    const group = screen.getByTestId('letibot-tool-media');
    expect(within(group).getAllByTestId('attachment-group')).toHaveLength(1);
    expect(
      within(group)
        .getAllByTestId('attachment')
        .map((el) => el.getAttribute('data-call-id')),
    ).toEqual(['call_a', 'call_b']);
  });

  test('a notice arriving mid-turn tells the banner; a stored one does not', () => {
    const notice = {
      type: ContentTypes.NOTICE,
      notice: { level: 'warn', text: 'The provider has not answered.', kind: 'stall' },
    };
    const live = drawPart(notice, true);
    expect(screen.getByTestId('notice')).toHaveTextContent('The provider has not answered.');
    expect(live.store.get(letibotNoticeArrivedAtom)).toMatchObject({ conversationId: 'c-1' });
    live.unmount();
    const stored = drawPart(notice, false);
    expect(stored.store.get(letibotNoticeArrivedAtom)).toBeNull();
  });

  test('a turn_continues notice offers the rest of the turn once the turn is over', () => {
    const notice = {
      type: ContentTypes.NOTICE,
      notice: { level: 'info', text: 'the session is still working', kind: 'turn_continues' },
    };
    const running = drawPart(notice, true);
    expect(screen.queryByTestId('reply-recovery')).toBeNull();
    running.unmount();
    drawPart(notice, false);
    expect(screen.getByTestId('reply-recovery')).toBeInTheDocument();
  });

  test('a card part is the shared card line, never a fence', () => {
    drawPart({
      type: ContentTypes.CARD,
      card: {
        kind: 'question',
        title: 'The session asks a question',
        body: 'Which database?',
        because: '',
        target: '',
        options: [],
        optionsNote: '',
        reply: true,
        freeText: true,
        masked: false,
        decision: { id: 'req-1', status: 'open', answer: '' },
      },
    });
    expect(screen.getByTestId('card')).toHaveAttribute('data-settled', 'false');
    expect(document.body.textContent).not.toContain('letibot-card');
  });
});
