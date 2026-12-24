import { getDefaultStore } from 'jotai';
import { turnRefusalFamily } from '@librechat/chat/react';
import { QueryKeys } from 'librechat-data-provider';
import { act, renderHook } from '@testing-library/react';
import { useRecoilValue, useSetRecoilState } from 'recoil';
import type { TReasoningOverride } from 'librechat-data-provider';
import { useChatContext, useChatFormContext, useAddedChatContext } from '~/Providers';
import { useGetLatestMessage } from '~/hooks/Messages/useLatestMessage';
import { useAuthContext } from '~/hooks/AuthContext';
import { watchDraftDiscard } from '~/utils/drafts';
import useSubmitMessage from '../useSubmitMessage';

const mockSetActivePrompt = jest.fn();
const mockInvalidateQueries = jest.fn();

/* The Assistant chat is decided by its own query; these chats are never it. */
jest.mock('~/components/Assistant/useAssistantChat', () => () => ({
  me: undefined,
  isAssistantChat: false,
}));
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => ({ invalidateQueries: mockInvalidateQueries }),
}));

jest.mock('recoil', () => ({
  useRecoilValue: jest.fn(),
  useSetRecoilState: jest.fn(),
}));

const mockPostPersonaMessage = jest.fn();
const mockPostConversationMessage = jest.fn();
let mockPersonas: unknown[] | undefined;
let mockMembers: unknown[] | undefined;
let mockContacts: unknown[] | undefined;
let mockSocialEnabled = true;

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    Constants: actual.Constants,
    QueryKeys: actual.QueryKeys,
    addressedBot: actual.addressedBot,
    addressedPersona: actual.addressedPersona,
    resolveMentions: actual.resolveMentions,
    postPersonaMessage: (...args: unknown[]) => mockPostPersonaMessage(...args),
    postConversationMessage: (...args: unknown[]) => mockPostConversationMessage(...args),
    replaceSpecialVars: jest.fn(({ text }) => text),
  };
});

jest.mock('librechat-data-provider/react-query', () => ({
  usePersonasEnabledQuery: () => ({ data: { enabled: true } }),
  useConversationPersonasQuery: () => ({ data: mockPersonas }),
  useSocialEnabledQuery: () => ({ data: { enabled: mockSocialEnabled } }),
  useConversationMembersQuery: () => ({ data: mockMembers }),
  useContactsQuery: () => ({ data: mockContacts }),
}));

jest.mock('~/Providers', () => ({
  useChatContext: jest.fn(),
  useChatFormContext: jest.fn(),
  useAddedChatContext: jest.fn(),
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: jest.fn(),
}));

jest.mock('~/hooks/Messages/useLatestMessage', () => ({
  useGetLatestMessage: jest.fn(),
}));

jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    autoSendPrompts: 'autoSendPrompts',
    activePromptByIndex: jest.fn(() => 'activePromptByIndex'),
  },
}));

const mockUseRecoilValue = useRecoilValue as jest.Mock;
const mockUseSetRecoilState = useSetRecoilState as jest.Mock;
const mockUseChatContext = useChatContext as jest.Mock;
const mockUseChatFormContext = useChatFormContext as jest.Mock;
const mockUseAddedChatContext = useAddedChatContext as jest.Mock;
const mockUseAuthContext = useAuthContext as jest.Mock;
const mockUseGetLatestMessage = useGetLatestMessage as jest.Mock;

