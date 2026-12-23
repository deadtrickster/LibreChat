import {
  listNativeOpenCards,
  mergeNativeOpenCards,
  nativeCardTitle,
  pendingCardOfAction,
  pendingCardOfJob,
} from '../native';
import type { NativeJobReader, NativePendingJob } from '../native';
import type { Agents } from 'librechat-data-provider';
import type { LetibotOpenCards } from '../cards';

const askAction = (over: Partial<Agents.AskUserQuestionInterruptPayload> = {}) =>
  ({
    actionId: 'ask-1',
    streamId: 'c-1',
    conversationId: 'c-1',
    createdAt: 1,
    payload: {
      type: 'ask_user_question',
      question: {
        question: 'Which database?',
        options: [
          { label: 'Postgres', value: 'postgres' },
          { label: 'SQLite', value: 'sqlite' },
        ],
      },
      ...over,
    },
  }) as Agents.PendingAction;

const approvalAction = (
  allowed: Agents.ToolApprovalDecisionType[] = ['approve', 'reject'],
  description = 'wants to write out.txt',
) =>
  ({
    actionId: 'appr-1',
    streamId: 'c-2',
    conversationId: 'c-2',
    createdAt: 1,
    payload: {
      type: 'tool_approval',
      action_requests: [
        {
          name: 'write_file',
          arguments: { path: 'out.txt' },
          tool_call_id: 'call-1',
          description,
        },
      ],
      review_configs: [
        { action_name: 'write_file', tool_call_id: 'call-1', allowed_decisions: allowed },
      ],
    },
  }) as Agents.PendingAction;

function reader(jobs: Record<string, NativePendingJob>): NativeJobReader {
  return {
    getActiveJobIdsForUser: jest.fn(async () => Object.keys(jobs)),
    getJob: jest.fn(async (streamId: string) => jobs[streamId]),
  };
}

describe('pendingCardOfAction', () => {
  test('a native ask reads as a question card naming the action', () => {
    const card = pendingCardOfAction(askAction());
    expect(card).toMatchObject({
      kind: 'question',
      variant: 'ask_user_question',
      body: 'Which database?',
      decision: { id: 'ask-1', status: 'open', answer: '' },
    });
    expect(card?.options.map((option) => option.optionId)).toEqual(['postgres', 'sqlite']);
  });

  test('a batched ask carries every question so one card collects all answers', () => {
    const card = pendingCardOfAction(
      askAction({
        questions: [
          { id: 'q-1', header: 'Database', question: 'Which database?', options: [] },
          { id: 'q-2', header: 'Port', question: 'Which port?', options: [] },
        ],
      }),
    );
    expect(card?.questions?.map((question) => question.id)).toEqual(['q-1', 'q-2']);
    expect(card?.title).toBe('Database');
  });

  test('an approval reads as a permission card: what it runs, and the decisions it allows', () => {
    const card = pendingCardOfAction(approvalAction());
    expect(card).toMatchObject({
      kind: 'permission',
      variant: 'tool_approval',
      title: 'wants to write out.txt',
      body: 'out.txt',
      target: 'write_file',
      decision: { id: 'appr-1', status: 'open' },
    });
    expect(card?.options.map((option) => option.optionId)).toEqual(['approve', 'reject']);
  });

  test('an approval that allows no decision at all is no card the dock can draw', () => {
    expect(pendingCardOfAction(approvalAction([]))).toBeNull();
    expect(pendingCardOfAction(approvalAction(['edit', 'respond']))?.options).toHaveLength(1);
    expect(pendingCardOfAction(null)).toBeNull();
  });
});

describe('pendingCardOfJob', () => {
  test('a paused job with a drawable card says which card it waits on', () => {
    const job: NativePendingJob = {
      streamId: 'c-1',
      conversationId: 'c-1',
      status: 'requires_action',
      pendingAction: askAction(),
    };
    expect(pendingCardOfJob(job)?.decision.id).toBe('ask-1');
  });

  test('a running job, an undrawable pause, and a missing job are no open card', () => {
    expect(
      pendingCardOfJob({
        streamId: 'c-1',
        status: 'running',
        pendingAction: askAction(),
      }),
    ).toBeNull();
    expect(
      pendingCardOfJob({
        streamId: 'c-2',
        status: 'requires_action',
        pendingAction: approvalAction([]),
      }),
    ).toBeNull();
    expect(pendingCardOfJob(undefined)).toBeNull();
  });
});

test('a card with no title names its kind in words', () => {
  const ask = pendingCardOfAction(askAction({ question: { question: 'Which database?' } }));
  const approval = pendingCardOfAction(approvalAction(['approve'], ''));
  expect(nativeCardTitle(ask as NonNullable<typeof ask>)).toBe('Asks a question');
  expect(nativeCardTitle(approval as NonNullable<typeof approval>)).toBe('Needs permission');
  expect(
    nativeCardTitle({ ...(approval as NonNullable<typeof approval>), title: 'Run this?' }),
  ).toBe('Run this?');
});

