import { RecoilRoot } from 'recoil';
import { getDefaultStore } from 'jotai';
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';
import { MessageRender } from '@librechat/chat/components';
import { StreamHostProvider } from '@librechat/chat/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TMessage } from 'librechat-data-provider';
import type { TMessageChatContext } from '~/common';
import { ShareMessagesProvider } from '~/components/Share/ShareMessagesProvider';
import '~/Providers/MessagePartsHostContext';
import '~/Providers/MessagesHostContext';
import { appStreamHost } from '~/Providers/StreamHostContext';
import { verbosityDefaultAtom } from '~/store/verbosity';

/** Keys echo back, so a label the row falls back to reads as its key. */
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/components/Chat/Messages/MessageIcon', () => ({
  __esModule: true,
  default: () => <span data-testid="author-face" />,
}));

jest.mock('~/components/Chat/Messages/Content/MessageContent', () => ({
  __esModule: true,
  default: () => <div data-testid="message-content" />,
}));

const chatContext = {
  latestMessageId: 'row',
  conversation: { conversationId: 'conversation-1', endpoint: 'agents', agent_id: 'agent_lia' },
} as unknown as TMessageChatContext;

const SWITCH_LINE = 'Alex switched the model: Model A → Model B';

const row = (overrides: Partial<TMessage> = {}) =>
  ({
    messageId: 'row',
    parentMessageId: 'parent',
    conversationId: 'conversation-1',
    isCreatedByUser: true,
    isUserSubmitted: false,
    sender: 'System',
    text: SWITCH_LINE,
    createdAt: '2026-12-22T10:41:00.000Z',
    ...overrides,
  }) as unknown as TMessage;

const switchRow = (overrides: Partial<TMessage> = {}) =>
  row({
    metadata: {
      collabSystem: {
        kind: 'model',
        text: SWITCH_LINE,
        by: { id: 'alex', name: 'Alex' },
        at: Date.parse('2026-12-22T10:41:00.000Z'),
        switch: { reason: 'operator', from: 'Model A', to: 'Model B' },
      },
      humanOnly: true,
    },
    ...overrides,
  } as Partial<TMessage>);

function renderRow(message: TMessage) {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <MemoryRouter>
          <ShareMessagesProvider messages={[message]}>
            <StreamHostProvider host={appStreamHost}>
              <MessageRender
                message={message}
                chatContext={chatContext}
                currentEditId={null}
                setSiblingIdx={() => undefined}
              />
            </StreamHostProvider>
          </ShareMessagesProvider>
        </MemoryRouter>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

const heading = () => screen.getByRole('heading', { name: new RegExp(SWITCH_LINE) });

describe('MessageRender: a shared chat’s model-switch row', () => {
  /** Who changed what is the TUI's `system` row, drawn at `loud`. */
  beforeEach(() => getDefaultStore().set(verbosityDefaultAtom, 'loud'));
  afterEach(() => getDefaultStore().set(verbosityDefaultAtom, 'normal'));

  it('draws a move nobody made at every rung: a fallback is a notice, not a command', () => {
    getDefaultStore().set(verbosityDefaultAtom, 'conversation');
    renderRow(
      switchRow({
        metadata: {
          collabSystem: {
            kind: 'model',
            text: SWITCH_LINE,
            by: { id: 'alex', name: 'Alex' },
            switch: { reason: 'fallback', from: 'Model A', to: 'Model B' },
          },
          humanOnly: true,
        },
      } as Partial<TMessage>),
    );
    expect(document.querySelector('[data-system-turn]')).toBeInTheDocument();
  });

  it('draws a refused turn at every rung: it is a notice', () => {
    getDefaultStore().set(verbosityDefaultAtom, 'conversation');
    renderRow(
      switchRow({
        text: 'Kid: message was not sent',
        metadata: {
          collabSystem: { kind: 'refused', text: 'Kid: message was not sent', by: { id: 'kid' } },
          humanOnly: true,
        },
      } as Partial<TMessage>),
    );
    expect(document.querySelector('[data-system-turn]')).toBeInTheDocument();
  });

  it('is not drawn below loud', () => {
    getDefaultStore().set(verbosityDefaultAtom, 'normal');
    renderRow(switchRow());
    expect(document.querySelector('[data-system-turn]')).toBeNull();
    expect(screen.queryByRole('heading', { name: new RegExp(SWITCH_LINE) })).toBeNull();
  });

  it('is one system row: the line, when it happened in sight, and no bubble', () => {
    renderRow(switchRow());

    const turn = document.querySelector('[data-system-turn]');
    expect(turn).toBeInTheDocument();
    expect(turn).not.toHaveClass('user-turn');
    /* The body is the row's own spacer: empty, and no bubble. */
    const body = screen.getByTestId('message-body');
    expect(body).toBeEmptyDOMElement();
    expect(body).not.toHaveClass('bg-surface-user-message');
    expect(screen.queryByTestId('message-content')).not.toBeInTheDocument();

    expect(heading()).not.toHaveClass('sr-only');
    const when = heading().querySelector('time');
    expect(when).not.toBeNull();
    expect(when).not.toHaveClass('sr-only');
    expect(when?.closest('.sr-only')).toBeNull();
    expect(when).toHaveAttribute('datetime', '2026-12-22T10:41:00.000Z');
  });

  it('offers no action: nothing in it is to edit, fork, copy or read aloud', () => {
    renderRow(switchRow());
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('stays a system row when the line came through empty', () => {
    renderRow(switchRow({ text: '', metadata: { collabSystem: { kind: 'model' } } }));
    const turn = document.querySelector('[data-system-turn]');
    expect(turn).toBeInTheDocument();
    expect(screen.getByText('com_ui_system_event')).toBeInTheDocument();
    expect(turn).not.toHaveClass('user-turn');
    expect(screen.getByTestId('message-body')).toBeEmptyDOMElement();
  });

  it('leaves an ordinary user message its bubble and its actions', () => {
    renderRow(row({ isUserSubmitted: true, text: 'hello' }));
    expect(document.querySelector('[data-system-turn]')).toBeNull();
    expect(screen.getByTestId('message-body')).toHaveClass('bg-surface-user-message');
    expect(screen.getByTestId('message-content')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_edit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_fork_open_menu' })).toBeInTheDocument();
  });
});
