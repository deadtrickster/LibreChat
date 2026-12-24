import { QueryKeys, apiBaseUrl, request } from 'librechat-data-provider';
import type { ToolModelPhrase, ToolPhraseAsk } from '@librechat/chat/react';

/** The small model's sentence for one call shape, asked through the fork so its key stays here. */
export const letibotPhraseKey = (ask: ToolPhraseAsk) => [
  QueryKeys.letibotPhrase,
  ask.name,
  ask.argKeys.join(','),
  ask.target,
];

export async function fetchLetibotPhrase(ask: ToolPhraseAsk): Promise<ToolModelPhrase | null> {
  const answer = (await request.post(`${apiBaseUrl()}/api/letibot/phrase`, ask)) as {
    phrase?: { done?: unknown; running?: unknown } | null;
  } | null;
  const phrase = answer?.phrase;
  if (
    phrase == null ||
    typeof phrase.done !== 'string' ||
    typeof phrase.running !== 'string' ||
    phrase.done.trim() === ''
  ) {
    return null;
  }
  return { done: phrase.done, running: phrase.running };
}
