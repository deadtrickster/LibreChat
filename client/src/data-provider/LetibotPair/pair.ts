import { apiBaseUrl } from 'librechat-data-provider';

/** What our `/api/letibot/pair/start` route answers. The head-api device secret never leaves it. */
export type LetibotPairStart = {
  pairId: string;
  code: string;
  expires_in: number;
  expires_at: string;
  interval: number;
};

/** States `/api/letibot/pair/poll` forwards; `approved` carries the head-api label only. */
export type LetibotPairPoll = {
  state: 'pending' | 'approved' | 'expired' | 'denied';
  interval?: number;
  label?: string | null;
  reason?: string;
};

export const letibotPairUrl = (action: 'start' | 'poll' | 'cancel'): string =>
  `${apiBaseUrl()}/api/letibot/pair/${action}`;
