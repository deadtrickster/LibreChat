import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => {
    const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
    return english[key] ?? key;
  },
}));

import { ChatContext } from '~/Providers';
import Unanswered, { UNANSWERED_GRACE_MS, unansweredState } from '../Unanswered';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const OLD = new Date(NOW - 60_000).toISOString();

function msg(over: Partial<TMessage>): TMessage {
  return {
    messageId: 'm',
    parentMessageId: null,
    conversationId: 'c',
    isCreatedByUser: true,
    sender: 'User',
    text: 'hello',
    createdAt: OLD,
    ...over,
  } as TMessage;
}

const answered = [
  msg({ messageId: 'u1' }),
  msg({ messageId: 'a1', parentMessageId: 'u1', isCreatedByUser: false, sender: 'AI' }),
];

test('the newest prompt with no answer after it is unanswered once the grace has passed', () => {
  const u2 = msg({ messageId: 'u2', parentMessageId: 'a1' });
  const all = [...answered, u2];
  expect(unansweredState(u2, all, 'u2', false, NOW)).toBe('no_reply');
  expect(unansweredState(u2, all, 'u2', true, NOW)).toBe('none');
  const fresh = msg({
    messageId: 'u2',
    parentMessageId: 'a1',
    createdAt: new Date(NOW).toISOString(),
  });
  expect(unansweredState(fresh, [...answered, fresh], 'u2', false, NOW)).toBe('none');
  expect(unansweredState(fresh, [...answered, fresh], 'u2', false, NOW + UNANSWERED_GRACE_MS)).toBe(
    'no_reply',
  );
});

test('an answered prompt, an older prompt and a shared chat event are never unanswered', () => {
  expect(unansweredState(answered[0], answered, 'a1', false, NOW)).toBe('none');
  const u2 = msg({ messageId: 'u2', parentMessageId: 'a1' });
  const u3 = msg({ messageId: 'u3', parentMessageId: 'u2' });
  expect(unansweredState(u2, [...answered, u2, u3], 'u3', false, NOW)).toBe('none');
  const event = msg({
    messageId: 's',
    sender: 'System',
    metadata: { collabSystem: { kind: 'model' } },
  });
  expect(unansweredState(event, [event], 's', false, NOW)).toBe('none');
});

test('a prompt followed only by shared chat events is still the one left unanswered', () => {
  const u2 = msg({ messageId: 'u2', parentMessageId: 'a1', metadata: { humanOnly: true } });
  const event = msg({
    messageId: 's1',
    parentMessageId: 'u2',
    sender: 'System',
    metadata: { collabSystem: { kind: 'model' }, humanOnly: true },
  });
  expect(unansweredState(u2, [...answered, u2, event], 's1', false, NOW)).toBe('human_only');
});

function renderIn(message: TMessage, messages: TMessage[], regenerate = jest.fn()) {
  const chat = {
    getMessages: () => messages,
    latestMessageId: messages[messages.length - 1].messageId,
    isSubmitting: false,
    regenerate,
  };
  render(
    <ChatContext.Provider value={chat as never}>
      <Unanswered message={message} />
    </ChatContext.Provider>,
  );
  return regenerate;
}

test('a prompt with no answer says so and Resend re-runs that same message', () => {
  const u2 = msg({ messageId: 'u2', parentMessageId: 'a1' });
  const regenerate = renderIn(u2, [...answered, u2]);
  expect(screen.getByTestId('unanswered-reason')).toHaveTextContent('The model did not answer.');
  fireEvent.click(screen.getByRole('button', { name: /Resend/ }));
  expect(regenerate).toHaveBeenCalledWith(u2);
});

test('a post the shared chat kept from the model offers to ask it', () => {
  const u2 = msg({ messageId: 'u2', parentMessageId: 'a1', metadata: { humanOnly: true } });
  const regenerate = renderIn(u2, [...answered, u2]);
  expect(screen.getByTestId('unanswered-reason')).toHaveTextContent(
    'Only people saw this - the model was not asked.',
  );
  fireEvent.click(screen.getByRole('button', { name: /Ask the model/ }));
  expect(regenerate).toHaveBeenCalledWith(u2);
});

test('outside a chat nothing is drawn', () => {
  const u2 = msg({ messageId: 'u2' });
  const { container } = render(<Unanswered message={u2} />);
  expect(container).toBeEmptyDOMElement();
});
