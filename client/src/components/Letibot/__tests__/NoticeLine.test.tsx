import React from 'react';
import { render, screen } from '@testing-library/react';
import { ChatContext, MessageContext } from '@librechat/chat/react';
import LetibotMessage from '~/components/Chat/Messages/Content/LetibotMessage';

jest.mock('@librechat/chat/components', () => ({
  ...jest.requireActual('@librechat/chat/components'),
  ToolCall: () => null,
}));

/** A notice as a completion streams it: one content delta holding exactly one fenced block. */
const fence = (notice: Record<string, unknown>) =>
  ['```letibot-notice', JSON.stringify(notice), '```'].join('\n');

const STALL = {
  version: 1,
  level: 'warn',
  kind: 'stall',
  text: 'The provider has not answered for 90 s.',
  since_ms: 1734567890000,
  model: 'e2e-session@staging',
};

function renderMessage(text: string) {
  return render(
    <ChatContext.Provider
      value={
        { ask: jest.fn(), conversation: { endpoint: 'letibot', conversationId: 'c-1' } } as never
      }
    >
      <MessageContext.Provider
        value={{ messageId: 'm-1', conversationId: 'c-1', isExpanded: false } as never}
      >
        <LetibotMessage
          text={text}
          isLetibot
          renderMarkdown={(segment) => <div data-testid="md">{segment}</div>}
        />
      </MessageContext.Provider>
    </ChatContext.Provider>,
  );
}

test('a notice fence is one line with its level icon, and the JSON is never shown', () => {
  const { container } = renderMessage(`Working on it.\n\n${fence(STALL)}\n\nStill waiting.`);

  const line = screen.getByTestId('letibot-notice');
  expect(line).toHaveAttribute('data-level', 'warn');
  expect(line).toHaveAttribute('data-kind', 'stall');
  expect(line).toHaveTextContent('The provider has not answered for 90 s.');
  expect(line.querySelector('svg')).toHaveClass('text-status-warning');
  expect(line).toHaveAttribute(
    'title',
    expect.stringMatching(/^stall · since \d+[mhd] · e2e-session@staging$/),
  );

  expect(screen.getAllByTestId('md').map((node) => node.textContent)).toEqual([
    'Working on it.',
    'Still waiting.',
  ]);
  expect(container.textContent).not.toContain('version');
  expect(container.textContent).not.toContain('```');
});

test.each([
  ['error', 'text-status-error'],
  ['info', 'text-status-info'],
])('a %s notice wears its own icon and colour', (level, ink) => {
  renderMessage(fence({ ...STALL, level, text: 'Switched to the backup model.' }));

  const line = screen.getByTestId('letibot-notice');
  expect(line).toHaveAttribute('data-level', level);
  expect(line).toHaveTextContent('Switched to the backup model.');
  expect(line.querySelector('svg')).toHaveClass(ink);
});

test('a malformed notice fence is left as the text it is', () => {
  renderMessage('```letibot-notice\nnot json\n```');
  expect(screen.queryByTestId('letibot-notice')).toBeNull();
  expect(screen.getByTestId('md')).toHaveTextContent('letibot-notice');
});
