import React from 'react';
import { render, screen } from '@testing-library/react';
import { ChatContext, MessageContext } from '@librechat/chat/react';
import LetibotMessage from '../LetibotMessage';

jest.mock('@librechat/chat/components', () => ({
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

function renderMessage(
  text: string,
  options: {
    isSubmitting?: boolean;
    isLetibot?: boolean;
    message?: Record<string, unknown>;
  } = {},
) {
  return render(
    <ChatContext.Provider
      value={{ ask: jest.fn(), conversation: { endpoint: 'letibot' } } as never}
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

  test('a structured question card is history: options listed, no buttons, still open', () => {
    renderMessage(cardBlock(cardJson));
    expect(screen.getByTestId('letibot-card')).toHaveAttribute('data-letibot-card', 'question');
    expect(screen.getByTestId('letibot-card-options')).toBeInTheDocument();
    expect(screen.getByTestId('letibot-card-option-1')).toHaveTextContent('1. postgres');
    expect(screen.getByTestId('letibot-card-option-2')).toHaveTextContent('2. sqlite');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('md')).toBeNull();
    expect(screen.getByTestId('letibot-card-state')).toHaveAttribute('data-state', 'open');
    expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'waiting');
  });

  test('a permission card shows its target and options read-only', () => {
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
    expect(screen.getByTestId('letibot-card')).toHaveAttribute('data-letibot-card', 'permission');
    expect(screen.getByText('out.txt')).toBeInTheDocument();
    expect(screen.getByTestId('letibot-card-option-2')).toHaveTextContent('2. Always allow');
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a tool fence renders a native row with name, target and outcome', () => {
    renderMessage(`checking-marker:\n${toolBlock}\ndone-marker`);
    const row = screen.getByTestId('native-tool');
    expect(row).toHaveAttribute('data-name', 'read');
    expect(row).toHaveAttribute('data-status', 'completed');
    expect(row.getAttribute('data-args')).toContain('read: notes.txt · ok');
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

  test('a settled card reads answered and the turn is done', () => {
    renderMessage(cardBlock({ ...cardJson, settled: true, note: 'answered in a terminal head' }));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('letibot-card-state')).toHaveTextContent(
      'answered in a terminal head',
    );
    expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'done');
  });

  test('a legacy card without a fence still renders as read-only history', () => {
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
    expect(screen.getByTestId('letibot-card')).toBeInTheDocument();
    expect(screen.getByTestId('letibot-card-option-1')).toHaveTextContent('1. postgres');
    expect(screen.queryByRole('button')).toBeNull();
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
});
