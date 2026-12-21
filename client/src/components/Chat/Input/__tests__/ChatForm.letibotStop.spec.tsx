import React, { useMemo, useState } from 'react';
import { getDefaultStore, useAtom } from 'jotai';
import {
  activeGenerationCreatedAtByConvoId,
  filesFamily,
  isSubmittingFamily,
  resetSubmitting,
  showStopButtonByIndex,
} from '@librechat/chat/react';
import '@testing-library/jest-dom';
import axios from 'axios';
import { RecoilRoot } from 'recoil';
import { DndProvider } from 'react-dnd';
import { useForm } from 'react-hook-form';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { act, fireEvent } from '@testing-library/react';
import { BrowserRouter as Router } from 'react-router-dom';
import { render, screen, waitFor } from '@testing-library/react';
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
const handleStop = jest.fn();

/** Every request the composer made, and the answer the interrupt route gives. */
const sent: { method: string; url: string; body: unknown }[] = [];
let answerInterrupt: (config: unknown) => Promise<{ data: unknown }> = () =>
  Promise.resolve({ data: { interrupting: false, turn_id: null } });

beforeEach(() => {
  sent.length = 0;
  handleStop.mockReset();
  answerInterrupt = () => Promise.resolve({ data: { interrupting: false, turn_id: null } });
  axios.defaults.adapter = async (config) => {
    if (config.url === '/api/config') {
      return { data: startupConfig, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.url === '/api/letibot/interrupt') {
      sent.push({
        method: String(config.method).toUpperCase(),
        url: config.url,
        body: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
      });
      return {
        ...(await answerInterrupt(config)),
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    throw new Error(`Composer fixture blocks unexpected requests: ${config.url}`);
  };
  const store = getDefaultStore();
  store.set(activeGenerationCreatedAtByConvoId('conversation-1'), 42);
  store.set(showStopButtonByIndex(0), true);
});

afterEach(() => {
  axios.defaults.adapter = originalAdapter;
  const store = getDefaultStore();
  resetSubmitting(store);
  store.set(filesFamily(0), new Map());
  store.set(activeGenerationCreatedAtByConvoId('conversation-1'), null);
  store.set(showStopButtonByIndex(0), false);
});

let conversation = {
  conversationId: 'conversation-1',
  endpoint: 'letibot',
  model: 'e2e-session@staging',
  title: 'Session',
} as unknown as TConversation;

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
        handleStopGenerating: handleStop,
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
  queryClient.setQueryData([QueryKeys.endpoints], { custom: { order: 0 }, openai: { order: 1 } });

  return render(
    <QueryClientProvider client={queryClient}>
      <RecoilRoot initializeState={() => getDefaultStore().set(isSubmittingFamily(0), true)}>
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

describe('ChatForm Stop for a letibot session', () => {
  beforeEach(() => {
    conversation = {
      conversationId: 'conversation-1',
      endpoint: 'letibot',
      model: 'e2e-session@staging',
      title: 'Session',
    } as unknown as TConversation;
  });

  test('asks head-api to stop first, spinning on the button until it answered, then aborts', async () => {
    let answered: (value: { data: unknown }) => void = () => undefined;
    answerInterrupt = () => new Promise((resolve) => (answered = resolve));
    renderComposer();

    const stopButton = await screen.findByTestId('stop-generation-button');
    expect(stopButton).toBeEnabled();
    fireEvent.click(stopButton);

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'POST',
      url: '/api/letibot/interrupt',
      body: { endpoint: 'letibot', model: 'e2e-session@staging', conversationId: 'conversation-1' },
    });
    expect(stopButton).toHaveAttribute('aria-busy', 'true');
    expect(stopButton).toHaveAttribute('aria-label', 'Stopping');
    expect(stopButton.querySelector('.spinner')).not.toBeNull();
    expect(handleStop).not.toHaveBeenCalled();

    // A turn head-api no longer runs: the stream is aborted at once.
    await act(async () => {
      answered({ data: { interrupting: false, turn_id: null } });
    });

    await waitFor(() => expect(handleStop).toHaveBeenCalledTimes(1));
  }, 20000);

  test('any other endpoint aborts at once and asks nothing', async () => {
    conversation = {
      conversationId: 'conversation-1',
      endpoint: EModelEndpoint.openAI,
      model: 'gpt-4o',
      title: 'Chat',
    } as TConversation;
    renderComposer();

    fireEvent.click(await screen.findByTestId('stop-generation-button'));

    expect(handleStop).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  }, 20000);
});
