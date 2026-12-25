import { fireEvent, render, screen } from '@testing-library/react';

const mockStartNewChat = jest.fn();
jest.mock('~/hooks/Conversations/useNewChat', () => ({
  __esModule: true,
  default: () => ({ startNewChat: mockStartNewChat }),
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

import NewChatRow from '../NewChatRow';

describe('NewChatRow', () => {
  beforeEach(() => jest.clearAllMocks());

  it('names New chat in words and starts one after the drawer moves', () => {
    const toggleNav = jest.fn((after?: () => void) => after?.());
    render(<NewChatRow toggleNav={toggleNav} />);
    const row = screen.getByTestId('sidebar-new-chat-row');
    expect(row).toHaveTextContent('com_ui_new_chat');
    expect(row).toHaveAttribute('href', '/c/new');
    fireEvent.click(row);
    expect(toggleNav).toHaveBeenCalledTimes(1);
    expect(mockStartNewChat).toHaveBeenCalledTimes(1);
  });

  it('leaves a modified click to the browser', () => {
    const toggleNav = jest.fn();
    render(<NewChatRow toggleNav={toggleNav} />);
    fireEvent.click(screen.getByTestId('sidebar-new-chat-row'), { metaKey: true });
    expect(toggleNav).not.toHaveBeenCalled();
    expect(mockStartNewChat).not.toHaveBeenCalled();
  });
});
