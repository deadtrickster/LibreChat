import { fireEvent, render, screen } from '@testing-library/react';
import LetibotSessionItems, { SESSIONS_PANEL } from '../LetibotSessionItems';

const mockSetPanel = jest.fn();
const mockSetSidebarOpen = jest.fn();

jest.mock('jotai', () => ({
  ...jest.requireActual('jotai'),
  useSetAtom: () => mockSetPanel,
}));
jest.mock('~/hooks/Nav/useSidebarToggle', () => () => ({ setSidebarOpen: mockSetSidebarOpen }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('../../CustomMenu', () => ({
  CustomMenuItem: ({ children, ...props }: { children?: React.ReactNode }) => (
    <div role="option" aria-selected={false} {...props}>
      {children}
    </div>
  ),
}));

describe('LetibotSessionItems', () => {
  it('names the session this chat talks to, ticked', () => {
    render(<LetibotSessionItems session="artifacts@box1" />);
    const current = screen.getByTestId('model-selector-letibot-current');
    expect(current).toHaveTextContent('artifacts@box1');
    expect(current).toHaveAttribute('aria-selected', 'true');
  });

  it('opens the sessions panel for the others', () => {
    render(<LetibotSessionItems session="artifacts@box1" />);
    fireEvent.click(screen.getByTestId('model-selector-letibot-sessions'));
    expect(mockSetPanel).toHaveBeenCalledWith(SESSIONS_PANEL);
    expect(mockSetSidebarOpen).toHaveBeenCalledWith(true);
  });
});
