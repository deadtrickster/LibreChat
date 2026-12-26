import React from 'react';
import { render, screen } from '@testing-library/react';
import ConversationTitle, { titleRepeatsSession } from '../ConversationTitle';

type Convo = Record<string, unknown>;

const mockOpen: { current: Convo | null } = { current: null };
const mockPoint: { current: Convo | null } = { current: null };

jest.mock('~/Providers', () => ({
  useChatContext: () => ({ conversation: mockOpen.current }),
}));
jest.mock('~/data-provider', () => ({
  useGetConvoIdQuery: () => ({ data: mockPoint.current }),
}));

const handle = 'letibot-artifacts@staging';
const letibot = (title: string, model = handle, endpoint = 'letibot'): Convo => ({
  conversationId: 'convo-1',
  title,
  endpoint,
  model,
});

beforeEach(() => {
  mockOpen.current = letibot('Nightly artifact review');
  mockPoint.current = null;
});

describe('titleRepeatsSession', () => {
  it('drops the handle and the handle without its box on a letibot chat', () => {
    expect(titleRepeatsSession(handle, 'letibot', handle)).toBe(true);
    expect(titleRepeatsSession(' letibot-artifacts ', 'letibot', handle)).toBe(true);
  });

  it('keeps a title that says more than the session, or a chat that is not letibot', () => {
    expect(titleRepeatsSession('Nightly artifact review', 'letibot', handle)).toBe(false);
    expect(titleRepeatsSession('letibot-artifacts', 'openAI', handle)).toBe(false);
    expect(titleRepeatsSession('letibot-artifacts', 'letibot', '')).toBe(false);
    expect(titleRepeatsSession('letibot-artifacts', 'letibot', null)).toBe(false);
  });
});

describe('the header conversation title', () => {
  it('shows a title that differs from the session the picker names', () => {
    render(<ConversationTitle conversationId="convo-1" />);

    const title = screen.getByTestId('header-conversation-title');
    expect(title).toHaveTextContent('Nightly artifact review');
    expect(title).toHaveAttribute('title', 'Nightly artifact review');
  });

  it('hides the stored default title, so a refetch that brings it back changes nothing', () => {
    mockOpen.current = letibot('');
    const { rerender } = render(<ConversationTitle conversationId="convo-1" />);
    expect(screen.queryByTestId('header-conversation-title')).toBeNull();

    mockPoint.current = letibot('New Chat');
    rerender(<ConversationTitle conversationId="convo-1" />);
    expect(screen.queryByTestId('header-conversation-title')).toBeNull();
  });

  it('hides a letibot title that only repeats the session handle', () => {
    mockOpen.current = letibot(handle);
    render(<ConversationTitle conversationId="convo-1" />);

    expect(screen.queryByTestId('header-conversation-title')).toBeNull();
  });

  it('hides a letibot title that is the handle without its box', () => {
    mockOpen.current = letibot('letibot-artifacts');
    render(<ConversationTitle conversationId="convo-1" />);

    expect(screen.queryByTestId('header-conversation-title')).toBeNull();
  });

  it('hides it when only the cached conversation has the session fields', () => {
    mockOpen.current = null;
    mockPoint.current = letibot('letibot-artifacts');
    render(<ConversationTitle conversationId="convo-1" />);

    expect(screen.queryByTestId('header-conversation-title')).toBeNull();
  });

  it('shows the renamed title once the cached conversation says something else', () => {
    mockOpen.current = null;
    mockPoint.current = letibot('Renamed chat');
    render(<ConversationTitle conversationId="convo-1" />);

    expect(screen.getByTestId('header-conversation-title')).toHaveTextContent('Renamed chat');
  });

  it('keeps the title of a chat that is not a letibot session', () => {
    mockOpen.current = letibot('letibot-artifacts', handle, 'openAI');
    render(<ConversationTitle conversationId="convo-1" />);

    expect(screen.getByTestId('header-conversation-title')).toHaveTextContent('letibot-artifacts');
  });

  it('ignores a title from another conversation', () => {
    mockOpen.current = { ...letibot('Other chat'), conversationId: 'convo-2' };
    mockPoint.current = { ...letibot('Other chat'), conversationId: 'convo-2' };
    render(<ConversationTitle conversationId="convo-1" />);

    expect(screen.queryByTestId('header-conversation-title')).toBeNull();
  });
});
