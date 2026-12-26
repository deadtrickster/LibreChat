import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EModelEndpoint, ErrorTypes, QueryKeys } from 'librechat-data-provider';
import type { TConversation, TMessage } from 'librechat-data-provider';
import type { MessagesViewContextValue } from '~/Providers/MessagesViewContext';
import type { ChatContract } from '~/hooks/Chat/contract';
import {
  MessagesViewContext,
  MessagesSubmittingContext,
  MessagesOperationsContext,
} from '~/Providers/MessagesViewContext';
import { MessageContext } from '~/Providers/MessageContext';
import FallbackSwitchActions from '../Error/fallback';
import { ChatContext } from '~/Providers/ChatContext';
import translation from '~/locales/en/translation.json';

const catalog = translation as Record<string, string>;

const mockMutate = jest.fn();
const mockShowToast = jest.fn();
const mockSetConversation = jest.fn();
let mockMutationOptions: {
  onSuccess?: (data: unknown) => void;
  onError?: (error: unknown) => void;
} = {};
let mockStartup: { fallbackModel?: { endpoint: string; model: string; label: string } } = {};

jest.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key: string, values?: Record<string, unknown>): string => {
      const book = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
      const template = book[key] ?? key;
      if (!values) {
        return template;
      }
      return template.replace(/\{\{(\w+)\}\}/g, (match, name) =>
        values[name] != null ? String(values[name]) : match,
      );
    },
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: mockStartup }),
}));

jest.mock('~/data-provider/Social', () => ({
  useSwitchToFallbackMutation: (options: typeof mockMutationOptions) => {
    mockMutationOptions = options ?? {};
    return { mutate: mockMutate, isLoading: false };
  },
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: mockShowToast }),
}));

const outOfBalance = JSON.stringify({
  type: ErrorTypes.UPSTREAM_MODEL_ERROR,
  reason: 'out_of_balance',
  status: 402,
  message: 'insufficient credits',
});

const busy = JSON.stringify({
  type: ErrorTypes.UPSTREAM_MODEL_ERROR,
  reason: 'busy',
  status: 429,
});

function renderActions({
  text = outOfBalance,
  readOnly = false,
  isSubmitting = false,
  withChat = true,
  queryClient: provided,
  chatConversation = {},
  paneKeys = ['convo'],
}: {
  text?: string;
  readOnly?: boolean;
  isSubmitting?: boolean;
  withChat?: boolean;
  queryClient?: QueryClient;
  /** What the live chat runs now, as its own state holds it. */
  chatConversation?: Partial<TConversation>;
  /** The cache keys the pane reads, the first one when asked without a key. */
  paneKeys?: string[];
} = {}) {
  const queryClient =
    provided ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const conversation0 = {
    conversationId: 'convo',
    endpoint: 'Broke',
    model: 'broke-402',
  } as unknown as TConversation;
  const conversation = { ...conversation0, ...chatConversation };
  /* The chat's own state is what the card reads; the message's conversation only names the chat. */
  const chatState = { ...conversation0, ...chatConversation };
  const view = {
    conversation,
    conversationId: 'convo',
    readOnly,
    isSubmitting,
    ask: jest.fn(),
    regenerate: jest.fn(),
    handleContinue: jest.fn(),
    getMessages: () => undefined,
    setMessages: jest.fn(),
  } as unknown as MessagesViewContextValue;
  const tree = (
    <MessagesOperationsContext.Provider value={view}>
      <MessagesSubmittingContext.Provider value={isSubmitting}>
        <MessagesViewContext.Provider value={view}>
          <MessageContext.Provider
            value={{ messageId: 'a1', conversationId: 'convo', isExpanded: true }}
          >
            <FallbackSwitchActions text={text} />
          </MessageContext.Provider>
        </MessagesViewContext.Provider>
      </MessagesSubmittingContext.Provider>
    </MessagesOperationsContext.Provider>
  );
  render(
    <QueryClientProvider client={queryClient}>
      {withChat ? (
        <ChatContext.Provider
          value={
            {
              conversation: chatState,
              setConversation: mockSetConversation,
              getMessages: () =>
                queryClient.getQueryData<TMessage[]>([QueryKeys.messages, paneKeys[0]]),
              setMessages: (messages: TMessage[]) =>
                paneKeys.forEach((key) =>
                  queryClient.setQueryData<TMessage[]>([QueryKeys.messages, key], messages),
                ),
            } as unknown as ChatContract
          }
        >
          {tree}
        </ChatContext.Provider>
      ) : (
        tree
      )}
    </QueryClientProvider>,
  );
  return { queryClient, conversation };
}

