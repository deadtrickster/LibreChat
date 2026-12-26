import React, { useMemo, useState } from 'react';
import { RecoilRoot } from 'recoil';
import { DndProvider } from 'react-dnd';
import { useForm } from 'react-hook-form';
import { getDefaultStore, useAtom } from 'jotai';
import userEvent from '@testing-library/user-event';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { BrowserRouter as Router } from 'react-router-dom';
import { QueryKeys, EModelEndpoint } from 'librechat-data-provider';
import { filesFamily, isSubmittingFamily } from '@librechat/chat/react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import type { TConversation, TFile, TPersona, TSocialMember } from 'librechat-data-provider';
import type { dataService } from 'librechat-data-provider';
import type { ChatFormValues } from '~/common';
import { createMessageCache } from '~/Providers/ChatHostContext';
import { ChatContext, ChatFormProvider } from '~/Providers';
import { TargetContext } from '~/Providers/TargetContext';
import { AuthContextProvider } from '~/hooks/AuthContext';
import { SteerHostTestProvider } from 'test/steerHost';
import { startupConfigKey } from '~/data-provider';
import ChatForm from '../ChatForm';
import store from '~/store';

jest.mock('~/hooks/Roles/useRoleCan', () => ({
  __esModule: true,
  default: () => true,
  useRoleCapabilities: () => () => true,
}));
jest.mock('../../../../../../packages/data-provider/src/data-service', () => ({
  ...jest.requireActual('../../../../../../packages/data-provider/src/data-service'),
  getSocialEnabled: jest.fn(),
  getConversationMembers: jest.fn(),
  addConversationMember: jest.fn(),
  getContacts: jest.fn(),
}));
jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    postConversationMessage: (...args: unknown[]) => mockPostConversationMessage(...args),
  };
});
jest.mock('../../../../../../packages/data-provider/src/personas', () => ({
  ...jest.requireActual('../../../../../../packages/data-provider/src/personas'),
  getConversationPersonas: jest.fn(),
  getPersonaFloor: jest.fn(),
  getPersonasEnabled: jest.fn(),
  listPersonas: jest.fn(),
}));

const mockPostConversationMessage = jest.fn();

const api = jest.mocked(
  jest.requireMock<typeof dataService>('../../../../../../packages/data-provider/src/data-service'),
);
const personaApi = jest.mocked(
  jest.requireMock<typeof import('../../../../../../packages/data-provider/src/personas')>(
    '../../../../../../packages/data-provider/src/personas',
  ),
);

const startupConfig = { interface: { contextUsage: true }, modelSpecs: { list: [] } };

const chat = (conversationId: string) =>
  ({
    conversationId,
    endpoint: EModelEndpoint.openAI,
    model: 'gpt-4o',
    title: 'Family',
    /* `always`: the shared "AI replies" default for two people is `mentions`, whose bot entry
       would otherwise sit first in this popup. */
    collabReplies: 'always',
  }) as TConversation;

const persona = (personaId: string, name: string): TPersona => ({
  personaId,
  owner: 'me',
  name,
  avatar: null,
  homeConversationId: `home-${personaId}`,
  endpoint: 'openAI',
  model: 'gpt-4.1',
  agentId: null,
});

const ME: TSocialMember = { userId: 'me', name: 'Me', username: 'me', role: 'owner' };
const ANNA: TSocialMember = { userId: 'u-anna', name: 'Anna', username: 'anna', role: 'member' };
const MARK: TSocialMember = { userId: 'u-mark', name: 'Марк', username: 'mark', role: 'member' };

