import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import type { TPersona } from 'librechat-data-provider';
import PersonasPanel from '../PersonasPanel';

const mockNavigate = jest.fn();
let mockConversationId = 'home-neo';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } }),
}));
jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }));
jest.mock('recoil', () => ({ useRecoilValue: () => mockConversationId }));
jest.mock('~/store', () => ({ conversationIdByIndex: () => 'conversationIdByIndex' }));
jest.mock('~/components/ui', () => ({
  PanelHeader: ({ title, action }: { title: string; action: React.ReactNode }) => (
    <div>
      <h2>{title}</h2>
      {action}
    </div>
  ),
  PanelContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock(
  '../PersonaDialog',
  () =>
    ({ open }: { open: boolean }) =>
      open ? <div data-testid="persona-dialog" /> : null,
);
jest.mock('../PersonaReadAloudToggle', () => () => <div data-testid="persona-read-aloud" />);
jest.mock('../ConversationPersonas', () => ({ conversationId }: { conversationId: string }) => (
  <div data-testid="conversation-personas">{conversationId}</div>
));

const neo: TPersona = {
  personaId: 'neo',
  owner: 'u1',
  name: 'Neo',
  avatar: null,
  homeConversationId: 'home-neo',
  endpoint: 'openAI',
  model: 'gpt-4.1',
  agentId: null,
};
jest.mock('librechat-data-provider/react-query', () => ({
  usePersonasQuery: () => ({ data: [neo], isLoading: false }),
  useDeletePersonaMutation: () => ({ mutate: jest.fn() }),
}));

describe('PersonasPanel', () => {
  test('opening a persona opens its home chat; its memory mounts there', async () => {
    const user = userEvent.setup();
    render(<PersonasPanel memoryTab={(p) => <div>{`memory of ${p.personaId}`}</div>} />);
    await user.click(screen.getByText('Neo'));
    expect(mockNavigate).toHaveBeenCalledWith('/c/home-neo');
    expect(screen.getByTestId('persona-memory-slot')).toHaveTextContent('memory of neo');
    expect(screen.queryByTestId('conversation-personas')).toBeNull();
  });

  test('in another conversation it shows that conversation personas, and New opens the dialog', async () => {
    mockConversationId = 'group-1';
    const user = userEvent.setup();
    render(<PersonasPanel memoryTab={() => <div>{'memory'}</div>} />);
    expect(screen.getByTestId('conversation-personas')).toHaveTextContent('group-1');
    expect(screen.queryByTestId('persona-memory-slot')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'com_ui_persona_new' }));
    expect(screen.getByTestId('persona-dialog')).toBeInTheDocument();
  });
});
