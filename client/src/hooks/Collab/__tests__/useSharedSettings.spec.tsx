import { renderHook } from '@testing-library/react';
import type { TConversation } from 'librechat-data-provider';
import useSharedConversationSettings from '../useSharedSettings';

const mockMutate = jest.fn();
jest.mock('~/data-provider/Social', () => ({
  useUpdateConversationSettingsMutation: () => ({ mutate: mockMutate }),
}));

const mockMembers: { data?: Array<{ userId: string; role: string }> } = {};
jest.mock('librechat-data-provider/react-query', () => ({
  useConversationMembersQuery: () => ({ data: mockMembers.data }),
}));

const shared = (extra: Partial<TConversation> = {}): TConversation =>
  ({
    conversationId: 'c1',
    collabOwner: 'owner-1',
    endpoint: 'agents',
    model: 'model-a',
    modelLabel: 'Model A',
    ...extra,
  }) as TConversation;

describe('useSharedConversationSettings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMembers.data = undefined;
  });

  it('sends the shared settings when a participant changes the model', () => {
    const { rerender } = renderHook(
      ({ conversation }) => useSharedConversationSettings(conversation),
      {
        initialProps: { conversation: shared() },
      },
    );
    expect(mockMutate).not.toHaveBeenCalled();

    rerender({ conversation: shared({ model: 'model-b', modelLabel: 'Model B' }) });

    expect(mockMutate).toHaveBeenCalledWith({
      conversationId: 'c1',
      model: 'model-b',
      modelLabel: 'Model B',
      modelName: 'Model B',
    });
  });

  it('sends nothing for an unchanged selection or a rerender of the same model', () => {
    const { rerender } = renderHook(
      ({ conversation }) => useSharedConversationSettings(conversation),
      { initialProps: { conversation: shared() } },
    );
    rerender({ conversation: shared({ title: 'renamed' }) });
    rerender({ conversation: shared() });
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it('leaves an unshared chat alone', () => {
    const { rerender } = renderHook(
      ({ conversation }) => useSharedConversationSettings(conversation),
      {
        initialProps: {
          conversation: shared({ collabOwner: null, collabReplies: undefined }) as TConversation,
        },
      },
    );
    rerender({
      conversation: shared({
        collabOwner: null,
        collabReplies: undefined,
        model: 'model-b',
      }) as TConversation,
    });
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it('sends nothing for a new chat', () => {
    const { rerender } = renderHook(
      ({ conversation }) => useSharedConversationSettings(conversation),
      { initialProps: { conversation: shared({ conversationId: 'new' }) } },
    );
    rerender({ conversation: shared({ conversationId: 'new', model: 'model-b' }) });
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it('sends the settings of a chat with a second person before the owner copy is marked shared', () => {
    mockMembers.data = [
      { userId: 'owner-1', role: 'owner' },
      { userId: 'u-2', role: 'member' },
    ];
    const { rerender } = renderHook(
      ({ conversation }) => useSharedConversationSettings(conversation),
      { initialProps: { conversation: shared({ collabOwner: undefined }) } },
    );
    rerender({
      conversation: shared({
        collabOwner: undefined,
        model: 'model-b',
        modelLabel: 'Model B',
      }),
    });
    expect(mockMutate).toHaveBeenCalledWith({
      conversationId: 'c1',
      model: 'model-b',
      modelLabel: 'Model B',
      modelName: 'Model B',
    });
  });
});
