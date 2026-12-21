import React from 'react';
import { render, screen } from '@testing-library/react';
import type { LetibotCardContract } from 'librechat-data-provider';
import { LetibotCardView, isLetibotCardSettled, legacyCardContract } from '../LetibotCard';

const QUESTION_CARD: LetibotCardContract = {
  version: 1,
  kind: 'question',
  title: 'The session asks a question',
  body: 'which database should the migration target?',
  because: 'the schema depends on it',
  target: '',
  options: [
    { number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false },
    { number: 2, label: 'sqlite', option_id: null, kind: 'choice', disabled: false },
  ],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
};

const PERMISSION_TEXT = `**The session needs permission**
wants write access
\`out.txt\`
1. Allow this one
2. Always allow \`out.txt\` _(shown; only answerable from a TUI head)_
3. Deny

Reply with an option number or its label.
`;

describe('letibot card history', () => {
  test('an open card lists its options read-only and says it is open', () => {
    render(<LetibotCardView card={QUESTION_CARD} />);
    expect(screen.getByTestId('letibot-card')).toHaveAttribute('data-settled', 'false');
    expect(screen.getByTestId('letibot-card-option-1')).toHaveTextContent('1. postgres');
    expect(screen.getByTestId('letibot-card-option-2')).toHaveTextContent('2. sqlite');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('letibot-card-state')).toHaveAttribute('data-state', 'open');
  });

  test('a settled card shows its note and no longer reads open', () => {
    render(
      <LetibotCardView
        card={{ ...QUESTION_CARD, settled: true, note: 'answered in a terminal head' }}
      />,
    );
    expect(screen.getByTestId('letibot-card')).toHaveAttribute('data-settled', 'true');
    expect(screen.getByTestId('letibot-card-state')).toHaveAttribute('data-state', 'answered');
    expect(screen.getByTestId('letibot-card-state')).toHaveTextContent(
      'answered in a terminal head',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a legacy markdown card is rebuilt read-only, keeping allow_always unanswerable', () => {
    const legacy = legacyCardContract(PERMISSION_TEXT);
    expect(legacy?.kind).toBe('permission');
    expect(legacy?.options.map((option) => option.label)).toEqual([
      'Allow this one',
      'Always allow `out.txt`',
      'Deny',
    ]);
    expect(legacy?.target).toBe('out.txt');
    render(<LetibotCardView card={legacy as LetibotCardContract} />);
    expect(screen.getByTestId('letibot-card-option-2')).toHaveTextContent(
      '2. Always allow `out.txt`',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('the settled note line is what marks a message settled', () => {
    expect(isLetibotCardSettled(`${PERMISSION_TEXT}\n_(answered in a terminal head)_\n`)).toBe(
      true,
    );
    expect(isLetibotCardSettled(PERMISSION_TEXT)).toBe(false);
  });
});
