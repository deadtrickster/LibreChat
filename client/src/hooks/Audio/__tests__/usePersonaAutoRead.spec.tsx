import React from 'react';
import { RecoilRoot } from 'recoil';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import usePersonaAutoRead from '../usePersonaAutoRead';
import store from '~/store';

const mockSpeak = jest.fn();
const mockStop = jest.fn();
jest.mock('../personaSpeaker', () => ({
  speakPersonaText: (...args: unknown[]) => mockSpeak(...args),
  personaSpeaker: { stop: () => mockStop() },
}));

const vega = {
  personaId: 'vega',
  name: 'Vega',
  homeConversationId: 'home-vega',
  voices: { ru: 'ru-silero-xenia', de: 'de-female' },
};
const mockPersonas = { mine: [vega], present: [] as (typeof vega)[] };
jest.mock('librechat-data-provider/react-query', () => ({
  usePersonasEnabledQuery: () => ({ data: { enabled: true } }),
  usePersonasQuery: () => ({ data: mockPersonas.mine }),
  useConversationPersonasQuery: () => ({ data: mockPersonas.present }),
}));

const msg = (m: Partial<TMessage>): TMessage =>
  ({ isCreatedByUser: false, text: '', parentMessageId: 'p0', ...m }) as TMessage;

function setup(
  conversationId: string,
  history: TMessage[],
  { autoRead = true, override }: { autoRead?: boolean; override?: boolean } = {},
) {
  const queryClient = new QueryClient();
  queryClient.setQueryData([QueryKeys.messages, conversationId], history);
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <RecoilRoot
      initializeState={({ set }) => {
        set(store.textToSpeech, true);
        set(store.engineTTS, 'external');
        set(store.voice, 'en-heart');
        set(store.personaAutoRead, autoRead);
        if (override !== undefined) {
          set(store.personaAutoReadByConversation, { [conversationId]: override });
        }
      }}
    >
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </RecoilRoot>
  );
  const view = renderHook(
    ({ isSubmitting }) => usePersonaAutoRead({ conversationId, isSubmitting }),
    { wrapper, initialProps: { isSubmitting: false } },
  );
  const add = (...messages: TMessage[]) =>
    act(() => {
      queryClient.setQueryData<TMessage[]>([QueryKeys.messages, conversationId], (prev = []) => {
        const ids = new Set(messages.map((m) => m.messageId));
        return [...prev.filter((m) => !ids.has(m.messageId)), ...messages];
      });
    });
  const replace = (messages: TMessage[]) =>
    act(() => {
      queryClient.setQueryData([QueryKeys.messages, conversationId], messages);
    });
  return { ...view, add, replace };
}

describe('usePersonaAutoRead', () => {
  beforeEach(() => {
    mockSpeak.mockClear();
    mockStop.mockClear();
    mockPersonas.present = [];
  });

  test('a persona reply arriving in a group chat is spoken with its voices; history is not', () => {
    mockPersonas.present = [vega];
    const old = msg({ messageId: 'old', text: 'Старое.', metadata: { personaId: 'vega' } });
    const { add } = setup('group', [old]);
    expect(mockSpeak).not.toHaveBeenCalled();

    add(msg({ messageId: 'human', isCreatedByUser: true, text: 'Привет, Вега!' }));
    add(
      msg({
        messageId: 'r1',
        parentMessageId: 'human',
        text: 'Привет! Рада тебя видеть.',
        metadata: { personaId: 'vega' },
      }),
    );
    expect(mockSpeak).toHaveBeenCalledTimes(1);
    expect(mockSpeak).toHaveBeenCalledWith({
      messageId: 'human:vega',
      text: 'Привет! Рада тебя видеть.',
      done: true,
      voices: vega.voices,
      fallbackVoice: 'en-heart',
    });
  });

  test('auto-read off stays silent; the conversation toggle overrides the user setting', () => {
    const reply = msg({ messageId: 'r', text: 'Hallo!', metadata: { personaId: 'vega' } });
    mockPersonas.present = [vega];
    setup('quiet', [], { autoRead: false }).add(reply);
    expect(mockSpeak).not.toHaveBeenCalled();

    setup('loud', [], { autoRead: false, override: true }).add(reply);
    expect(mockSpeak).toHaveBeenCalledTimes(1);

    mockSpeak.mockClear();
    setup('muted', [], { autoRead: true, override: false }).add(reply);
    expect(mockSpeak).not.toHaveBeenCalled();
  });

  test('a home chat reply speaks while streaming and is done when the stream ends', () => {
    const { add, replace, rerender } = setup('home-vega', []);
    rerender({ isSubmitting: true });
    add(
      msg({ messageId: 'u1', isCreatedByUser: true, text: 'Hi Vega' }),
      msg({ messageId: 'u1_', parentMessageId: 'u1', text: 'Hi! I am' }),
    );
    expect(mockSpeak).toHaveBeenLastCalledWith(
      expect.objectContaining({ messageId: 'u1:vega', text: 'Hi! I am', done: false }),
    );
    add(msg({ messageId: 'u1_', parentMessageId: 'u1', text: 'Hi! I am Vega. Nice' }));
    expect(mockSpeak).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: 'Hi! I am Vega. Nice', done: false }),
    );
    // The saved reply gets its own id; it is the same utterance by its parent.
    replace([
      msg({ messageId: 'u1', isCreatedByUser: true, text: 'Hi Vega' }),
      msg({ messageId: 'final', parentMessageId: 'u1', text: 'Hi! I am Vega. Nice to meet you.' }),
    ]);
    rerender({ isSubmitting: false });
    expect(mockSpeak).toHaveBeenLastCalledWith(
      expect.objectContaining({
        messageId: 'u1:vega',
        text: 'Hi! I am Vega. Nice to meet you.',
        done: true,
      }),
    );
  });

  test('a chat without personas stays silent', () => {
    setup('plain', []).add(msg({ messageId: 'a1', text: 'An assistant answer.' }));
    expect(mockSpeak).not.toHaveBeenCalled();
  });
});
