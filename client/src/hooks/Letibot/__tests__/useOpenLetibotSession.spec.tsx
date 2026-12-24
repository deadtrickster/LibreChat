import { act, renderHook } from '@testing-library/react';
import type { LetibotSession } from '~/data-provider/Letibot/sessions';
import useOpenLetibotSession from '../useOpenLetibotSession';

const mockFetchConversation = jest.fn();
const mockNavigate = jest.fn();
const mockSelectEndpoint = jest.fn();
const mockSetSidebarOpen = jest.fn();
let mockCurrent: { conversationId: string } | null = null;
let mockSmall = false;

jest.mock('~/data-provider', () => ({ useGetEndpointsQuery: () => ({ data: {} }) }));
jest.mock('~/data-provider/Letibot/sessions', () => ({
  fetchLetibotSessionConversation: (...args: unknown[]) => mockFetchConversation(...args),
}));
jest.mock('~/hooks', () => ({
  useGetConversation: () => () => mockCurrent,
  useNavigateToConvo: () => ({ navigateToConvo: mockNavigate }),
  useNewConvo: () => ({ newConversation: jest.fn() }),
}));
jest.mock('~/hooks/Input/useSelectMention', () => () => ({
  onSelectEndpoint: mockSelectEndpoint,
}));
jest.mock('~/hooks/Nav/useDrawerViewport', () => () => mockSmall);
jest.mock('~/hooks/Nav/useSidebarToggle', () => () => ({ setSidebarOpen: mockSetSidebarOpen }));

const SESSION: LetibotSession = {
  id: 's-1',
  title: 'artifacts',
  model_id: 'artifacts@box1',
  llm: 'glm',
  workspace: '/w',
  host: 'local',
  state: 'idle',
  live: true,
  remote_control: true,
  last_activity_ms: 0,
  open_cards: 0,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockCurrent = { conversationId: 'new' };
  mockSmall = false;
  mockSetSidebarOpen.mockImplementation((_open: boolean, after?: () => void) => after?.());
});

async function open() {
  const { result } = renderHook(() => useOpenLetibotSession('letibot'));
  await act(async () => {
    await result.current(SESSION);
  });
}

test("opens the session's existing chat, even from a new chat already on that session", async () => {
  mockFetchConversation.mockResolvedValue({ conversationId: 'c-1', endpoint: 'letibot' });
  await open();
  expect(mockFetchConversation).toHaveBeenCalledWith('letibot', SESSION);
  expect(mockNavigate).toHaveBeenCalledWith(
    { conversationId: 'c-1', endpoint: 'letibot' },
    { currentConvoId: 'new' },
  );
  expect(mockSelectEndpoint).not.toHaveBeenCalled();
});

test('starts a chat on the session when it has none', async () => {
  mockFetchConversation.mockResolvedValue(null);
  await open();
  expect(mockSelectEndpoint).toHaveBeenCalledWith('letibot', { model: 'artifacts@box1' });
  expect(mockNavigate).not.toHaveBeenCalled();
});

test('a failed lookup still starts a chat on the session', async () => {
  mockFetchConversation.mockRejectedValue(new Error('500'));
  await open();
  expect(mockSelectEndpoint).toHaveBeenCalledWith('letibot', { model: 'artifacts@box1' });
});

test('on a drawer viewport the drawer closes and the chat opens after it', async () => {
  mockSmall = true;
  mockFetchConversation.mockResolvedValue({ conversationId: 'c-1' });
  await open();
  expect(mockSetSidebarOpen).toHaveBeenCalledWith(false, expect.any(Function));
  expect(mockNavigate).toHaveBeenCalledTimes(1);
});

test('the chat already open is not navigated to again', async () => {
  mockCurrent = { conversationId: 'c-1' };
  mockFetchConversation.mockResolvedValue({ conversationId: 'c-1' });
  await open();
  expect(mockNavigate).not.toHaveBeenCalled();
  expect(mockSelectEndpoint).not.toHaveBeenCalled();
});
