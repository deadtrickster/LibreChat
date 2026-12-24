import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { cardFromLetibotContract, cardFromLetibotHeadCard } from 'librechat-data-provider';
import type { LetibotAdvice, LetibotCardContract } from 'librechat-data-provider';
import { CardView } from '../CardView';
import { firstSentence } from '../Advice';

/** The English copy, so a test reads as the operator does. */
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, options?: Record<string, unknown>) => {
      const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
      const template = english[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
        String(options?.[name] ?? ''),
      );
    },
  }),
}));

const ADVICE: LetibotAdvice = {
  consulted: true,
  would: 'admit',
  by: 'guard-model',
  basis: 'The operator asked for the gate to run. It writes only under the worktree.',
  cites: ['run the gate on the branch'],
  unsure: null,
  latency_ms: 840,
};

const PERMISSION: LetibotCardContract = {
  version: 1,
  kind: 'permission',
  title: 'The session needs permission',
  body: 'cargo test -p room',
  because: '',
  target: 'bash',
  options: [
    { number: 1, label: 'Allow once', option_id: 'a', kind: 'allow_once', disabled: false },
  ],
  options_note: '',
  reply: false,
  free_text: false,
  settled: false,
  note: '',
  answer: '',
  advice: ADVICE,
};

describe('the guard verdict on a card', () => {
  test('a pinned card shows the verdict collapsed: who, what it would do, the first sentence', () => {
    render(
      <CardView
        placement="pinned"
        card={cardFromLetibotContract(PERMISSION)}
        onResolve={jest.fn()}
      />,
    );
    const toggle = screen.getByTestId('card-advice-toggle');
    expect(toggle).toHaveTextContent('Oracle would allow');
    expect(screen.getByTestId('card-advice-basis')).toHaveTextContent(
      '- The operator asked for the gate to run.',
    );
    expect(screen.queryByTestId('card-advice-detail')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('card-advice-by')).toHaveTextContent('guard-model, 840 ms');
    expect(screen.getByTestId('card-advice-cites')).toHaveTextContent(
      '"run the gate on the branch"',
    );
  });

  test('a verdict that cites nothing says so, and a non-answer is shown', () => {
    const card = cardFromLetibotContract({
      ...PERMISSION,
      advice: { ...ADVICE, would: 'ask', cites: [], unsure: 'could_not_decide' },
    });
    render(<CardView placement="pinned" card={card} onResolve={jest.fn()} />);
    expect(screen.getByTestId('card-advice')).toHaveAttribute('data-would', 'ask');
    fireEvent.click(screen.getByTestId('card-advice-toggle'));
    expect(screen.getByTestId('card-advice-cites-none')).toHaveTextContent(
      'Cites none of your words',
    );
    expect(screen.getByTestId('card-advice-unsure')).toHaveTextContent(
      'Not sure: could_not_decide',
    );
  });

  test('a rule verdict is not an oracle', () => {
    const card = cardFromLetibotHeadCard({
      req_id: 'adj-1',
      kind: 'permission',
      title: 'The session needs permission',
      body: 'rm -rf target',
      choices: [{ index: 1, label: 'Allow once' }],
      free_reply: false,
      created_ms: 1,
      advice: { ...ADVICE, consulted: false, would: 'refuse' },
    });
    render(<CardView placement="pinned" card={card} onResolve={jest.fn()} />);
    expect(screen.getByTestId('card-advice-toggle')).toHaveTextContent('Rule would refuse');
  });

  test('the line in a message carries the verdict as a chip, and a card without one has none', () => {
    const { rerender } = render(
      <CardView placement="inline" card={cardFromLetibotContract(PERMISSION)} onOpen={jest.fn()} />,
    );
    expect(screen.getByTestId('card-advice-chip')).toHaveTextContent('Oracle would allow');
    rerender(
      <CardView
        placement="inline"
        card={cardFromLetibotContract({ ...PERMISSION, advice: undefined })}
        onOpen={jest.fn()}
      />,
    );
    expect(screen.queryByTestId('card-advice-chip')).toBeNull();
  });

  test('the first sentence ends at the first stop', () => {
    expect(firstSentence('One.  Two.')).toBe('One.');
    expect(firstSentence('no stop at all')).toBe('no stop at all');
    expect(firstSentence('v1.2 is fine. More')).toBe('v1.2 is fine.');
  });
});
