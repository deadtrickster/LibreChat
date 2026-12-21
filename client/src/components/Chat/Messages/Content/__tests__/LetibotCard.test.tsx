import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { createStore, Provider } from 'jotai';
import type { LetibotCardContract } from 'librechat-data-provider';
import { LetibotCardView, isLetibotCardSettled, legacyCardContract } from '../LetibotCard';
import { letibotCardRequestAtom } from '~/components/Letibot/state';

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
  answer: '',
};

const PERMISSION_TEXT = `**The session needs permission**
wants write access
\`out.txt\`
1. Allow this one
2. Always allow \`out.txt\` _(shown; only answerable from a TUI head)_
3. Deny

Reply with an option number or its label.
`;

type Props = React.ComponentProps<typeof LetibotCardView>;

function renderCard(card: LetibotCardContract, props: Partial<Props> = {}) {
  const store = createStore();
  const view = render(
    <Provider store={store}>
      <LetibotCardView card={card} conversationId="c-1" {...props} />
    </Provider>,
  );
  return { ...view, store };
}

describe('a card in a message is one line', () => {
  test('an open card is its question, cut to one line, with an open chip', () => {
    renderCard(QUESTION_CARD);
    const line = screen.getByTestId('letibot-card');
    expect(line).toHaveAttribute('data-letibot-card', 'question');
    expect(line).toHaveAttribute('data-settled', 'false');
    expect(screen.getByTestId('letibot-card-text')).toHaveTextContent(
      'which database should the migration target?',
    );
    expect(screen.getByTestId('letibot-card-state')).toHaveAttribute('data-state', 'open');
    expect(screen.getByTestId('letibot-card-state')).toHaveTextContent('open');
    // No options, no reason, no card box: one line that opens the dock.
    expect(screen.queryByTestId('letibot-card-options')).toBeNull();
    expect(screen.queryByText('the schema depends on it')).toBeNull();
    expect(screen.queryByText('postgres')).toBeNull();
    expect(screen.queryByText('Open — answer it above the prompt')).toBeNull();
    expect(line.className).not.toMatch(/\bborder(-\w+)?\b/);
    expect(screen.getAllByRole('button')).toEqual([line]);
  });

  test('a card with no question of its own shows its title', () => {
    renderCard({ ...QUESTION_CARD, body: '' });
    expect(screen.getByTestId('letibot-card-text')).toHaveTextContent(
      'The session asks a question',
    );
  });

  test('a card answered in this chat shows the choice and takes no action', () => {
    renderCard({
      ...QUESTION_CARD,
      settled: true,
      note: 'answered in this chat',
      answer: 'postgres',
    });
    expect(screen.getByTestId('letibot-card')).toHaveAttribute('data-settled', 'true');
    const chip = screen.getByTestId('letibot-card-state');
    expect(chip).toHaveAttribute('data-state', 'answered');
    expect(chip).toHaveTextContent('answered: postgres');
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a card settled elsewhere reads answered, with its note as the tooltip', () => {
    renderCard({ ...QUESTION_CARD, settled: true, note: 'answered in a terminal head' });
    const chip = screen.getByTestId('letibot-card-state');
    expect(chip).toHaveAttribute('data-state', 'answered');
    expect(chip).toHaveTextContent(/^answered$/);
    expect(screen.getByTestId('letibot-card')).toHaveAttribute(
      'title',
      expect.stringContaining('answered in a terminal head'),
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('clicking an open line asks the dock of that conversation for the card by req_id', () => {
    const { store } = renderCard(QUESTION_CARD, { reqId: 'q-s-1-abc' });
    expect(screen.getByTestId('letibot-card')).toHaveAttribute('data-req-id', 'q-s-1-abc');
    fireEvent.click(screen.getByRole('button'));
    expect(store.get(letibotCardRequestAtom)).toEqual({
      conversationId: 'c-1',
      at: expect.any(Number),
      reqId: 'q-s-1-abc',
      kind: 'question',
      title: 'The session asks a question',
      body: 'which database should the migration target?',
    });
  });

  test('a line whose message carries no req_id names the card by its text alone', () => {
    const { store } = renderCard(QUESTION_CARD);
    expect(screen.getByTestId('letibot-card')).not.toHaveAttribute('data-req-id');
    fireEvent.click(screen.getByRole('button'));
    expect(store.get(letibotCardRequestAtom)).toMatchObject({
      reqId: '',
      body: QUESTION_CARD.body,
    });
  });

  test('a line still streaming is the same line, not yet a card the dock holds', () => {
    renderCard(QUESTION_CARD, { streaming: true });
    const line = screen.getByTestId('letibot-card');
    expect(line).toHaveAttribute('data-streaming', 'true');
    expect(screen.getByTestId('letibot-card-text')).toHaveTextContent(
      'which database should the migration target?',
    );
    expect(screen.getByTestId('letibot-card-state')).toHaveAttribute('data-state', 'open');
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a legacy markdown card is one line too, and its settled note still marks it', () => {
    const legacy = legacyCardContract(PERMISSION_TEXT) as LetibotCardContract;
    expect(legacy.kind).toBe('permission');
    expect(legacy.target).toBe('out.txt');
    renderCard(legacy);
    const line = screen.getByTestId('letibot-card');
    expect(line).toHaveAttribute('data-letibot-card', 'permission');
    expect(screen.getByTestId('letibot-card-text')).toHaveTextContent('wants write access');
    expect(screen.getByTestId('letibot-card-state')).toHaveAttribute('data-state', 'open');
    expect(line).toHaveAttribute('title', expect.stringContaining('out.txt'));
    expect(isLetibotCardSettled(`${PERMISSION_TEXT}\n_(answered in a terminal head)_\n`)).toBe(
      true,
    );
    expect(isLetibotCardSettled(PERMISSION_TEXT)).toBe(false);
  });
});
