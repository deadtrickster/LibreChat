import { useRef } from 'react';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import type { TPersona } from 'librechat-data-provider';
import PersonaMentionPopover from '../PersonaMentionPopover';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('librechat-data-provider/react-query', () => ({
  usePersonasEnabledQuery: () => ({ data: { enabled: true } }),
  useConversationPersonasQuery: () => ({ data: undefined }),
}));

const persona = (personaId: string, name: string): TPersona => ({
  personaId,
  owner: 'u1',
  name,
  avatar: null,
  homeConversationId: `home-${personaId}`,
  endpoint: 'openAI',
  model: 'gpt-4.1',
  agentId: null,
});

function Composer({ onSubmit }: { onSubmit: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <div style={{ position: 'relative' }}>
      <textarea
        aria-label="composer"
        ref={ref}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            onSubmit();
          }
        }}
      />
      <PersonaMentionPopover
        conversationId="c1"
        textAreaRef={ref}
        personas={[persona('neo', 'Neo'), persona('trinity', 'Trinity')]}
      />
    </div>
  );
}

describe('PersonaMentionPopover', () => {
  test('suggests the conversation personas and completes the name', async () => {
    const user = userEvent.setup();
    const onSubmit = jest.fn();
    render(<Composer onSubmit={onSubmit} />);
    const box = screen.getByLabelText('composer') as HTMLTextAreaElement;

    await user.type(box, 'look @tr');
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining('@Trinity')]);

    await user.keyboard('{Enter}');
    expect(box.value).toBe('look @Trinity ');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByTestId('persona-mention-popover')).toBeNull();
  });

  test('arrow keys move the selection and Escape closes', async () => {
    const user = userEvent.setup();
    render(<Composer onSubmit={jest.fn()} />);
    const box = screen.getByLabelText('composer') as HTMLTextAreaElement;
    await user.type(box, 'hi @');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    await user.keyboard('{ArrowDown}');
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('persona-mention-popover')).toBeNull();
  });

  test('a leading @ is left to the model switcher', async () => {
    const user = userEvent.setup();
    render(<Composer onSubmit={jest.fn()} />);
    await user.type(screen.getByLabelText('composer'), '@ne');
    expect(screen.queryByTestId('persona-mention-popover')).toBeNull();
  });
});