function Harness({ conversation, userId }: { conversation: TConversation; userId: string }) {
  const queryClient = useQueryClient();
  const messageCache = useMemo(() => createMessageCache(queryClient), [queryClient]);
  const [files, setFiles] = useAtom(filesFamily(0));
  const [isSubmitting] = useAtom(isSubmittingFamily(0));
  const [, setFilesLoading] = useState(false);
  const methods = useForm<ChatFormValues>({ defaultValues: { text: '' } });

  const chatHelpers = useMemo(
    () =>
      ({
        index: 0,
        conversation,
        setConversation: () => undefined,
        files,
        setFiles,
        isSubmitting,
        setIsSubmitting: () => undefined,
        filesLoading: false,
        setFilesLoading,
        newConversation: () => undefined,
        handleStopGenerating: () => undefined,
        stopGenerating: () => Promise.resolve(),
        getMessages: (targetConversationId?: string | null) =>
          messageCache.read(targetConversationId ?? conversation.conversationId ?? ''),
        messagesKey: conversation.conversationId ?? '',
        latestMessageId: undefined,
        latestMessageDepth: undefined,
        subscribeMessages: (onChange: () => void) =>
          messageCache.subscribe(conversation.conversationId ?? '', onChange),
        getMessagesRevision: () => messageCache.revision(conversation.conversationId ?? ''),
        useLiveAttachments: () => ({}),
        getMappingOptions: () => ({}),
        feedbackEnabled: false,
        setMessages: () => undefined,
        ask: () => undefined,
        regenerate: () => undefined,
        setSiblingIdx: () => undefined,
        abortScroll: false,
        setAbortScroll: () => undefined,
        preset: null,
        setPreset: () => undefined,
        optionSettings: {},
        setOptionSettings: () => undefined,
        handleRegenerate: () => undefined,
        handleContinue: () => undefined,
      }) as unknown as React.ContextType<typeof ChatContext>,
    [files, setFiles, isSubmitting, messageCache, conversation],
  );

  return (
    <ChatFormProvider {...methods}>
      <ChatContext.Provider value={chatHelpers}>
        <TargetContext.Provider
          value={{ ready: true, pending: false, failed: false, retry: () => {} }}
        >
          <ChatForm
            key={userId}
            index={0}
            isLandingPage={false}
            enterToSend={true}
            footerBelow={false}
            centerFormOnLanding={false}
          />
        </TargetContext.Provider>
      </ChatContext.Provider>
    </ChatFormProvider>
  );
}

function renderComposer({
  conversationId = 'c1',
  userId = 'me',
}: { conversationId?: string; userId?: string } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } },
  });
  queryClient.setQueryData(startupConfigKey(true), startupConfig);
  queryClient.setQueryData(startupConfigKey(false), startupConfig);
  queryClient.setQueryData<TFile[]>([QueryKeys.files], []);
  queryClient.setQueryData([QueryKeys.endpoints], { [EModelEndpoint.openAI]: { order: 0 } });

  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot
        initializeState={({ set }) => {
          set(store.user, { id: userId, name: 'Me', username: 'me', role: 'USER' } as never);
        }}
      >
        <SteerHostTestProvider>
          <Router>
            <AuthContextProvider authConfig={{ loginRedirect: '', test: true }}>
              <DndProvider backend={HTML5Backend}>
                <Harness conversation={chat(conversationId)} userId={userId} />
              </DndProvider>
            </AuthContextProvider>
          </Router>
        </SteerHostTestProvider>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

const typeAt = async (text = '@') => {
  const box = (await screen.findByTestId('text-input')) as HTMLTextAreaElement;
  await userEvent.type(box, text);
  return box;
};

const popup = () => screen.findByRole('listbox', { name: 'Mention in this chat' });

beforeEach(() => {
  localStorage.clear();
  api.getSocialEnabled.mockResolvedValue({ enabled: true });
  api.getConversationMembers.mockResolvedValue([ME, ANNA, MARK]);
  api.addConversationMember.mockResolvedValue({ added: ['u-mark'] });
  api.getContacts.mockResolvedValue([
    { userId: 'u-mark', name: 'Марк', username: 'mark', relation: 'friend', since: '' },
    { userId: 'u-anna', name: 'Anna', username: 'anna', relation: 'family', since: '' },
  ]);
  personaApi.getConversationPersonas.mockResolvedValue([persona('p1', 'Tutor')]);
  mockPostConversationMessage.mockResolvedValue({ message: {}, invited: [], notices: [] });
});

afterEach(() => {
  getDefaultStore().set(filesFamily(0), new Map());
});

