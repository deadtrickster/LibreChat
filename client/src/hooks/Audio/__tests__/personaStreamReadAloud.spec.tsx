import React from 'react';
import { RecoilRoot } from 'recoil';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import usePersonaAutoRead from '../usePersonaAutoRead';
import { PersonaSpeaker, personaSpeaker } from '../personaSpeaker';
import type { PersonaSpeech, SpeechPlayback } from '../personaSpeaker';
import { applyPersonaStream } from '~/hooks/Collab/useCollabEvents';
import type { CollabEvent, PersonaStreams } from '~/hooks/Collab/useCollabEvents';
import store from '~/store';

const vega = {
  personaId: 'vega',
  name: 'Vega',
  homeConversationId: 'home-vega',
  voices: { de: 'de-female', en: 'en-emma' },
};
jest.mock('librechat-data-provider/react-query', () => ({
  usePersonasEnabledQuery: () => ({ data: { enabled: true } }),
  usePersonasQuery: () => ({ data: [] }),
  useConversationPersonasQuery: () => ({ data: [vega] }),
}));

type Call = { text: string; voice: string; finish: () => void };

/** A real PersonaSpeaker whose speech server answers when the test lets it. */
function speechRig() {
  const calls: Call[] = [];
  const speaker = new PersonaSpeaker({
    fetchSpeech: (text, voice) =>
      new Promise((resolve) => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((r) => (release = r));
        let sent = false;
        const body = {
          getReader: () => ({
            read: async () => {
              if (sent) {
                return { done: true, value: undefined };
              }
              await gate;
              sent = true;
              return { done: false, value: new Uint8Array([1, 2, 3]) };
            },
            releaseLock: () => undefined,
          }),
        };
        calls.push({ text, voice, finish: release });
        resolve({ ok: true, status: 200, body } as unknown as Response);
      }),
    createPlayback: () =>
      ({
        append() {},
        pieceDone() {},
        end() {},
        stop() {},
        onEnded: () => undefined,
      }) as SpeechPlayback,
  });
  return { speaker, calls };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('persona stream read-aloud', () => {
  let updateSpy: jest.SpyInstance;
  let stopSpy: jest.SpyInstance;

  afterEach(() => {
    updateSpy?.mockRestore();
    stopSpy?.mockRestore();
  });

  test('a streamed persona reply speaks at its first sentence before the stream ends', async () => {
    const conv = 'group-stream';
    const { speaker, calls } = speechRig();
    updateSpy = jest
      .spyOn(personaSpeaker, 'update')
      .mockImplementation((speech: PersonaSpeech) => speaker.update(speech));
    stopSpy = jest.spyOn(personaSpeaker, 'stop').mockImplementation(() => undefined);

    const queryClient = new QueryClient();
    queryClient.setQueryData([QueryKeys.messages, conv], [
      {
        messageId: 'h1',
        conversationId: conv,
        parentMessageId: 'p0',
        isCreatedByUser: true,
        text: 'Erzähl was',
      } as TMessage,
    ]);

    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <RecoilRoot
        initializeState={({ set }) => {
          set(store.textToSpeech, true);
          set(store.engineTTS, 'external');
          set(store.voice, 'en-heart');
          set(store.personaAutoRead, true);
        }}
      >
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </RecoilRoot>
    );
    renderHook(() => usePersonaAutoRead({ conversationId: conv, isSubmitting: false }), {
      wrapper,
    });

    const streams: PersonaStreams = new Map();
    const skeleton = {
      messageId: 'p1',
      conversationId: conv,
      parentMessageId: 'h1',
      isCreatedByUser: false,
      sender: 'Vega',
      text: '',
      metadata: { personaId: 'vega' },
    } as TMessage;
    const push = (event: CollabEvent) =>
      act(() => {
        queryClient.setQueryData<TMessage[]>([QueryKeys.messages, conv], (prev) =>
          applyPersonaStream(streams, prev, event),
        );
      });
    const delta = (index: number, text: string) =>
      ({
        type: 'persona_delta',
        conversationId: conv,
        personaId: 'vega',
        messageId: 'p1',
        index,
        delta: text,
        message: skeleton,
      }) as CollabEvent;

    push(delta(0, 'Hallo'));
    await act(flush);
    expect(calls).toHaveLength(0);

    // The first sentence is complete while the reply is still streaming.
    push(delta(5, '! Ich bin'));
    await act(flush);
    expect(calls.map((c) => c.text)).toEqual(['Hallo!']);
    expect(calls[0].voice).toBe('de-female');

    push(delta(14, ' Vega. Wie'));
    await act(flush);
    expect(calls).toHaveLength(1);
    calls[0].finish();
    await act(flush);
    expect(calls.map((c) => c.text)).toEqual(['Hallo!', 'Ich bin Vega.']);

    act(() => {
      queryClient.setQueryData<TMessage[]>([QueryKeys.messages, conv], (prev = []) => [
        ...prev.filter((m) => m.messageId !== 'p1'),
        {
          ...skeleton,
          messageId: 'p1-final',
          text: 'Hallo! Ich bin Vega. Wie geht es dir?',
          unfinished: false,
        } as TMessage,
      ]);
    });
    await act(flush);
    calls[1].finish();
    await act(flush);
    expect(calls.map((c) => c.text)).toEqual([
      'Hallo!',
      'Ich bin Vega.',
      'Wie geht es dir?',
    ]);
  });
});
