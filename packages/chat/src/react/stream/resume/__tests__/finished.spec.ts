import { createStore } from 'jotai';
import type { TMessage, TPendingSteer } from 'librechat-data-provider';
import type { StreamStatusResponse } from '../../../../core';
import { pendingRunEndByConvoId } from '../../../steer/queue';
import { settleFinishedRun } from '../finished';

const CONVO = 'c-reload';
const steer = { id: 's1', text: 'why are you summarizing?' } as unknown as TPendingSteer;
const ask = { messageId: 'u1', isCreatedByUser: true } as TMessage;
const reply = (over: Partial<TMessage> = {}) =>
  ({
    messageId: 'r1',
    parentMessageId: 'u1',
    isCreatedByUser: false,
    updatedAt: '2026-12-28T00:46:14.000Z',
    ...over,
  }) as TMessage;

/** A pane reopened after a reload: the run ended on the server and left one steer behind. */
async function reopen(messages: TMessage[]) {
  const jotaiStore = createStore();
  const convertSteersToQueued = jest.fn();
  const status: StreamStatusResponse = {
    active: false,
    generationProtocolVersion: 2,
    unrecoveredSteers: [steer],
  } as StreamStatusResponse;
  settleFinishedRun({
    jotaiStore: jotaiStore as never,
    cache: { messagesUpdatedAt: () => undefined, reloadMessages: () => Promise.resolve() },
    steers: {
      seedSteerChips: jest.fn(),
      settleAppliedSteerParts: jest.fn(),
      convertSteersToQueued: convertSteersToQueued as never,
    },
    conversationId: CONVO,
    streamStatus: status,
    streamStatusUpdatedAt: Date.now(),
    queuedTurnReceipts: undefined,
    getMessages: () => messages,
    generationProtocolVersion: 2,
  });
  await Promise.resolve();
  await Promise.resolve();
  return { end: jotaiStore.get(pendingRunEndByConvoId(CONVO)), convertSteersToQueued };
}

describe('a run that ended while the page reloaded', () => {
  it('restores the leftover message as a queued row and ends the run so it sends', async () => {
    const { end, convertSteersToQueued } = await reopen([ask, reply()]);
    expect(convertSteersToQueued).toHaveBeenCalledTimes(1);
    expect(end).toMatchObject({ conversationId: CONVO, outcome: 'completed' });
  });

  it('leaves the row for a manual send when the run was stopped', async () => {
    const { end } = await reopen([ask, reply({ unfinished: true })]);
    expect(end).toBeNull();
  });
});
