import { ChatContext } from '@librechat/chat/react';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import type { TConversation } from 'librechat-data-provider';
import AiRepliesSwitch from '../AiRepliesSwitch';

const mockMutate = jest.fn();
let mockMembers: Array<{ userId?: string; role: string }> = [];

jest.mock('librechat-data-provider/react-query', () => ({
  useConversationMembersQuery: () => ({ data: mockMembers }),
}));

jest.mock('~/data-provider/Social', () => ({
  useSocialEnabled: () => true,
  useUpdateConversationSettingsMutation: () => ({ mutate: mockMutate, isLoading: false }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const renderSwitch = (conversation: Partial<TConversation>) =>
  render(
    <ChatContext.Provider value={{ conversation } as never}>
      <AiRepliesSwitch />
    </ChatContext.Provider>,
  );

describe('AiRepliesSwitch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMembers = [
      { userId: 'me', role: 'owner' },
      { userId: 'sam', role: 'member' },
    ];
  });

  it('shows who the AI answers and changes it for the chat', async () => {
    const user = userEvent.setup();
    renderSwitch({
      conversationId: 'c1',
      collabOwner: 'me',
      collabReplies: 'mentions',
    });

    const toggle = screen.getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle).toHaveTextContent('com_ui_ai_replies_mentions');

    await user.click(toggle);
    expect(mockMutate).toHaveBeenCalledWith({ conversationId: 'c1', replies: 'always' });
  });

  it('is absent in a chat that is not shared', () => {
    mockMembers = [{ userId: 'me', role: 'owner' }];
    renderSwitch({ conversationId: 'c1' });
    expect(screen.queryByRole('switch')).toBeNull();
  });
});
