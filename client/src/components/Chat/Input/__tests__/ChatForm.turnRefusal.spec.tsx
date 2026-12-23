import React, { useMemo, useState } from 'react';
import { getDefaultStore, useAtom } from 'jotai';
import { filesFamily, isSubmittingFamily, turnRefusalFamily } from '@librechat/chat/react';
import '@testing-library/jest-dom';
import axios from 'axios';
import { RecoilRoot } from 'recoil';
import { DndProvider } from 'react-dnd';
import { useForm } from 'react-hook-form';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { BrowserRouter as Router } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryKeys, EModelEndpoint } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import type { TConversation } from 'librechat-data-provider';
import type { ChatFormValues } from '~/common';
import { createMessageCache } from '~/Providers/ChatHostContext';
import { ChatContext, ChatFormProvider } from '~/Providers';
import { AuthContextProvider } from '~/hooks/AuthContext';
import { SteerHostTestProvider } from 'test/steerHost';
import ChatForm from '../ChatForm';

const startupConfig = { interface: { contextUsage: true }, modelSpecs: { list: [] } };
const originalAdapter = axios.defaults.adapter;

beforeEach(() => {
  axios.defaults.adapter = async (config) => {
    if (config.url === '/api/config') {
      return { data: startupConfig, status: 200, statusText: 'OK', headers: {}, config };
    }
    throw new Error(`Composer fixture blocks unexpected requests: ${config.url}`);
  };
});

afterEach(() => {
  axios.defaults.adapter = originalAdapter;
  getDefaultStore().set(turnRefusalFamily(0), null);
});

const conversation = {
  conversationId: 'conversation-1',
  endpoint: EModelEndpoint.openAI,
  model: 'gpt-4o',
  title: 'Chat',
} as TConversation;

function Harness() {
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
        setMessages: (messages) => messageCache.write(conversation.conversationId ?? '', messages),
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
      }) satisfies React.ContextType<typeof ChatContext>,
    [files, setFiles, isSubmitting, messageCache],
  );

  return (
    <ChatFormProvider {...methods}>
      <ChatContext.Provider value={chatHelpers}>
        <ChatForm index={0} isLandingPage={false} footerBelow={false} centerFormOnLanding={false} />
      </ChatContext.Provider>
    </ChatFormProvider>
  );
}

function renderComposer() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient.setQueryData([QueryKeys.files], []);
  queryClient.setQueryData([QueryKeys.endpoints], { openai: { order: 1 } });

  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot>
        <SteerHostTestProvider>
          <Router>
            <AuthContextProvider authConfig={{ loginRedirect: '', test: true }}>
              <DndProvider backend={HTML5Backend}>
                <Harness />
              </DndProvider>
            </AuthContextProvider>
          </Router>
        </SteerHostTestProvider>
      </RecoilRoot>
    </QueryClientProvider>,
  );
}

describe('ChatForm turn refusal line', () => {
  test('shows why a send never left and clears it on the next edit', async () => {
    getDefaultStore().set(turnRefusalFamily(0), { code: 'busy' });
    renderComposer();

    expect(await screen.findByTestId('turn-refusal')).toHaveTextContent(
      'A turn is still starting. Send again in a moment.',
    );

    fireEvent.change(await screen.findByTestId('text-input'), { target: { value: 'next' } });
    await waitFor(() => expect(screen.queryByTestId('turn-refusal')).not.toBeInTheDocument());
  }, 20000);

  test('hands the words of a turn that never started back into an empty box', async () => {
    getDefaultStore().set(turnRefusalFamily(0), { code: 'start_failed', text: 'my draft' });
    renderComposer();

    const textarea = await screen.findByTestId('text-input');
    await waitFor(() => expect(textarea).toHaveValue('my draft'));
    expect(screen.getByTestId('turn-refusal')).toHaveTextContent(
      'Nothing was sent: this chat could not start the turn.',
    );
  }, 20000);

  test('does not overwrite words already in the box', async () => {
    renderComposer();
    const textarea = await screen.findByTestId('text-input');
    fireEvent.change(textarea, { target: { value: 'mine' } });

    act(() => {
      getDefaultStore().set(turnRefusalFamily(0), { code: 'start_failed', text: 'older' });
    });

    expect(textarea).toHaveValue('mine');
  }, 20000);

  test('shows the server’s own sentence when it refused in words of its own', async () => {
    getDefaultStore().set(turnRefusalFamily(0), {
      code: 'refused',
      detail: 'This chat is read-only.',
    });
    renderComposer();

    expect(await screen.findByTestId('turn-refusal')).toHaveTextContent('This chat is read-only.');
  }, 20000);
});
