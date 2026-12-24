import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { cardFromLetibotHeadCard } from 'librechat-data-provider';
import type { LetibotHeadCard } from 'librechat-data-provider';

const mockAnswer = jest.fn();
const mockSecret = jest.fn();
const mockSubmitAskAnswer = jest.fn();
const mockSubmitToolApproval = jest.fn();
const mockSetDecision = jest.fn();

jest.mock('~/data-provider/Letibot/cards', () => {
  const actual = jest.requireActual('~/data-provider/Letibot/cards');
  return {
    ...actual,
    useAnswerLetibotCardMutation: () => ({ mutateAsync: mockAnswer }),
    submitLetibotCardSecret: (...args: unknown[]) => mockSecret(...args),
  };
});

jest.mock('../../ApprovalContext', () => {
  const actual = jest.requireActual('../../ApprovalContext');
  return {
    ...actual,
    useResumeSubmit: () => ({
      submitAskAnswer: (...args: unknown[]) => mockSubmitAskAnswer(...args),
      submitToolApproval: (...args: unknown[]) => mockSubmitToolApproval(...args),
    }),
    useApprovalContext: () => ({ setDecision: mockSetDecision }),
  };
});

import { rememberedNoticeOf, useAnswerDecision } from '../useAnswerDecision';
import type { DockCard } from '../model';

const headCard = (over: Partial<LetibotHeadCard> = {}): LetibotHeadCard => ({
  req_id: 'req-1',
  kind: 'question',
  title: 'The session asks a question',
  body: 'Which database?',
  choices: [
    { index: 1, label: 'postgres' },
    { index: 2, label: 'sqlite' },
  ],
  free_reply: true,
  created_ms: 1734567890000,
  ...over,
});

const remote = (over: Partial<LetibotHeadCard> = {}): DockCard => ({
  card: cardFromLetibotHeadCard(headCard(over)),
  ref: {
    source: 'letibot',
    reqId: over.req_id ?? 'req-1',
    endpoint: 'letibot',
    model: 'session@host',
  },
});

const askCard = (): DockCard => ({
  card: {
    kind: 'question',
    variant: 'ask_user_question',
    title: '',
    body: 'Which database?',
    because: '',
    target: '',
    options: [
      { number: 1, label: 'Postgres', optionId: 'postgres', kind: 'choice', disabled: false },
    ],
    optionsNote: '',
    reply: true,
    freeText: true,
    masked: false,
    decision: { id: 'ask-1', status: 'open', answer: '' },
  },
  ref: {
    source: 'native-ask',
    actionId: 'ask-1',
    conversationId: 'c-1',
    batched: false,
    questionIds: ['__single__'],
  },
});

const approvalCard = (): DockCard => ({
  card: {
    kind: 'permission',
    variant: 'tool_approval',
    title: '',
    body: 'wants to write out.txt',
    because: '',
    target: 'write_file',
    options: [
      { number: 1, label: '', optionId: 'approve', kind: 'decision', disabled: false },
      { number: 2, label: '', optionId: 'reject', kind: 'decision', disabled: false },
    ],
    optionsNote: '',
    reply: false,
    freeText: false,
    masked: false,
    decision: { id: 'appr-1', status: 'open', answer: '' },
  },
  ref: {
    source: 'native-approval',
    actionId: 'appr-1',
    conversationId: 'c-1',
    toolCallIds: ['call-1'],
  },
});

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => useAnswerDecision({ endpoint: 'letibot', model: 'session@host', conversationId: 'c-1' }),
    { wrapper },
  );
  return { answer: result.current, client };
}

beforeEach(() => {
  mockAnswer.mockReset();
  mockSecret.mockReset();
  mockSubmitAskAnswer.mockReset();
  mockSubmitToolApproval.mockReset();
  mockSetDecision.mockReset();
});

test('a remote choice posts its req id and follows a turn that still runs', async () => {
  mockAnswer.mockResolvedValue({ answered: true, follow: true });
  const { answer } = setup();
  await expect(answer(remote(), { kind: 'choice', number: 2 })).resolves.toEqual({
    ok: true,
    follow: true,
  });
  expect(mockAnswer).toHaveBeenCalledWith({
    endpoint: 'letibot',
    model: 'session@host',
    req_id: 'req-1',
    conversation_id: 'c-1',
    choice: 2,
  });
});

test('a remote card with no req id has nothing to answer', async () => {
  const { answer } = setup();
  const entry = remote({ req_id: '  ' });
  const result = await answer(entry, { kind: 'choice', number: 1 });
  expect(result).toEqual({ ok: false, error: 'The answer did not go through. Tap again.' });
  expect(mockAnswer).not.toHaveBeenCalled();
});

test('a remote value goes to the secret route alone, and a stale one says so in words', async () => {
  const value: DockCard = remote({ req_id: 'secret-1', kind: 'secret', masked: true });
  mockSecret.mockResolvedValueOnce({ ok: true, accepted: true });
  const { answer } = setup();
  await expect(answer(value, { kind: 'value', value: 'hunter2' })).resolves.toEqual({ ok: true });
  expect(mockSecret).toHaveBeenCalledWith({
    endpoint: 'letibot',
    model: 'session@host',
    req_id: 'secret-1',
    value: 'hunter2',
  });
  expect(mockAnswer).not.toHaveBeenCalled();

  mockSecret.mockResolvedValueOnce({ ok: false, status: 404, error: 'stale' });
  await expect(answer(value, { kind: 'value', value: 'hunter2' })).resolves.toEqual({
    ok: false,
    error: 'This request is no longer waiting',
  });
});