describe('FallbackSwitchActions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockStartup = {
      fallbackModel: { endpoint: 'openAI', model: 'gpt-4o', label: 'Workstation' },
    };
  });

  it('offers the deployment fallback under a provider that is out of balance', () => {
    renderActions();

    expect(
      screen.getByRole('button', {
        name: catalog.com_ui_switch_to_model.replace('{{0}}', 'Workstation'),
      }),
    ).toBeInTheDocument();
  });

  it('moves the chat, and only the chat, when it is taken', () => {
    renderActions();

    fireEvent.click(screen.getByRole('button', { name: /Switch to Workstation/ }));

    expect(mockMutate).toHaveBeenCalledWith({ conversationId: 'convo' });
  });

  it('names no way out when the deployment sets no fallback', () => {
    mockStartup = {};
    renderActions();

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers nothing for a provider that is only busy', () => {
    renderActions({ text: busy });

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps the offer out of a chat nobody can write to', () => {
    renderActions({ readOnly: true });

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says nothing outside a live chat, where there is no conversation to move', () => {
    renderActions({ withChat: false });

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  /** The move was made: the card under the old failure has nothing left to offer. */
  it('offers nothing once the chat already runs the fallback', () => {
    renderActions({
      chatConversation: { endpoint: EModelEndpoint.openAI, model: 'gpt-4o' },
    });

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('tells the picker to re-read the endpoints, so the grey appears without a reload', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidated = jest.spyOn(queryClient, 'invalidateQueries');

    renderActions({ queryClient });

    expect(invalidated).toHaveBeenCalledWith([QueryKeys.endpoints]);
  });

  it('leaves the picker alone for a failure that is not the provider dying', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidated = jest.spyOn(queryClient, 'invalidateQueries');

    renderActions({ text: busy, queryClient });

    expect(invalidated).not.toHaveBeenCalled();
  });

  /** The row the server wrote belongs in this transcript as soon as the switch lands. */
  it('puts the chat on the fallback and shows the row that says so', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData<TMessage[]>([QueryKeys.messages, 'convo'], []);
    renderActions({ queryClient });

    mockMutationOptions.onSuccess?.({
      selection: { endpoint: 'openAI', endpointType: null, model: 'gpt-4o', spec: null },
      message: {
        messageId: 'switch-1',
        conversationId: 'convo',
        text: 'Broke is out - now on Workstation',
      },
      unchanged: false,
    });

    expect(mockSetConversation).toHaveBeenCalled();
    const rows = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, 'convo']);
    expect(rows?.map((row) => row.messageId)).toEqual(['switch-1']);
  });

  it('shows the row in a chat still read under the new-chat key', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData<TMessage[]>([QueryKeys.messages, 'new'], []);
    renderActions({ queryClient, paneKeys: ['new', 'convo'] });

    mockMutationOptions.onSuccess?.({
      selection: { endpoint: 'openAI', endpointType: null, model: 'gpt-4o', spec: null },
      message: { messageId: 'switch-1', conversationId: 'convo', text: 'Broke is out' },
      unchanged: false,
    });

    for (const key of ['new', 'convo']) {
      const rows = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, key]);
      expect(rows?.map((row) => row.messageId)).toEqual(['switch-1']);
    }
  });

  /** The server nulls them; the chat's own copy must agree before the next message is built. */
  it('leaves the agent or assistant behind when the chat ran one', () => {
    renderActions({ chatConversation: { agent_id: 'agent-1' } });

    mockMutationOptions.onSuccess?.({
      selection: { endpoint: 'openAI', endpointType: null, model: 'gpt-4o', spec: null },
      message: null,
      unchanged: false,
    });

    const update = mockSetConversation.mock.calls[0][0];
    const next = update({ endpoint: 'agents', model: 'm', agent_id: 'agent-1', spec: 'old-spec' });
    expect(next).toMatchObject({ endpoint: 'openAI', model: 'gpt-4o' });
    expect(next).not.toHaveProperty('agent_id');
    expect(next).not.toHaveProperty('spec');
  });

  it('says so when the switch does not happen', () => {
    renderActions();

    mockMutationOptions.onError?.(new Error('nope'));

    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ message: catalog.com_ui_switch_to_model_failed }),
    );
  });
});
