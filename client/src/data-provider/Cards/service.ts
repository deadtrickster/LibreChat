import { request } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';

/** A question card a persona posted, as stored in its message's `card` content part. */
export type QuestionCardChoice = { label: string; image?: string; icon?: string };

export type QuestionCard = {
  id: string;
  version: number;
  prompt: string;
  choices: QuestionCardChoice[];
  mode: 'single' | 'multi' | 'poll';
  for: { id: string; name: string } | null;
  reveal: boolean;
  correct: number | null;
  personaId: string | null;
  personaName: string | null;
  createdAt: string;
};

export type QuestionCardAnswer = {
  cardId: string;
  cardMessageId: string;
  prompt: string;
  choices: number[];
  labels: string[];
  by: { id: string; name: string };
  correct?: boolean;
  at: string;
};

export const answerQuestionCard = (
  conversationId: string,
  cardId: string,
  choices: number[],
): Promise<TMessage> =>
  request.post(
    `/api/social/personas/conversations/${encodeURIComponent(conversationId)}/cards/${encodeURIComponent(cardId)}/answer`,
    { choices },
  );