test('a native ask sends its single answer and reports a refused submission', async () => {
  mockSubmitAskAnswer.mockImplementationOnce(
    (_actionId: string, _value: unknown, opts: { onSuccess: () => void }) => {
      opts.onSuccess();
      return true;
    },
  );
  const { answer } = setup();
  await expect(answer(askCard(), { kind: 'choice', number: 1 })).resolves.toEqual({ ok: true });
  expect(mockSubmitAskAnswer).toHaveBeenCalledWith(
    'ask-1',
    'postgres',
    expect.objectContaining({ onSuccess: expect.any(Function) }),
  );

  mockSubmitAskAnswer.mockImplementationOnce(
    (_actionId: string, _value: unknown, opts: { onError: (error: unknown) => void }) => {
      opts.onError(new Error('nope'));
      return true;
    },
  );
  await expect(answer(askCard(), { kind: 'choice', number: 1 })).resolves.toEqual({
    ok: false,
    error: "Your answer couldn't be sent. Try again.",
  });
});

test('a native approval sends its decisions in the request alone and reports an expired one', async () => {
  mockSubmitToolApproval.mockImplementationOnce(
    (_actionId: string, opts: { onError: (error: unknown) => void }) => {
      opts.onError({ response: { status: 409 } });
      return true;
    },
  );
  const { answer } = setup();
  await expect(answer(approvalCard(), { kind: 'choice', number: 2 })).resolves.toEqual({
    ok: false,
    error: 'This request expired or was already handled.',
    expired: true,
  });
  expect(mockSubmitToolApproval).toHaveBeenCalledWith(
    'appr-1',
    expect.objectContaining({
      decisions: [{ tool_call_id: 'call-1', decision: 'reject' }],
      onSuccess: expect.any(Function),
      onError: expect.any(Function),
    }),
  );
  /* Nothing is recorded in the approval context: the card's answer exists only in the request. */
  expect(mockSetDecision).not.toHaveBeenCalled();
});

test('a failure that is not an expiry is not marked expired', async () => {
  mockSubmitToolApproval.mockImplementationOnce(
    (_actionId: string, opts: { onError: (error: unknown) => void }) => {
      opts.onError({ response: { status: 500 } });
      return true;
    },
  );
  const { answer } = setup();
  const result = await answer(approvalCard(), { kind: 'choice', number: 1 });
  expect(result).toEqual({ ok: false, error: expect.any(String) });
});

test('an accepted approve on a remembered call says what is now remembered', async () => {
  mockSubmitToolApproval.mockImplementationOnce(
    (_actionId: string, opts: { onSuccess: () => void }) => {
      opts.onSuccess();
      return true;
    },
  );
  const entry = approvalCard();
  const card = {
    ...entry.card,
    calls: [
      {
        id: 'call-1',
        title: '',
        body: 'out.txt',
        target: 'write_file',
        args: '{}',
        options: entry.card.options,
        reply: false,
      },
    ],
  };
  const ref = { ...entry.ref, remember: { 'call-1': 'always' as const } };
  const { answer } = setup();
  await expect(answer({ card, ref }, { kind: 'choice', number: 1 })).resolves.toEqual({
    ok: true,
    remembered: { scope: 'always', tools: ['write_file'], undoTools: ['write_file'] },
  });
});

describe('what an approval remembers', () => {
  const card = {
    ...approvalCard().card,
    calls: [
      {
        id: 'c-1',
        title: '',
        body: '',
        target: 'write_file',
        args: '{}',
        options: [],
        reply: false,
      },
      {
        id: 'c-2',
        title: '',
        body: '',
        target: 'read_file',
        args: '{}',
        options: [],
        reply: false,
      },
      {
        id: 'c-3',
        title: '',
        body: '',
        target: 'write_file',
        args: '{}',
        options: [],
        reply: false,
      },
    ],
  };

  test('nothing when no approved call is remembered', () => {
    expect(
      rememberedNoticeOf(card, undefined, [
        { tool_call_id: 'c-1', decision: 'approve' },
        { tool_call_id: 'c-2', decision: 'reject' },
      ]),
    ).toBeNull();
  });

  test('a rejected or edited remembered call teaches nothing', () => {
    expect(
      rememberedNoticeOf(card, { 'c-1': 'always', 'c-2': 'chat' }, [
        { tool_call_id: 'c-1', decision: 'reject' },
        { tool_call_id: 'c-2', decision: 'edit', editedArguments: {} },
      ]),
    ).toBeNull();
  });

  test('a chat-remembered approve can be undone; one tool is named once', () => {
    expect(
      rememberedNoticeOf(card, { 'c-1': 'chat', 'c-3': 'chat' }, [
        { tool_call_id: 'c-1', decision: 'approve' },
        { tool_call_id: 'c-3', decision: 'approve' },
      ]),
    ).toEqual({ scope: 'chat', tools: ['write_file'], undoTools: ['write_file'] });
  });

  test('any call remembered across chats makes the notice say so', () => {
    expect(
      rememberedNoticeOf(card, { 'c-1': 'chat', 'c-2': 'always' }, [
        { tool_call_id: 'c-1', decision: 'approve' },
        { tool_call_id: 'c-2', decision: 'approve' },
      ]),
    ).toEqual({
      scope: 'always',
      tools: ['write_file', 'read_file'],
      undoTools: ['write_file', 'read_file'],
    });
  });

  test('an approve for the session is remembered in this chat, with no undo', () => {
    expect(
      rememberedNoticeOf(card, undefined, [
        { tool_call_id: 'c-2', decision: 'approve', scope: 'session' },
      ]),
    ).toEqual({ scope: 'chat', tools: ['read_file'], undoTools: [] });
  });
});
