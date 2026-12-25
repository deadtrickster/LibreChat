import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ChatContext, MessageContext } from '@librechat/chat/react';
import type { TAttachment } from 'librechat-data-provider';
import LetibotMessage from '../LetibotMessage';

jest.mock('@librechat/chat/components', () => {
  /** The shared attachment renderer itself has its own suite; here only what it is handed matters. */
  const AttachmentGroup = ({ attachments }: { attachments?: TAttachment[] }) => (
    <div data-testid="attachment-group">
      {(attachments ?? []).map((attachment) => {
        const fileId = (attachment as { file_id?: string }).file_id;
        return (
          <div
            key={fileId}
            data-testid="attachment"
            data-file-id={fileId}
            data-filepath={attachment.filepath}
            data-call-id={attachment.toolCallId}
          />
        );
      })}
    </div>
  );
  return {
    /** Only the attachment renderer is stood in for; the no-reply line is the shared one, so this
     *  spec reads the copy a reader reads. */
    ...jest.requireActual('@librechat/chat/components'),
    AttachmentGroup,
    DialogImage: () => null,
  };
});

const cardJson = {
  version: 1,
  kind: 'question',
  title: 'The session asks a question',
  body: 'which database should the migration target?',
  because: 'the schema depends on it',
  target: '',
  options: [
    { number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false },
    { number: 2, label: 'sqlite', option_id: null, kind: 'choice', disabled: false },
  ],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
};

function cardBlock(card: typeof cardJson | Record<string, unknown>): string {
  return [
    '```letibot-card',
    JSON.stringify(card),
    '```',
    '<!-- letibot:fallback:start -->',
    '**The session asks a question**',
    'which database should the migration target?',
    '1. postgres',
    '2. sqlite',
    'Reply with an option number or its label, or reply in your own words (Reply…).',
    '<!-- letibot:fallback:end -->',
  ].join('\n');
}

/** The card fence as it looks mid-stream: opened, the question half arrived, never closed. */
const streamingCard = [
  'One question before I go on.',
  '```letibot-card',
  '{"version":1,"kind":"question","title":"The session asks a question","body":"which database should the migra',
].join('\n');

const picture = {
  id: 'm-3f1a2b4c5d6e7f8091a2b3c4',
  kind: 'image',
  mime: 'image/png',
  name: 'shot.png',
  bytes: 332,
  width: 8,
  height: 8,
};

function mediaBlock(callId: string, version = 1): string {
  return [
    '```letibot-media',
    JSON.stringify({ version, call_id: callId, items: [picture] }),
    '```',
    '<!-- letibot:fallback:start -->',
    '> media: shot.png - image image/png, 8×8, 332 B',
    '<!-- letibot:fallback:end -->',
  ].join('\n');
}

function renderMessage(
  text: string,
  options: {
    isSubmitting?: boolean;
    isLetibot?: boolean;
    reqId?: string;
    message?: Record<string, unknown>;
  } = {},
) {
  return render(
    <ChatContext.Provider
      value={
        {
          ask: jest.fn(),
          conversation: { endpoint: 'letibot', model: 'e2e-session' },
        } as never
      }
    >
      <MessageContext.Provider
        value={
          {
            messageId: 'm-1',
            conversationId: 'c-1',
            isExpanded: false,
            ...options.message,
          } as never
        }
      >
        <LetibotMessage
          text={text}
          isLetibot={options.isLetibot ?? true}
          isSubmitting={options.isSubmitting}
          reqId={options.reqId}
          renderMarkdown={(segment) => <div data-testid="md">{segment}</div>}
        />
      </MessageContext.Provider>
    </ChatContext.Provider>,
  );
}

