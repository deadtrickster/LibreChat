import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { ChatContext, MessageContext } from '@librechat/chat/react';
import LetibotMessage from '../LetibotMessage';

jest.mock('@librechat/chat/components', () => ({
  /** Only the native tool row is stood in for; the no-reply line is the shared one, so this spec
   *  reads the copy a reader reads. */
  ...jest.requireActual('@librechat/chat/components'),
  ToolCall: (props: {
    name: string;
    args: string;
    output?: string | null;
    runStepStatus?: string;
  }) => (
    <div
      data-testid="native-tool"
      data-name={props.name}
      data-args={props.args}
      data-status={props.runStepStatus}
    >
      {props.output}
    </div>
  ),
  DialogImage: () => null,
}));

/** The native group is stood in for by what it was handed: how many calls it folds and which
 *  names they carry. Its header and strings are native's own and are read in the staging spec. */
jest.mock('../ToolCallGroup', () => {
  const react = jest.requireActual('react');
  return {
    __esModule: true,
    default: ({
      parts,
      renderPart,
    }: {
      parts: { part: { tool_call: { name: string } }; idx: number }[];
      renderPart: (part: unknown, idx: number, isLast: boolean) => unknown;
    }) =>
      react.createElement(
        'div',
        {
          'data-testid': 'tool-group',
          'data-count': parts.length,
          'data-names': parts.map((entry) => entry.part.tool_call.name).join(','),
        },
        parts.map((entry) => renderPart(entry.part, entry.idx, false)),
      ),
  };
});

/** The card itself has its own suite; here only where it lands matters. */
jest.mock('~/components/Letibot/Media/MediaCard', () => ({
  __esModule: true,
  default: ({
    media,
    endpoint,
    model,
  }: {
    media: { call_id: string; items: unknown[] };
    endpoint: string;
    model: string;
  }) => (
    <div
      data-testid="letibot-media"
      data-call-id={media.call_id}
      data-endpoint={endpoint}
      data-model={model}
      data-items={media.items.length}
    />
  ),
}));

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

