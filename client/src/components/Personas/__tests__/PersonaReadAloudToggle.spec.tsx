import userEvent from '@testing-library/user-event';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { render, screen } from '@testing-library/react';
import PersonaReadAloudToggle from '../PersonaReadAloudToggle';
import store from '~/store';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

function Overrides() {
  return (
    <pre data-testid="overrides">
      {JSON.stringify(useRecoilValue(store.personaAutoReadByConversation))}
    </pre>
  );
}

describe('PersonaReadAloudToggle', () => {
  test('follows the user setting until switched for this chat', async () => {
    const user = userEvent.setup();
    render(
      <RecoilRoot initializeState={({ set }) => set(store.personaAutoRead, false)}>
        <PersonaReadAloudToggle conversationId="c1" />
        <Overrides />
      </RecoilRoot>,
    );
    const toggle = screen.getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('overrides')).toHaveTextContent('{"c1":true}');
  });
});