describe('useSubmitMessage', () => {
  const ask = jest.fn();
  const reset = jest.fn();
  const setMessages = jest.fn();
  const getMessages = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockPersonas = undefined;
    mockMembers = [];
    mockContacts = [];
    mockSocialEnabled = true;
    mockPostPersonaMessage.mockResolvedValue({ message: {} });
    mockPostConversationMessage.mockResolvedValue({ message: {}, invited: [], notices: [] });
    mockUseRecoilValue.mockReturnValue(false);
    mockUseSetRecoilState.mockReturnValue(mockSetActivePrompt);
    mockUseAuthContext.mockReturnValue({ user: { id: 'user-1' } });
    mockUseAddedChatContext.mockReturnValue({ conversation: null });
    mockUseChatFormContext.mockReturnValue({ reset, getValues: jest.fn(() => '') });
    mockUseGetLatestMessage.mockReturnValue(() => ({ messageId: 'assistant-message' }));
    getMessages.mockReturnValue([{ messageId: 'assistant-message' }]);
    mockUseChatContext.mockReturnValue({
      ask,
      index: 0,
      getMessages,
      setMessages,
    });
  });

  it('invalidates Undo only when an accepted send consumes the composer', () => {
    const discarded = jest.fn();
    const unsubscribe = watchDraftDiscard(discarded);
    try {
      const { result } = renderHook(useSubmitMessage);
      ask.mockReturnValueOnce(false).mockReturnValue(true);
      act(() => {
        result.current.submitMessage({ text: 'refused' });
        result.current.submitMessage({ text: 'queued', overrideFiles: [] });
      });
      expect(discarded).not.toHaveBeenCalled();
      act(() => result.current.submitMessage({ text: 'send this draft' }));
      expect(discarded.mock.calls).toEqual([[0]]);
    } finally {
      unsubscribe();
    }
  });

  it('propagates blocked submits so direct callers can preserve their text', () => {
    ask.mockReturnValue(false);

    const { result } = renderHook(() => useSubmitMessage());

    let submitted: false | void = undefined;
    act(() => {
      submitted = result.current.submitMessage({ text: 'dictated follow-up' });
    });

    expect(submitted).toBe(false);
    expect(reset).not.toHaveBeenCalled();
  });

  it.each([false, true])('preserves a refused automatic prompt (accepted=%s)', (accepted) => {
    mockUseRecoilValue.mockReturnValue(true);
    ask.mockReturnValue(accepted);
    const { result } = renderHook(() => useSubmitMessage());
    act(() => result.current.submitPrompt('selected prompt'));
    expect(ask).toHaveBeenCalledWith({ text: 'selected prompt' }, expect.any(Object));
    if (accepted) {
      expect(mockSetActivePrompt).not.toHaveBeenCalled();
      expect(reset).toHaveBeenCalled();
    } else {
      expect(mockSetActivePrompt).toHaveBeenCalledWith('selected prompt');
      expect(reset).not.toHaveBeenCalled();
    }
  });

  it('reads the tail at call time and appends it to root when missing', () => {
    const rootMessages = [{ messageId: 'root-user' }];
    const latest = { messageId: 'assistant-tail', text: 'tail' };
    const reader = jest.fn(() => latest);
    mockUseGetLatestMessage.mockReturnValue(reader);
    getMessages.mockReturnValue(rootMessages);
    ask.mockReturnValue(true);

    const { result } = renderHook(() => useSubmitMessage());
    act(() => {
      result.current.submitMessage({ text: 'hello' });
    });

    expect(reader).toHaveBeenCalled();
    expect(setMessages).toHaveBeenCalledWith([...rootMessages, latest]);
    expect(ask).toHaveBeenCalled();
    expect(reset).toHaveBeenCalled();
  });

  it('does not append when the latest message is already in root', () => {
    const latest = { messageId: 'assistant-tail' };
    mockUseGetLatestMessage.mockReturnValue(() => latest);
    getMessages.mockReturnValue([latest]);
    ask.mockReturnValue(true);

    const { result } = renderHook(() => useSubmitMessage());
    act(() => {
      result.current.submitMessage({ text: 'hello' });
    });

    expect(setMessages).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalled();
  });

  it('does not append when there is no latest message', () => {
    mockUseGetLatestMessage.mockReturnValue(() => null);
    getMessages.mockReturnValue([{ messageId: 'root-user' }]);
    ask.mockReturnValue(true);

    const { result } = renderHook(() => useSubmitMessage());
    act(() => {
      result.current.submitMessage({ text: 'hello' });
    });

    expect(setMessages).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalled();
  });

  it('uses the recovery source as the stable user row and forwards the attempt fields', () => {
    ask.mockReturnValue(true);
    const { result } = renderHook(() => useSubmitMessage());

    act(() => {
      result.current.submitMessage({
        text: 'recover once',
        overrideClientRequestId: 'attempt-uuid',
        overrideRecoverySteerId: 'source-steer',
      });
    });

    expect(ask).toHaveBeenCalledWith(
      { text: 'recover once', overrideUserMessageId: 'source-steer' },
      expect.objectContaining({
        overrideClientRequestId: 'attempt-uuid',
        overrideRecoverySteerId: 'source-steer',
      }),
    );
  });

  it('forwards a queued reasoning override without resetting it on refusal', () => {
    ask.mockReturnValue(false);
    const { result } = renderHook(() => useSubmitMessage());
    const override = { key: 'thinkingLevel', value: 'high' } as TReasoningOverride;

    act(() => {
      result.current.submitMessage({ text: 'queued thought', overrideReasoning: override });
    });

    expect(ask).toHaveBeenCalledWith(
      { text: 'queued thought' },
      expect.objectContaining({ overrideReasoning: override }),
    );
    expect(reset).not.toHaveBeenCalled();
  });

  describe('in a conversation with personas', () => {
    const setValue = jest.fn();
    beforeEach(() => {
      mockPersonas = [{ personaId: 'vega', name: 'Vega', homeConversationId: 'home' }];
      mockUseChatFormContext.mockReturnValue({ reset, setValue, getValues: jest.fn(() => '') });
      mockUseChatContext.mockReturnValue({
        ask,
        index: 0,
        getMessages,
        setMessages,
        conversation: { conversationId: 'convo-1' },
        files: new Map(),
      });
    });

    it('a message to a persona is posted to it, with no model turn', () => {
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: 'Вега, сколько лап у паука?' });
      });
      expect(ask).not.toHaveBeenCalled();
      expect(mockPostPersonaMessage).toHaveBeenCalledWith('convo-1', {
        text: 'Вега, сколько лап у паука?',
        messageId: expect.any(String),
        parentMessageId: 'assistant-message',
      });
      expect(setMessages).toHaveBeenCalledWith([
        { messageId: 'assistant-message' },
        expect.objectContaining({
          isCreatedByUser: true,
          conversationId: 'convo-1',
          text: 'Вега, сколько лап у паука?',
        }),
      ]);
      expect(reset).toHaveBeenCalled();
    });

    it('a refused post takes the message back and returns the text to the composer', async () => {
      mockPostPersonaMessage.mockRejectedValueOnce(new Error('409'));
      const { result } = renderHook(() => useSubmitMessage());
      await act(async () => {
        result.current.submitMessage({ text: 'Vega, hi' });
      });
      expect(setValue).toHaveBeenCalledWith('text', 'Vega, hi');
    });

    it('other messages and messages with files take the normal turn', () => {
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: 'nice weather' });
      });
      mockUseChatContext.mockReturnValue({
        ask,
        index: 0,
        getMessages,
        setMessages,
        conversation: { conversationId: 'convo-1' },
        files: new Map([['f', {}]]),
      });
      const withFile = renderHook(() => useSubmitMessage());
      act(() => {
        withFile.result.current.submitMessage({ text: 'Vega, look at this' });
      });
      expect(ask).toHaveBeenCalledTimes(2);
      expect(mockPostPersonaMessage).not.toHaveBeenCalled();
    });
  });

  describe('typing @people in a shared chat', () => {
    const me = { userId: 'user-1', role: 'owner', name: 'Sam', username: 'sam' };
    const alex = { userId: 'user-2', role: 'member', name: 'Alex', username: 'alex' };
    const carol = {
      userId: 'user-3',
      name: 'Carol',
      username: 'carol',
      relation: 'friend',
      since: '2026-01-01',
    };
    const setValue = jest.fn();

    beforeEach(() => {
      mockMembers = [me, alex];
      mockContacts = [carol];
      mockUseChatFormContext.mockReturnValue({ reset, setValue, getValues: jest.fn(() => '') });
      mockUseChatContext.mockReturnValue({
        ask,
        index: 0,
        getMessages,
        setMessages,
        /* `always`: this suite is the shared-chat routing written before the setting, whose
           default for two people is `mentions`. */
        conversation: { conversationId: 'convo-1', collabReplies: 'always' },
        files: new Map(),
      });
    });

    it('a message to a person here is posted to the room, with no model turn', () => {
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: '@Alex куку' });
      });
      expect(ask).not.toHaveBeenCalled();
      expect(mockPostPersonaMessage).not.toHaveBeenCalled();
      expect(mockPostConversationMessage).toHaveBeenCalledWith('convo-1', {
        text: '@Alex куку',
        messageId: expect.any(String),
        parentMessageId: 'assistant-message',
      });
      expect(setMessages).toHaveBeenCalledWith([
        { messageId: 'assistant-message' },
        expect.objectContaining({
          isCreatedByUser: true,
          conversationId: 'convo-1',
          text: '@Alex куку',
        }),
      ]);
      expect(reset).toHaveBeenCalled();
    });

    it('a typed @name that is only a contact is posted to the room too', () => {
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: '@Carol hi' });
      });
      expect(ask).not.toHaveBeenCalled();
      expect(mockPostConversationMessage).toHaveBeenCalledWith('convo-1', {
        text: '@Carol hi',
        messageId: expect.any(String),
        parentMessageId: 'assistant-message',
      });
    });

    it('a persona mention still goes to the persona, not the people path', () => {
      mockPersonas = [{ personaId: 'vega', name: 'Vega', homeConversationId: 'home' }];
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: '@Vega, hi' });
      });
      expect(mockPostPersonaMessage).toHaveBeenCalled();
      expect(mockPostConversationMessage).not.toHaveBeenCalled();
      expect(ask).not.toHaveBeenCalled();
    });

    it('a question to a person is not taken over by the only persona present', () => {
      mockPersonas = [{ personaId: 'vega', name: 'Vega', homeConversationId: 'home' }];
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: '@Alex ты тут?' });
      });
      expect(mockPostConversationMessage).toHaveBeenCalled();
      expect(mockPostPersonaMessage).not.toHaveBeenCalled();
      expect(ask).not.toHaveBeenCalled();
    });

    it('a plain message and an unknown @ still take the model turn', () => {
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: 'nice weather' });
        result.current.submitMessage({ text: '@Nobody hi' });
      });
      expect(ask).toHaveBeenCalledTimes(2);
      expect(mockPostConversationMessage).not.toHaveBeenCalled();
    });

    it('with the social feature off a typed @person takes the model turn', () => {
      mockSocialEnabled = false;
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: '@Alex hi' });
      });
      expect(ask).toHaveBeenCalledTimes(1);
      expect(mockPostConversationMessage).not.toHaveBeenCalled();
    });

    it('a refused post takes the message back and returns the text to the composer', async () => {
      const store = getDefaultStore();
      store.set(turnRefusalFamily(0), { code: 'busy' });
      mockPostConversationMessage.mockRejectedValueOnce(new Error('409'));
      const { result } = renderHook(() => useSubmitMessage());
      await act(async () => {
        result.current.submitMessage({ text: '@Alex hi' });
      });
      expect(setValue).toHaveBeenCalledWith('text', '@Alex hi');
      expect(store.get(turnRefusalFamily(0))).toEqual({ code: 'refused' });
      store.set(turnRefusalFamily(0), null);
    });

    it('a post that landed clears an older refusal line', async () => {
      const store = getDefaultStore();
      store.set(turnRefusalFamily(0), { code: 'busy' });
      const { result } = renderHook(() => useSubmitMessage());
      await act(async () => {
        result.current.submitMessage({ text: '@Alex hi' });
      });
      expect(store.get(turnRefusalFamily(0))).toBeNull();
    });

    it('a member naming a contact gets an inline note: only the owner can invite', async () => {
      mockPostConversationMessage.mockResolvedValueOnce({
        message: {},
        invited: [],
        notices: [{ code: 'only_owner_can_invite', userId: 'user-3', name: 'Carol' }],
      });
      const { result } = renderHook(() => useSubmitMessage());
      await act(async () => {
        result.current.submitMessage({ text: '@Carol come' });
        await Promise.resolve();
      });
      expect(result.current.inviteNotice).toEqual(['Carol']);
    });

    it('an invite through a typed mention refreshes the chat’s members', async () => {
      mockPostConversationMessage.mockResolvedValueOnce({
        message: {},
        invited: ['user-3'],
        notices: [],
      });
      const { result } = renderHook(() => useSubmitMessage());
      await act(async () => {
        result.current.submitMessage({ text: '@Carol hi' });
        await Promise.resolve();
      });
      expect(mockInvalidateQueries).toHaveBeenCalledWith([
        QueryKeys.socialConversationMembers,
        'convo-1',
      ]);
      expect(mockInvalidateQueries).toHaveBeenCalledWith([QueryKeys.socialSharedConversations]);
    });
  });

  describe('a shared chat that answers only when mentioned', () => {
    const me = { userId: 'user-1', role: 'owner', name: 'Alex', username: 'alex' };
    const alex = { userId: 'user-2', role: 'member', name: 'Sam', username: 'sam' };
    const setValue = jest.fn();

    beforeEach(() => {
      mockMembers = [me, alex];
      mockPersonas = [
        {
          personaId: 'vega',
          name: 'Vega',
          handle: 'Vega',
          aliases: ['Vega'],
          homeConversationId: 'home',
        },
      ];
      mockUseChatFormContext.mockReturnValue({ reset, setValue, getValues: jest.fn(() => '') });
      mockUseChatContext.mockReturnValue({
        ask,
        index: 0,
        getMessages,
        setMessages,
        conversation: {
          conversationId: 'convo-1',
          collabOwner: 'user-1',
          model: 'gpt-4o',
          modelLabel: 'GPT-4o',
        },
        files: new Map(),
      });
    });

    it('defaults to mentions when a second person is in the chat', () => {
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: 'nice weather' });
      });
      expect(ask).not.toHaveBeenCalled();
      expect(mockPostConversationMessage).toHaveBeenCalledWith('convo-1', {
        text: 'nice weather',
        messageId: expect.any(String),
        parentMessageId: 'assistant-message',
      });
    });

    it.each([
      ['@bot what is 2+2', 'typed @bot'],
      ['@Бот, переведи это', 'typed @бот'],
      ['@GPT-4o hi', 'the model label'],
      ['Бот, переведи это', 'a voice transcript naming the bot'],
      ['Bot, переведи это', 'Bot spoken in English'],
      ['Hey bot what is 2+2', 'Hey bot'],
    ])('%s runs the model turn (%s)', (text) => {
      ask.mockReturnValue(true);
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text });
      });
      expect(ask).toHaveBeenCalledWith({ text }, expect.any(Object));
      expect(mockPostConversationMessage).not.toHaveBeenCalled();
      expect(mockPostPersonaMessage).not.toHaveBeenCalled();
    });

    it.each([
      ['Вега, почему банан кривой?', 'a voice transcript naming the persona'],
      ['@Vega, hi', 'an @mention'],
      ['Vega, why is the banana bent?', 'the persona at the start'],
    ])('%s answers with the persona only (%s)', (text) => {
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text });
      });
      expect(mockPostPersonaMessage).toHaveBeenCalledWith('convo-1', {
        text,
        messageId: expect.any(String),
        parentMessageId: 'assistant-message',
      });
      expect(ask).not.toHaveBeenCalled();
    });

    it.each([
      ['мам, смотри, что я нарисовал', 'a voice message naming nobody'],
      ['I told Vega about it yesterday', 'a persona name mid-sentence'],
      ['The star Vega is bright', 'a persona named mid-sentence'],
      ['@Alex hi', 'a message to people'],
    ])('%s is a human post with no AI (%s)', (text) => {
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text });
      });
      expect(ask).not.toHaveBeenCalled();
      expect(mockPostPersonaMessage).not.toHaveBeenCalled();
      expect(mockPostConversationMessage).toHaveBeenCalledWith('convo-1', {
        text,
        messageId: expect.any(String),
        parentMessageId: 'assistant-message',
      });
    });

    it('a message that names a persona and the bot runs the model and the persona', () => {
      ask.mockReturnValue(true);
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: '@Vega @bot что нового?' });
      });
      expect(ask).toHaveBeenCalledWith({ text: '@Vega @bot что нового?' }, expect.any(Object));
      expect(mockPostPersonaMessage).not.toHaveBeenCalled();
    });

    it('always mode keeps answering plain messages with the model', () => {
      mockUseChatContext.mockReturnValue({
        ask,
        index: 0,
        getMessages,
        setMessages,
        conversation: { conversationId: 'convo-1', collabOwner: 'user-1', collabReplies: 'always' },
        files: new Map(),
      });
      ask.mockReturnValue(true);
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: 'nice weather' });
      });
      expect(ask).toHaveBeenCalled();
      expect(mockPostConversationMessage).not.toHaveBeenCalled();
    });

    it('an unshared chat keeps the model turn on a plain message', () => {
      mockMembers = [];
      mockUseChatContext.mockReturnValue({
        ask,
        index: 0,
        getMessages,
        setMessages,
        conversation: { conversationId: 'convo-1' },
        files: new Map(),
      });
      ask.mockReturnValue(true);
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: 'nice weather' });
      });
      expect(ask).toHaveBeenCalled();
      expect(mockPostConversationMessage).not.toHaveBeenCalled();
    });
  });

  describe('a photo or a file in a shared chat that answers only when mentioned', () => {
    const me = { userId: 'user-1', role: 'owner', name: 'Alex', username: 'alex' };
    const sam = { userId: 'user-2', role: 'member', name: 'Sam', username: 'sam' };
    const setValue = jest.fn();
    const setFiles = jest.fn();
    const photo = {
      file_id: 'f-photo',
      temp_file_id: 'f-photo',
      type: 'image/png',
      filepath: '/images/user-1/f-photo__cat.png',
      filename: 'cat.png',
      size: 2048,
      width: 640,
      height: 480,
      progress: 1,
    };
    const chatWith = (files: Map<string, typeof photo>) => ({
      ask,
      index: 0,
      getMessages,
      setMessages,
      setFiles,
      conversation: {
        conversationId: 'convo-1',
        collabOwner: 'user-1',
        model: 'gpt-4o',
        modelLabel: 'GPT-4o',
      },
      files,
    });

    beforeEach(() => {
      mockMembers = [me, sam];
      mockPersonas = [
        {
          personaId: 'vega',
          name: 'Vega',
          handle: 'Vega',
          aliases: ['Vega'],
          homeConversationId: 'home',
        },
      ];
      mockUseChatFormContext.mockReturnValue({ reset, setValue, getValues: jest.fn(() => '') });
      mockUseChatContext.mockReturnValue(chatWith(new Map([['f-photo', photo]])));
    });

    it('a photo with no mention is posted to the room with its file, no model call', () => {
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: '' });
      });
      expect(ask).not.toHaveBeenCalled();
      expect(mockPostPersonaMessage).not.toHaveBeenCalled();
      expect(mockPostConversationMessage).toHaveBeenCalledWith('convo-1', {
        text: '',
        messageId: expect.any(String),
        parentMessageId: 'assistant-message',
        files: [
          expect.objectContaining({
            file_id: 'f-photo',
            filepath: '/images/user-1/f-photo__cat.png',
            filename: 'cat.png',
            type: 'image/png',
            width: 640,
            height: 480,
            bytes: 2048,
          }),
        ],
      });
      expect(setMessages).toHaveBeenCalledWith([
        { messageId: 'assistant-message' },
        expect.objectContaining({
          isCreatedByUser: true,
          conversationId: 'convo-1',
          text: '',
          files: [expect.objectContaining({ file_id: 'f-photo' })],
        }),
      ]);
      expect(setFiles).toHaveBeenCalledWith(new Map());
      expect(reset).toHaveBeenCalled();
    });

    it('a caption rides the photo to the room', () => {
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: 'look, a cat' });
      });
      expect(mockPostConversationMessage).toHaveBeenCalledWith(
        'convo-1',
        expect.objectContaining({
          text: 'look, a cat',
          files: [expect.objectContaining({ file_id: 'f-photo' })],
        }),
      );
      expect(ask).not.toHaveBeenCalled();
    });

    it.each([
      ['@bot what is this?', 'the bot is mentioned'],
      ['Bot, what is this?', 'the bot is named'],
      ['@Vega, look at this', 'a persona is mentioned'],
      ['Вега, смотри', 'a persona is named'],
    ])('%s runs the model turn with the file (%s)', (text) => {
      ask.mockReturnValue(true);
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text });
      });
      expect(ask).toHaveBeenCalledWith({ text }, expect.any(Object));
      expect(mockPostConversationMessage).not.toHaveBeenCalled();
      expect(mockPostPersonaMessage).not.toHaveBeenCalled();
    });

    it('always mode keeps the model turn on a photo too', () => {
      ask.mockReturnValue(true);
      mockUseChatContext.mockReturnValue({
        ...chatWith(new Map([['f-photo', photo]])),
        conversation: {
          conversationId: 'convo-1',
          collabOwner: 'user-1',
          collabReplies: 'always',
        },
      });
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: 'look' });
      });
      expect(ask).toHaveBeenCalled();
      expect(mockPostConversationMessage).not.toHaveBeenCalled();
    });

    it('an upload still in flight posts nothing and takes the turn', () => {
      ask.mockReturnValue(false);
      mockUseChatContext.mockReturnValue(
        chatWith(new Map([['f-photo', { ...photo, progress: 0.5 }]])),
      );
      const { result } = renderHook(() => useSubmitMessage());
      act(() => {
        result.current.submitMessage({ text: 'look' });
      });
      expect(ask).toHaveBeenCalled();
      expect(mockPostConversationMessage).not.toHaveBeenCalled();
      expect(setFiles).not.toHaveBeenCalled();
    });

    it('a refused post takes the photo and the text back', async () => {
      mockPostConversationMessage.mockRejectedValueOnce(new Error('409'));
      const { result } = renderHook(() => useSubmitMessage());
      await act(async () => {
        result.current.submitMessage({ text: 'look' });
      });
      expect(setValue).toHaveBeenCalledWith('text', 'look');
      expect(setFiles).toHaveBeenLastCalledWith(
        new Map([['f-photo', expect.objectContaining({ file_id: 'f-photo' })]]),
      );
    });
  });

  describe('one send per tap', () => {
    it('drops the same words sent again at once: a double tap is one prompt', () => {
      ask.mockReturnValue(undefined);
      const { result } = renderHook(() => useSubmitMessage());

      act(() => {
        result.current.submitMessage({ text: 'banana restaurant' });
        result.current.submitMessage({ text: 'banana restaurant' });
      });

      expect(ask).toHaveBeenCalledTimes(1);
    });

    it('sends the same words again once the moment has passed', () => {
      ask.mockReturnValue(undefined);
      const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      const { result } = renderHook(() => useSubmitMessage());

      act(() => {
        result.current.submitMessage({ text: 'banana restaurant' });
      });
      now.mockReturnValue(1_000_000 + 60_000);
      act(() => {
        result.current.submitMessage({ text: 'banana restaurant' });
      });
      now.mockRestore();

      expect(ask).toHaveBeenCalledTimes(2);
    });

    it('lets a refused send go out again at once', () => {
      ask.mockReturnValueOnce(false).mockReturnValue(undefined);
      const { result } = renderHook(() => useSubmitMessage());

      act(() => {
        result.current.submitMessage({ text: 'banana restaurant' });
        result.current.submitMessage({ text: 'banana restaurant' });
      });

      expect(ask).toHaveBeenCalledTimes(2);
    });

    it('keeps different words apart', () => {
      ask.mockReturnValue(undefined);
      const { result } = renderHook(() => useSubmitMessage());

      act(() => {
        result.current.submitMessage({ text: 'first' });
        result.current.submitMessage({ text: 'second' });
      });

      expect(ask).toHaveBeenCalledTimes(2);
    });
  });
});
