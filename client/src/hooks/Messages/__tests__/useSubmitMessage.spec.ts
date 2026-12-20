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
    const me = { userId: 'user-1', role: 'owner', name: 'Iliia', username: 'iliia' };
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
        conversation: { conversationId: 'convo-1' },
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
      mockPostConversationMessage.mockRejectedValueOnce(new Error('409'));
      const { result } = renderHook(() => useSubmitMessage());
      await act(async () => {
        result.current.submitMessage({ text: '@Alex hi' });
      });
      expect(setValue).toHaveBeenCalledWith('text', '@Alex hi');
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
});