describe('letibot message rendering', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('a structured question card is one open line in the message, nothing more', () => {
    renderMessage(cardBlock(cardJson));
    const line = screen.getByTestId('card');
    expect(line).toHaveAttribute('data-card-kind', 'question');
    expect(screen.getByTestId('card-text')).toHaveTextContent(
      'which database should the migration target?',
    );
    expect(screen.queryByTestId('card-options')).toBeNull();
    expect(screen.queryByText('the schema depends on it')).toBeNull();
    expect(screen.getAllByRole('button')).toEqual([line]);
    expect(screen.queryByTestId('md')).toBeNull();
    expect(screen.getByTestId('card-state')).toHaveAttribute('data-state', 'open');
    // Bounded to its column, the message cannot grow a card line's unbroken text past the viewport.
    expect(screen.getByTestId('letibot-message')).toHaveClass('min-w-0', 'max-w-full');
    expect(screen.queryByTestId('letibot-status')).toBeNull();
  });

  test('the req_id the message carries names the line', () => {
    renderMessage(cardBlock(cardJson), { reqId: 'q-s-7' });
    expect(screen.getByTestId('card')).toHaveAttribute('data-req-id', 'q-s-7');
  });

  test('a card fence still streaming shows the same line, never a box', () => {
    renderMessage(streamingCard, { isSubmitting: true });
    const line = screen.getByTestId('card');
    expect(line).toHaveAttribute('data-streaming', 'true');
    expect(screen.getByTestId('card-text')).toHaveTextContent('which database should the migra');
    expect(screen.getByTestId('card-state')).toHaveAttribute('data-state', 'open');
    expect(screen.queryByTestId('card-options')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getAllByTestId('md').map((el) => el.textContent)).toEqual([
      'One question before I go on.',
    ]);
    expect(screen.queryByTestId('letibot-status')).toBeNull();
  });

  test('a permission card is one line; its target is in the tooltip, not the row', () => {
    renderMessage(
      cardBlock({
        ...cardJson,
        kind: 'permission',
        title: 'The session needs permission',
        body: 'wants write access',
        target: 'out.txt',
        free_text: false,
        reply: false,
        options: [
          {
            number: 1,
            label: 'Allow this one',
            option_id: 'allow_once',
            kind: 'allow_once',
            disabled: false,
          },
          {
            number: 2,
            label: 'Always allow',
            option_id: 'allow_always',
            kind: 'allow_always',
            disabled: true,
          },
          { number: 3, label: 'Deny', option_id: 'deny', kind: 'reject_once', disabled: false },
        ],
      }),
    );
    const line = screen.getByTestId('card');
    expect(line).toHaveAttribute('data-card-kind', 'permission');
    expect(screen.getByTestId('card-text')).toHaveTextContent('wants write access');
    expect(line).toHaveAttribute('title', expect.stringContaining('out.txt'));
    expect(screen.queryByText('out.txt')).toBeNull();
    expect(screen.queryByText('Always allow')).toBeNull();
    expect(screen.getAllByRole('button')).toEqual([line]);
  });

  test('a settled card reads answered and takes no action; the turn is done', () => {
    renderMessage(cardBlock({ ...cardJson, settled: true, note: 'answered in a terminal head' }));
    expect(screen.queryByRole('button')).toBeNull();
    const chip = screen.getByTestId('card-state');
    expect(chip).toHaveAttribute('data-state', 'answered');
    expect(chip).toHaveTextContent(/^answered$/);
    expect(screen.getByTestId('card')).toHaveAttribute(
      'title',
      expect.stringContaining('answered in a terminal head'),
    );
    expect(screen.queryByTestId('letibot-status')).toBeNull();
  });

  test('a card answered in this chat names the choice on its line', () => {
    renderMessage(
      cardBlock({ ...cardJson, settled: true, note: 'answered in this chat', answer: 'postgres' }),
    );
    expect(screen.getByTestId('card-state')).toHaveTextContent('answered: postgres');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('letibot-status')).toBeNull();
  });

  test('a legacy card without a fence is one open line', () => {
    const legacy = [
      '**The session asks a question**',
      'which database should the migration target?',
      '_the schema depends on it_',
      '1. postgres',
      '2. sqlite',
      '',
      'Reply with an option number or its label, or reply in your own words (Reply…).',
    ].join('\n');
    renderMessage(legacy);
    const line = screen.getByTestId('card');
    expect(line).toHaveAttribute('data-card-kind', 'question');
    expect(screen.getByTestId('card-text')).toHaveTextContent(
      'which database should the migration target?',
    );
    expect(screen.queryByText('1. postgres')).toBeNull();
    expect(screen.getAllByRole('button')).toEqual([line]);
    expect(screen.queryByTestId('letibot-status')).toBeNull();
  });

  test('a running turn draws no status line of our own; neither does a plain reply', () => {
    const { unmount } = renderMessage(cardBlock(cardJson), { isSubmitting: true });
    expect(screen.getByTestId('card')).toHaveAttribute('data-settled', 'false');
    expect(screen.queryByTestId('letibot-status')).toBeNull();
    unmount();
    renderMessage('all done', { isLetibot: true });
    expect(screen.queryByTestId('letibot-status')).toBeNull();
    expect(screen.getByTestId('md')).toHaveTextContent('all done');
  });

  test('a non-letibot plain message renders as markdown, with no letibot message wrapper', () => {
    renderMessage('hello **world**', { isLetibot: false });
    expect(screen.getByTestId('md')).toHaveTextContent('hello **world**');
    expect(screen.queryByTestId('letibot-message')).toBeNull();
  });

  test('a turn that ended with no text says so in one line, never a blank bubble', () => {
    const empty = renderMessage('');
    expect(empty.getByTestId('letibot-no-reply')).toHaveTextContent(
      'The session ended its turn without a reply.',
    );
    expect(empty.queryByTestId('md')).toBeNull();
    empty.unmount();

    const blank = renderMessage('   \n  ');
    expect(blank.getByTestId('letibot-no-reply')).toBeInTheDocument();
    blank.unmount();

    const answered = renderMessage('all done');
    expect(answered.queryByTestId('letibot-no-reply')).toBeNull();
  });

  test('a turn still running keeps its empty bubble for the text to arrive in', () => {
    renderMessage('', { isSubmitting: true });
    expect(screen.queryByTestId('letibot-no-reply')).toBeNull();
  });

  test('a turn that left only a notice says it had no reply, and shows the notice', () => {
    const notice = {
      version: 1,
      level: 'warn',
      kind: 'context',
      text: 'The context window is nearly full.',
      since_ms: 1000,
      model: 'Mock',
    };
    renderMessage(['```letibot-notice', JSON.stringify(notice), '```'].join('\n'));
    expect(screen.getByTestId('letibot-no-reply')).toBeInTheDocument();
    expect(screen.getByTestId('letibot-notice')).toHaveTextContent(
      'The context window is nearly full.',
    );
  });

  test('a part that holds only the media of a call is not a turn without a reply', () => {
    renderMessage(mediaBlock('call_read_1'));
    expect(screen.getByTestId('letibot-tool-media')).toBeInTheDocument();
    expect(screen.queryByTestId('letibot-no-reply')).toBeNull();
  });

  test('a media fence is one attachment group where it stands, for the conversation session', () => {
    renderMessage(`checking-marker:\n${mediaBlock('call_read_1')}\ndone-marker`);
    const card = within(screen.getByTestId('attachment-group')).getByTestId('attachment');
    expect(card).toHaveAttribute('data-file-id', 'm-3f1a2b4c5d6e7f8091a2b3c4');
    expect(card).toHaveAttribute(
      'data-filepath',
      '/api/letibot/media/m-3f1a2b4c5d6e7f8091a2b3c4?endpoint=letibot&model=e2e-session',
    );
    expect(card).toHaveAttribute('data-call-id', 'call_read_1');
    // The fallback line is not drawn a second time.
    expect(screen.getAllByTestId('md').map((el) => el.textContent)).toEqual([
      'checking-marker:',
      'done-marker',
    ]);
  });

  test('consecutive media fences read as one group; prose between them splits it', () => {
    const together = renderMessage(`${mediaBlock('call_a')}\n${mediaBlock('call_b')}`);
    expect(screen.getAllByTestId('attachment-group')).toHaveLength(1);
    expect(
      screen.getAllByTestId('attachment').map((el) => el.getAttribute('data-call-id')),
    ).toEqual(['call_a', 'call_b']);
    together.unmount();

    renderMessage(`${mediaBlock('call_c')}\nbetween\n${mediaBlock('call_d')}`);
    expect(screen.getAllByTestId('attachment-group')).toHaveLength(2);
  });

  test('a media fence of a version this reader does not know stays text, fallback included', () => {
    renderMessage(`before-marker\n${mediaBlock('call_read_1', 2)}\nafter-marker`);
    expect(screen.queryByTestId('attachment')).toBeNull();
    const text = screen
      .getAllByTestId('md')
      .map((el) => el.textContent)
      .join('\n');
    expect(text).toContain('```letibot-media');
    expect(text).toContain('> media: shot.png');
    expect(text).toContain('before-marker');
    expect(text).toContain('after-marker');
  });

  test('a media fence still streaming is hidden until it ends', () => {
    renderMessage('done-marker\n```letibot-media\n{"version":1,"call_id":"call_1","items":[');
    expect(screen.queryByTestId('attachment')).toBeNull();
    expect(screen.getAllByTestId('md').map((el) => el.textContent)).toEqual(['done-marker']);
  });
});