describe('ChatForm @ mention with social on', () => {
  it('lists the people of this chat and its personas, never me', async () => {
    renderComposer();
    await typeAt();

    const box = await popup();
    const people = await within(box).findByRole('group', { name: 'People in this chat' });
    expect(people).toHaveTextContent('@Anna');
    expect(people).toHaveTextContent('@Марк');
    expect(people).not.toHaveTextContent('@Me');
    expect(within(box).getByRole('group', { name: 'Personas in this chat' })).toHaveTextContent(
      '@Tutor',
    );
  }, 20000);

  it('offers my contacts under Invite while nobody else is in the chat', async () => {
    api.getConversationMembers.mockResolvedValue([ME]);
    personaApi.getConversationPersonas.mockResolvedValue([]);
    renderComposer();
    await typeAt();

    const box = await popup();
    const invite = await within(box).findByRole('group', { name: 'Invite people' });
    expect(invite).toHaveTextContent('@Anna');
    expect(invite).toHaveTextContent('@Марк');
    expect(within(box).queryByRole('group', { name: 'People in this chat' })).toBeNull();
  }, 20000);

  it('brings a contact into the chat when picked from Invite', async () => {
    api.getConversationMembers.mockResolvedValue([ME]);
    personaApi.getConversationPersonas.mockResolvedValue([]);
    renderComposer();
    const box = await typeAt('@мар');

    await userEvent.click(await screen.findByRole('option', { name: '@Марк' }));

    await waitFor(() =>
      expect(api.addConversationMember).toHaveBeenCalledWith('c1', { userId: 'u-mark' }),
    );
    expect(box.value).toBe('@Марк ');
  }, 20000);

  it('lists my contacts on @ in a new chat, which has no members yet', async () => {
    renderComposer({ conversationId: 'new' });
    await typeAt();

    const listbox = await popup();
    expect(await within(listbox).findByRole('group', { name: 'Invite people' })).toHaveTextContent(
      '@Anna',
    );
    expect(api.getConversationMembers).not.toHaveBeenCalled();
  }, 20000);

  it('filters on name and username, whatever the case', async () => {
    renderComposer();
    await typeAt('@anna');

    const box = await popup();
    expect(within(box).getByRole('option', { name: '@Anna' })).toBeInTheDocument();
    expect(within(box).queryByRole('option', { name: '@Марк' })).toBeNull();

    await userEvent.clear(await screen.findByTestId('text-input'));
    await typeAt('@MARK');
    const second = await popup();
    expect(within(second).getByRole('option', { name: '@Марк' })).toBeInTheDocument();
    expect(within(second).queryByRole('option', { name: '@Anna' })).toBeNull();
  }, 20000);

  it('moves with the arrow keys, picks with Enter and closes on Escape', async () => {
    renderComposer();
    const box = await typeAt();

    const listbox = await popup();
    const options = within(listbox).getAllByRole('option');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');

    await userEvent.keyboard('{ArrowDown}');
    expect(within(await popup()).getAllByRole('option')[1]).toHaveAttribute(
      'aria-selected',
      'true',
    );

    await userEvent.keyboard('{Enter}');
    expect(box.value).toBe('@Марк ');

    await userEvent.clear(box);
    await typeAt();
    await popup();
    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('listbox', { name: 'Mention in this chat' })).toBeNull(),
    );
  }, 20000);

  it('offers no invite to a member who does not own the chat', async () => {
    personaApi.getConversationPersonas.mockResolvedValue([]);
    renderComposer({ userId: 'u-anna' });
    await typeAt();

    const listbox = await popup();
    const people = await within(listbox).findByRole('group', { name: 'People in this chat' });
    expect(people).toHaveTextContent('@Марк');
    expect(within(listbox).queryByRole('group', { name: 'Invite people' })).toBeNull();
  }, 20000);

  it('shows an inline note when a typed @contact could not be invited', async () => {
    personaApi.getConversationPersonas.mockResolvedValue([]);
    mockPostConversationMessage.mockResolvedValue({
      message: {},
      invited: [],
      notices: [{ code: 'only_owner_can_invite', userId: 'u-mark', name: 'Марк' }],
    });
    renderComposer({ userId: 'u-anna' });
    const box = await typeAt('@Марк hi');
    await userEvent.type(box, '{Enter}');

    await waitFor(() =>
      expect(mockPostConversationMessage).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ text: '@Марк hi' }),
      ),
    );
    expect(await screen.findByText(/Only the owner can invite Марк/)).toBeInTheDocument();
  }, 20000);
});

describe('ChatForm @ mention with social off', () => {
  beforeEach(() => {
    api.getSocialEnabled.mockResolvedValue({ enabled: false });
  });

  it('keeps the old @ behaviour: the model mention opens, not the chat one', async () => {
    renderComposer();
    await typeAt();

    expect(
      await screen.findByPlaceholderText(
        'Mention an endpoint, assistant, or preset to quickly switch to it',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('listbox', { name: 'Mention in this chat' })).toBeNull();
    expect(api.getConversationMembers).not.toHaveBeenCalled();
  }, 20000);
});