const toolJson = {
  version: 1,
  id: 'call_read_1',
  name: 'read',
  target: 'notes.txt',
  outcome: 'ok',
  summary: '1| 412 passed',
  output: '     1| 412 passed\n',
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

const toolBlock = [
  '```letibot-tool',
  JSON.stringify(toolJson),
  '```',
  '<!-- letibot:fallback:start -->',
  '> read: notes.txt - ok, 1| 412 passed',
  '<!-- letibot:fallback:end -->',
].join('\n');

/** A second call's fence: the same shape with its own id, name and output. */
function toolBlockFor(over: Record<string, unknown>): string {
  return [
    '```letibot-tool',
    JSON.stringify({ ...toolJson, ...over }),
    '```',
    '<!-- letibot:fallback:start -->',
    '> edit: notes.txt - ok, 1 file',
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
    const line = screen.getByTestId('letibot-card');
    expect(line).toHaveAttribute('data-letibot-card', 'question');
    expect(screen.getByTestId('letibot-card-text')).toHaveTextContent(
      'which database should the migration target?',
    );
    expect(screen.queryByTestId('letibot-card-options')).toBeNull();
    expect(screen.queryByText('the schema depends on it')).toBeNull();
    expect(screen.getAllByRole('button')).toEqual([line]);
    expect(screen.queryByTestId('md')).toBeNull();
    expect(screen.getByTestId('letibot-card-state')).toHaveAttribute('data-state', 'open');
    // Bounded to its column, the message cannot grow a card line's unbroken text past the viewport.
    expect(screen.getByTestId('letibot-message')).toHaveClass('min-w-0', 'max-w-full');
    expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'waiting');
  });

  test('the req_id the message carries names the line', () => {
    renderMessage(cardBlock(cardJson), { reqId: 'q-s-7' });
    expect(screen.getByTestId('letibot-card')).toHaveAttribute('data-req-id', 'q-s-7');
  });

  test('a card fence still streaming shows the same line, never a box', () => {
    renderMessage(streamingCard, { isSubmitting: true });
    const line = screen.getByTestId('letibot-card');
    expect(line).toHaveAttribute('data-streaming', 'true');
    expect(screen.getByTestId('letibot-card-text')).toHaveTextContent(
      'which database should the migra',
    );
    expect(screen.getByTestId('letibot-card-state')).toHaveAttribute('data-state', 'open');
    expect(screen.queryByTestId('letibot-card-options')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getAllByTestId('md').map((el) => el.textContent)).toEqual([
      'One question before I go on.',
    ]);
    expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'running');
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
    const line = screen.getByTestId('letibot-card');
    expect(line).toHaveAttribute('data-letibot-card', 'permission');
    expect(screen.getByTestId('letibot-card-text')).toHaveTextContent('wants write access');
    expect(line).toHaveAttribute('title', expect.stringContaining('out.txt'));
    expect(screen.queryByText('out.txt')).toBeNull();
    expect(screen.queryByText('Always allow')).toBeNull();
    expect(screen.getAllByRole('button')).toEqual([line]);
  });

  test('a tool fence renders a native row with name, target and outcome', () => {
    renderMessage(`checking-marker:\n${toolBlock}\ndone-marker`);
    const row = screen.getByTestId('native-tool');
    expect(row).toHaveAttribute('data-name', 'read');
    expect(row).toHaveAttribute('data-status', 'completed');
    expect(row.getAttribute('data-args')).toContain('Read: notes.txt · ok');
    expect(row).toHaveTextContent('412 passed');
    const text = screen.getAllByTestId('md').map((el) => el.textContent);
    expect(text).toEqual(['checking-marker:', 'done-marker']);
    expect(screen.queryByText(/read: notes.txt - ok/)).toBeNull();
  });

  test('a failed tool call is a failed row', () => {
    const failed = {
      ...toolJson,
      outcome: 'failed',
      output: 'boom',
    };
    renderMessage(
      [
        '```letibot-tool',
        JSON.stringify(failed),
        '```',
        '<!-- letibot:fallback:start -->',
        '> read: notes.txt - failed',
        '<!-- letibot:fallback:end -->',
      ].join('\n'),
    );
    expect(screen.getByTestId('native-tool')).toHaveAttribute('data-status', 'failed');
    expect(screen.getByTestId('letibot-tool')).toHaveAttribute('data-outcome', 'failed');
  });

  /** A row's visible text is a chat surface: the id the fence carries stays on `name`. */
  test('a tool row is labelled, not named by its raw id', () => {
    renderMessage(
      ['```letibot-tool', JSON.stringify({ ...toolJson, name: 'brave_web_search' }), '```'].join(
        '\n',
      ),
    );
    const row = screen.getByTestId('native-tool');
    expect(row).toHaveAttribute('data-name', 'brave_web_search');
    expect(row.getAttribute('data-args')).toContain('Web Search');
    expect(row.getAttribute('data-args')).not.toContain('brave_web_search');
  });

  test("the fence's own label is what the row says", () => {
    renderMessage(
      [
        '```letibot-tool',
        JSON.stringify({
          ...toolJson,
          name: 'brave_web_search',
          label: 'Searching the web for letibot',
        }),
        '```',
      ].join('\n'),
    );
    const args = screen.getByTestId('native-tool').getAttribute('data-args') ?? '';
    expect(args).toContain('Searching the web for letibot');
    expect(args).not.toContain('brave_web_search');
  });

  test('a settled card reads answered and takes no action; the turn is done', () => {
    renderMessage(cardBlock({ ...cardJson, settled: true, note: 'answered in a terminal head' }));
    expect(screen.queryByRole('button')).toBeNull();
    const chip = screen.getByTestId('letibot-card-state');
    expect(chip).toHaveAttribute('data-state', 'answered');
    expect(chip).toHaveTextContent(/^answered$/);
    expect(screen.getByTestId('letibot-card')).toHaveAttribute(
      'title',
      expect.stringContaining('answered in a terminal head'),
    );
    expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'done');
  });

  test('a card answered in this chat names the choice on its line', () => {
    renderMessage(
      cardBlock({ ...cardJson, settled: true, note: 'answered in this chat', answer: 'postgres' }),
    );
    expect(screen.getByTestId('letibot-card-state')).toHaveTextContent('answered: postgres');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'done');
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
    const line = screen.getByTestId('letibot-card');
    expect(line).toHaveAttribute('data-letibot-card', 'question');
    expect(screen.getByTestId('letibot-card-text')).toHaveTextContent(
      'which database should the migration target?',
    );
    expect(screen.queryByText('1. postgres')).toBeNull();
    expect(screen.getAllByRole('button')).toEqual([line]);
    expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'waiting');
  });

  test('a running turn shows running; a plain reply is done', () => {
    const { unmount } = renderMessage(cardBlock(cardJson), { isSubmitting: true });
    expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'running');
    unmount();
    renderMessage('all done', { isLetibot: true });
    expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'done');
    expect(screen.getByTestId('md')).toHaveTextContent('all done');
  });

  test('a non-letibot plain message renders as markdown with no status chip', () => {
    renderMessage('hello **world**', { isLetibot: false });
    expect(screen.getByTestId('md')).toHaveTextContent('hello **world**');
    expect(screen.queryByTestId('letibot-status')).toBeNull();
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

  test('a media fence after its tool fence is drawn under that row, for the conversation session', () => {
    renderMessage(`checking-marker:\n${toolBlock}\n${mediaBlock('call_read_1')}\ndone-marker`);
    const tool = screen.getByTestId('letibot-tool');
    const under = within(tool).getByTestId('letibot-tool-media');
    const card = within(under).getByTestId('letibot-media');
    expect(card).toHaveAttribute('data-call-id', 'call_read_1');
    expect(card).toHaveAttribute('data-endpoint', 'letibot');
    expect(card).toHaveAttribute('data-model', 'e2e-session');
    expect(card).toHaveAttribute('data-items', '1');
    // The fallback line is not drawn a second time.
    expect(screen.getAllByTestId('md').map((el) => el.textContent)).toEqual([
      'checking-marker:',
      'done-marker',
    ]);
  });

  test('a media fence of a version this reader does not know stays text, fallback included', () => {
    renderMessage(`before-marker\n${mediaBlock('call_read_1', 2)}\nafter-marker`);
    expect(screen.queryByTestId('letibot-media')).toBeNull();
    const text = screen
      .getAllByTestId('md')
      .map((el) => el.textContent)
      .join('\n');
    expect(text).toContain('```letibot-media');
    expect(text).toContain('> media: shot.png');
    expect(text).toContain('before-marker');
    expect(text).toContain('after-marker');
  });

  test('a media fence with no tool row of its own before it stands alone', () => {
    renderMessage(
      `before-marker\n${mediaBlock('call_other')}\n${toolBlock}\n${mediaBlock('call_x')}`,
    );
    const tools = screen.getAllByTestId('letibot-tool');
    expect(tools).toHaveLength(1);
    expect(within(tools[0]).queryByTestId('letibot-media')).toBeNull();
    const alone = screen.getAllByTestId('letibot-media');
    expect(alone.map((el) => el.getAttribute('data-call-id'))).toEqual(['call_other', 'call_x']);
  });

  test('a media fence still streaming is hidden until it ends', () => {
    renderMessage('done-marker\n```letibot-media\n{"version":1,"call_id":"call_1","items":[');
    expect(screen.queryByTestId('letibot-media')).toBeNull();
    expect(screen.getAllByTestId('md').map((el) => el.textContent)).toEqual(['done-marker']);
  });

  test('two tool fences in a row are one native group, and its body is the per-call rows', () => {
    renderMessage(
      [
        'Checked the notes.',
        toolBlock,
        toolBlockFor({ id: 'call_edit_2', name: 'edit', target: 'notes.txt', output: '1 file' }),
        'Both calls are done.',
      ].join('\n'),
    );
    const group = screen.getByTestId('tool-group');
    expect(group).toHaveAttribute('data-count', '2');
    // The group carries the calls it folds by their names, and its body is our per-call rows.
    expect(group).toHaveAttribute('data-names', 'read,edit');
    expect(
      within(group)
        .getAllByTestId('native-tool')
        .map((el) => el.getAttribute('data-name')),
    ).toEqual(['read', 'edit']);
  });

  test('a lone fence stays its own row', () => {
    renderMessage(toolBlock);
    expect(screen.queryByTestId('tool-group')).toBeNull();
    expect(screen.getAllByTestId('native-tool')).toHaveLength(1);
  });

  test('prose between two fences keeps them two rows, not one group', () => {
    renderMessage(
      [
        toolBlock,
        'One line about the next call.',
        toolBlockFor({ id: 'call_edit_2', name: 'edit' }),
      ].join('\n'),
    );
    expect(screen.queryByTestId('tool-group')).toBeNull();
    expect(screen.getAllByTestId('native-tool')).toHaveLength(2);
  });
});