describe('background turns', () => {
  const note = (code: string, text: string, label?: string) =>
    [
      '```letibot-notice',
      JSON.stringify({
        version: 1,
        level: 'info',
        code,
        text,
        model: '',
        since_ms: 0,
        ...(label ? { label } : {}),
      }),
      '```',
    ].join('\n');

  test('notes and the no-op answers between them fold into one block', () => {
    renderMessage(
      [
        note('daemon', 'The daemon restarted (down 1s). Nothing was running.', 'restart'),
        note('room', 'alex (box1/cc-e90320f4-b550-4aa0) joined', '#host · alex@box1'),
        note('room', 'alex (box1/cc-e90320f4-b550-4aa0) joined', '#host · alex@box1'),
        'Standing by.',
        note('monitor', 'beyond the ask: wrote a file'),
        'Nothing pending.',
      ].join('\n\n'),
    );
    const group = screen.getByTestId('background-group');
    expect(within(group).getByTestId('background-summary')).toHaveTextContent(
      '1 restart · 1 room · 1 monitor',
    );
    expect(screen.queryByText('Standing by.')).toBeNull();
    fireEvent.click(within(group).getByTestId('background-summary'));
    expect(within(group).getAllByTestId('background-note')).toHaveLength(3);
    expect(within(group).getByTestId('note-times')).toHaveTextContent('×2');
    expect(within(group).getAllByTestId('background-reply')).toHaveLength(2);
    expect(group).not.toHaveTextContent('cc-e90320f4');
  });

  test('a real reply breaks the block and is drawn as prose', () => {
    renderMessage(
      [
        note('monitor', 'one'),
        'I merged stack 9 and pushed it to the fork.',
        note('monitor', 'two'),
      ].join('\n\n'),
    );
    expect(screen.queryByTestId('background-group')).toBeNull();
    expect(screen.getAllByTestId('notice')).toHaveLength(2);
  });
});
