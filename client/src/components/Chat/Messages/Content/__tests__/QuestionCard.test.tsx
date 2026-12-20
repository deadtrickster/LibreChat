import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryKeys } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import type { QuestionCard as Card } from '~/data-provider/Cards/service';
import QuestionCard, { isCardPart } from '../QuestionCard';

const mockAnswer = jest.fn();
jest.mock('~/data-provider/Cards/service', () => ({
  answerQuestionCard: (...args: unknown[]) => mockAnswer(...args),
}));
let mockUserId = 'kid-1';
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: mockUserId } }),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, vars?: Record<string, string>) =>
    vars ? `${key} ${Object.values(vars).join(' ')}` : key,
}));
jest.mock('~/hooks/Collab/useCollabEvents', () => ({
  upsertMessage: (list: TMessage[] | undefined, m: TMessage) => [...(list ?? []), m],
}));

const CONVO = 'c1';

const card = (extra: Partial<Card> = {}): Card => ({
  id: 'card_1',
  version: 1,
  prompt: 'What does a robot eat?',
  choices: [
    { label: 'Pizza', icon: '🍕' },
    { label: 'Robot battery', image: '/images/u1/battery.png' },
    { label: 'Socks' },
  ],
  mode: 'single',
  for: null,
  reveal: false,
  correct: null,
  personaId: 'oracle',
  personaName: 'Oracle',
  createdAt: '2026-12-20T00:00:00.000Z',
  ...extra,
});

const answer = (by: string, name: string, choices: number[], extra = {}): TMessage =>
  ({
    messageId: `a-${by}`,
    conversationId: CONVO,
    isCreatedByUser: true,
    text: '→ x',
    metadata: {
      cardAnswer: { cardId: 'card_1', choices, labels: [], by: { id: by, name }, ...extra },
    },
  }) as unknown as TMessage;

function setup(c: Card, messages: TMessage[] = []) {
  const client = new QueryClient();
  client.setQueryData([QueryKeys.messages, CONVO], messages);
  const view = render(
    <QueryClientProvider client={client}>
      <QuestionCard card={c} conversationId={CONVO} />
    </QueryClientProvider>,
  );
  const choices = () => screen.getAllByTestId('question-card-choice') as HTMLButtonElement[];
  return { client, view, choices };
}

beforeEach(() => {
  mockUserId = 'kid-1';
  mockAnswer.mockReset();
  mockAnswer.mockImplementation(async (_c: string, _id: string, choices: number[]) =>
    answer(mockUserId, 'Neo', choices),
  );
});

describe('question card', () => {
  test('recognises card parts only', () => {
    expect(isCardPart({ type: 'card', card: card() })).toBe(true);
    expect(isCardPart({ type: 'card', card: { id: 1 } })).toBe(false);
    expect(isCardPart({ type: 'text', text: 'hi' })).toBe(false);
  });

  test('renders big buttons with icons and images', () => {
    const { choices } = setup(card());
    expect(screen.getByText('What does a robot eat?')).toBeInTheDocument();
    expect(choices()).toHaveLength(3);
    expect(choices()[0].className).toContain('min-h-[72px]');
    expect(choices()[0]).toHaveTextContent('🍕');
    expect(choices()[1].querySelector('img')?.getAttribute('src')).toBe('/images/u1/battery.png');
  });

  test('single: one tap answers and locks the card', async () => {
    const { client, choices } = setup(card());
    fireEvent.click(choices()[1]);
    expect(mockAnswer).toHaveBeenCalledWith(CONVO, 'card_1', [1]);
    await waitFor(() => expect(choices().every((b) => b.disabled)).toBe(true));
    expect(choices()[1].dataset.state).toBe('picked');
    const cached = client.getQueryData<TMessage[]>([QueryKeys.messages, CONVO]) ?? [];
    expect(cached).toHaveLength(1);
    fireEvent.click(choices()[0]);
    expect(mockAnswer).toHaveBeenCalledTimes(1);
  });

  test('multi: picks toggle, then one submit sends them all', async () => {
    const { choices } = setup(card({ mode: 'multi' }));
    const submit = screen.getByTestId('question-card-submit') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(choices()[2]);
    fireEvent.click(choices()[0]);
    fireEvent.click(choices()[1]);
    fireEvent.click(choices()[1]);
    expect(mockAnswer).not.toHaveBeenCalled();
    fireEvent.click(submit);
    expect(mockAnswer).toHaveBeenCalledWith(CONVO, 'card_1', [0, 2]);
    await waitFor(() => expect(screen.queryByTestId('question-card-submit')).toBeNull());
  });

  test('poll: shows who voted for what and updates live', async () => {
    const { client, choices } = setup(card({ mode: 'poll' }), [answer('dad', 'Morpheus', [0])]);
    expect(screen.getByTestId('question-card-voters')).toHaveTextContent('1 · Morpheus');
    act(() => {
      client.setQueryData<TMessage[]>([QueryKeys.messages, CONVO], (m) => [
        ...(m ?? []),
        answer('mum', 'Trinity', [0]),
        answer('kid-2', 'Neo jr', [2]),
      ]);
    });
    const voters = screen.getAllByTestId('question-card-voters').map((n) => n.textContent);
    expect(voters).toEqual(['2 · Morpheus, Trinity', '1 · Neo jr']);
    expect(choices().every((b) => !b.disabled)).toBe(true);
  });

  test('for: someone else sees the card but cannot answer it', () => {
    const { choices } = setup(card({ for: { id: 'kid-2', name: 'Neo jr' } }));
    expect(screen.getByTestId('question-card-for')).toHaveTextContent('Neo jr');
    expect(choices().every((b) => b.disabled)).toBe(true);
    fireEvent.click(choices()[0]);
    expect(mockAnswer).not.toHaveBeenCalled();
  });

  test('quiz reveal: after answering, the right choice and a wrong pick are marked', () => {
    const { choices } = setup(card({ correct: 1, reveal: true }), [
      answer('kid-1', 'Neo', [0], { correct: false }),
    ]);
    expect(choices().map((b) => b.dataset.state)).toEqual(['wrong', 'right', 'idle']);
    expect(screen.getByText('com_ui_card_correct')).toBeInTheDocument();
    expect(screen.getByText('com_ui_card_wrong')).toBeInTheDocument();
  });

  test('quiz without reveal never shows the answer', () => {
    const { choices } = setup(card({ correct: 1 }), [answer('kid-1', 'Neo', [0])]);
    expect(choices().map((b) => b.dataset.state)).toEqual(['picked', 'idle', 'idle']);
    expect(screen.getByTestId('question-card-answered')).toHaveTextContent('Neo');
  });

  test('a failed post unlocks the card and says so', async () => {
    mockAnswer.mockRejectedValueOnce(new Error('409'));
    const { choices } = setup(card());
    fireEvent.click(choices()[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_card_failed');
    expect(choices()[0].disabled).toBe(false);
  });
});