describe('listNativeOpenCards', () => {
  test('lists one row per conversation paused on a drawable card', async () => {
    const jobs = reader({
      'c-1': {
        streamId: 'c-1',
        conversationId: 'c-1',
        status: 'requires_action',
        pendingAction: askAction(),
      },
      'c-2': {
        streamId: 'c-2',
        conversationId: 'c-2',
        status: 'requires_action',
        pendingAction: approvalAction(),
      },
      'c-3': { streamId: 'c-3', conversationId: 'c-3', status: 'running' },
      'c-4': {
        streamId: 'c-4',
        conversationId: 'c-4',
        status: 'requires_action',
        pendingAction: approvalAction([]),
      },
    });
    await expect(listNativeOpenCards(jobs, { userId: 'u-1', tenantId: 't-1' })).resolves.toEqual([
      { conversationId: 'c-1', actionId: 'ask-1' },
      { conversationId: 'c-2', actionId: 'appr-1' },
    ]);
    expect(jobs.getActiveJobIdsForUser).toHaveBeenCalledWith('u-1', 't-1');
  });

  test('reads the pause and conversation from a GenerationJob facade metadata', async () => {
    const jobs = reader({
      'stream-1': {
        streamId: 'stream-1',
        status: 'requires_action',
        metadata: { conversationId: 'c-1', pendingAction: askAction() },
      },
    });
    await expect(listNativeOpenCards(jobs, { userId: 'u-1' })).resolves.toEqual([
      { conversationId: 'c-1', actionId: 'ask-1' },
    ]);
  });

  test('a conversation paused once is listed once, and a job with no conversation uses its stream id', async () => {
    const jobs = reader({
      'c-1': {
        streamId: 'c-1',
        conversationId: 'c-1',
        status: 'requires_action',
        pendingAction: askAction(),
      },
      s2: { streamId: 's2', status: 'requires_action', pendingAction: askAction() },
    });
    await expect(listNativeOpenCards(jobs, { userId: 'u-1' })).resolves.toEqual([
      { conversationId: 'c-1', actionId: 'ask-1' },
      { conversationId: 's2', actionId: 'ask-1' },
    ]);
  });

  test('no user or an unreachable job store counts as no native cards', async () => {
    const jobs = reader({});
    await expect(listNativeOpenCards(jobs, { userId: '' })).resolves.toEqual([]);
    const broken: NativeJobReader = {
      getActiveJobIdsForUser: jest.fn(async () => {
        throw new Error('store down');
      }),
      getJob: jest.fn(),
    };
    await expect(listNativeOpenCards(broken, { userId: 'u-1' })).resolves.toEqual([]);
  });
});

describe('mergeNativeOpenCards', () => {
  const letibot: LetibotOpenCards = {
    total: 2,
    conversations: [
      {
        conversationId: 'c-remote',
        title: 'artifacts',
        model: 'artifacts@host',
        count: 2,
        req_ids: ['req-1', 'req-2'],
      },
    ],
  };

  test('adds a native conversation beside the remote ones and counts it', () => {
    const merged = mergeNativeOpenCards(letibot, [
      { conversationId: 'c-native', actionId: 'ask-1', title: 'notes', model: 'gpt-4o' },
    ]);
    expect(merged.total).toBe(3);
    expect(merged.conversations).toEqual([
      { ...letibot.conversations[0] },
      {
        conversationId: 'c-native',
        title: 'notes',
        model: 'gpt-4o',
        count: 1,
        req_ids: ['ask-1'],
      },
    ]);
  });

  test('a native card in a remote conversation adds to that conversation, never a second row', () => {
    const merged = mergeNativeOpenCards(letibot, [
      { conversationId: 'c-remote', actionId: 'ask-1', title: 'ignored' },
    ]);
    expect(merged.total).toBe(3);
    expect(merged.conversations).toEqual([
      {
        conversationId: 'c-remote',
        title: 'artifacts',
        model: 'artifacts@host',
        count: 3,
        req_ids: ['req-1', 'req-2', 'ask-1'],
      },
    ]);
    expect(letibot.conversations[0].req_ids).toEqual(['req-1', 'req-2']);
  });

  test('a native row with no title names its model, else its conversation, and sorts by title', () => {
    const merged = mergeNativeOpenCards({ total: 0, conversations: [] }, [
      { conversationId: 'c-b', actionId: 'a-1', title: '', model: 'gpt-4o' },
      { conversationId: 'c-a', actionId: 'a-2', title: '', model: '' },
    ]);
    expect(merged.conversations.map((row) => row.title)).toEqual(['c-a', 'gpt-4o']);
    expect(merged.total).toBe(2);
  });

  test('no native cards leaves the summary untouched', () => {
    expect(mergeNativeOpenCards(letibot, [])).toBe(letibot);
  });
});
