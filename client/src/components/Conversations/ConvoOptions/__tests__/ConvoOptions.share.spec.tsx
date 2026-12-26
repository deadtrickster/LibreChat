import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom';
import ConvoOptions from '../ConvoOptions';

let mockSharedLinksEnabled = true;
let mockMenuOpen: boolean | undefined;
const mockSetIsPopoverActive = jest.fn();

jest.mock('@ariakit/react', () => ({
  MenuButton: jest
    .requireActual('react')
    .forwardRef(
      (
        { children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>,
        ref: React.ForwardedRef<HTMLButtonElement>,
      ) => (
        <button ref={ref} {...props}>
          {children}
        </button>
      ),
    ),
}));
jest.mock('~/utils', () => ({
  cn: (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' '),
  rowActionClasses: () => 'row-action',
}));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: { messages: 'messages' },
  PermissionTypes: { SHARED_LINKS: 'shared_links' },
  Permissions: { CREATE: 'create' },
}));
jest.mock('@librechat/client', () => ({
  DropdownPopup: ({
    trigger,
    items,
    isOpen,
  }: {
    trigger: React.ReactNode;
    isOpen: boolean;
    items: Array<{ label: string; onClick: () => void; show?: boolean }>;
  }) => {
    mockMenuOpen = isOpen;
    return (
      <>
        {trigger}
        {items
          .filter((item) => item.show !== false)
          .map((item) => (
            <button key={item.label} type="button" onClick={item.onClick}>
              {item.label}
            </button>
          ))}
      </>
    );
  },
  Spinner: () => <span role="status" />,
  useToastContext: () => ({ showToast: jest.fn() }),
  useMediaQuery: () => false,
  useRemScale: () => 1,
}));
jest.mock('~/data-provider/Social', () => ({ useSocialEnabled: () => false }));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { sharedLinksEnabled: mockSharedLinksEnabled } }),
}));
jest.mock('~/hooks', () => ({
  useHasAccess: () => true,
  useLocalize: () => (key: string) => key,
}));
jest.mock('../Controller', () => () => null);
jest.mock('../DeleteButton', () => () => null);
jest.mock(
  '../ShareButton',
  () =>
    ({ open }: { open: boolean }) =>
      open ? <div role="dialog" aria-label="share" /> : null,
);

const renderOptions = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ConvoOptions
          conversationId="conversation-1"
          title="A conversation"
          retainView={jest.fn()}
          renameHandler={jest.fn()}
          isPopoverActive={true}
          setIsPopoverActive={mockSetIsPopoverActive}
          isActiveConvo={false}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe('ConvoOptions share', () => {
  beforeEach(() => {
    mockSharedLinksEnabled = true;
    mockMenuOpen = undefined;
  });

  it('offers Share in the row menu, and the menu steps aside for the dialog', () => {
    renderOptions();
    expect(mockMenuOpen).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_share' }));

    expect(screen.getByRole('dialog', { name: 'share' })).toBeInTheDocument();
    expect(mockMenuOpen).toBe(false);
  });

  it('leaves Share out where shared links are off', () => {
    mockSharedLinksEnabled = false;
    renderOptions();
    expect(screen.queryByRole('button', { name: 'com_ui_share' })).toBeNull();
  });
});
