import React from 'react';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cardFromLetibotHeadCard, cardFromToolApproval } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { Agents, CardPayload, LetibotHeadCard } from 'librechat-data-provider';

const mockAnswer = jest.fn();
const mockSecret = jest.fn();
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
      submitAskAnswer: jest.fn(),
      submitToolApproval: (...args: unknown[]) => mockSubmitToolApproval(...args),
    }),
    useApprovalContext: () => ({ setDecision: mockSetDecision }),
  };
});

import { approvalDecisions, useAnswerDecision } from '../useAnswerDecision';
import { CardView } from '../CardView';
import type { CardResolution, DockCard } from '../model';

/** A stand-in for a password: it may reach the one request and nothing else. */
const SENTINEL = 'sentinel-value-71c2';

const request = (over: Partial<Agents.ToolApprovalRequest> = {}): Agents.ToolApprovalRequest => ({
  name: 'approval_probe_mcp_probe',
  arguments: { command: 'git push origin main' },
  tool_call_id: 'call-1',
  description: 'Push the branch',
  ...over,
});

const config = (over: Partial<Agents.ToolReviewConfig> = {}): Agents.ToolReviewConfig => ({
  action_name: 'approval_probe_mcp_probe',
  tool_call_id: 'call-1',
  allowed_decisions: ['approve', 'reject', 'edit', 'respond'],
  allow_always: true,
  ...over,
});

const nativeCard = (
  requests: Agents.ToolApprovalRequest[] = [request()],
  configs: Agents.ToolReviewConfig[] = [config()],
): CardPayload =>
  cardFromToolApproval(
    { type: 'tool_approval', action_requests: requests, review_configs: configs },
    'act-1',
  ) as CardPayload;

const headPermission = (over: Partial<LetibotHeadCard> = {}): LetibotHeadCard => ({
  req_id: 'perm-1',
  kind: 'permission',
  title: 'bash wants to run',
  body: 'git push origin main',
  choices: [
    { index: 1, label: 'Yes' },
    { index: 2, label: 'Yes, and always allow', kind: 'allow_always', rule: 'bash:git push *' },
    { index: 3, label: 'No' },
  ],
  free_reply: true,
  created_ms: 1,
  ...over,
});

const nativeEntry = (card: CardPayload): DockCard => ({
  card,
  ref: {
    source: 'native-approval',
    actionId: 'act-1',
    conversationId: 'c-1',
    toolCallIds: (card.calls ?? []).map((call) => call.id),
  },
});

const remoteEntry = (card: CardPayload): DockCard => ({
  card,
  ref: { source: 'letibot', reqId: card.decision.id, endpoint: 'letibot', model: 's@h' },
});

function pinned(card: CardPayload) {
  const onResolve = jest.fn();
  render(<CardView placement="pinned" card={card} onResolve={onResolve} />);
  return onResolve;
}

beforeEach(() => {
  mockAnswer.mockReset();
  mockSecret.mockReset();
  mockSubmitToolApproval.mockReset();
  mockSetDecision.mockReset();
});

describe('the approval card, native', () => {
  test('approve, always allow and reject send at once; respond is the reply field', () => {
    const onResolve = pinned(nativeCard());
    expect(screen.getByTestId('card-title')).toHaveTextContent('Push the branch');
    expect(screen.getByTestId('card-body')).toHaveTextContent('git push origin main');
    expect(
      ['card-choice-1', 'card-choice-2', 'card-choice-3', 'card-choice-4'].map(
        (id) => screen.getByTestId(id).textContent,
      ),
    ).toEqual(['1. Approve', '2. Always allow', '3. Reject', '4. Edit']);
    fireEvent.click(screen.getByTestId('card-choice-2'));
    expect(onResolve).toHaveBeenLastCalledWith({ kind: 'choice', number: 2 });
    fireEvent.change(screen.getByTestId('card-reply-input'), {
      target: { value: 'use the fork' },
    });
    fireEvent.click(screen.getByTestId('card-reply-send'));
    expect(onResolve).toHaveBeenLastCalledWith({ kind: 'reply', text: 'use the fork' });
  });

  test('edit opens the arguments, refuses JSON that is not an object, and sends the edit', () => {
    const onResolve = pinned(nativeCard());
    fireEvent.click(screen.getByTestId('card-choice-4'));
    expect(onResolve).not.toHaveBeenCalled();
    const editor = screen.getByTestId('card-edit-input');
    expect(JSON.parse((editor as HTMLTextAreaElement).value)).toEqual({
      command: 'git push origin main',
    });
    fireEvent.change(editor, { target: { value: '[1]' } });
    expect(screen.getByTestId('card-edit-invalid')).toBeInTheDocument();
    expect(screen.getByTestId('card-edit-send')).toBeDisabled();
    fireEvent.change(editor, { target: { value: '{"command":"git push fork main"}' } });
    fireEvent.click(screen.getByTestId('card-edit-send'));
    expect(onResolve).toHaveBeenCalledWith({
      kind: 'edit',
      args: { command: 'git push fork main' },
    });
  });

  test('a batch is decided call by call and sent once', () => {
    const card = nativeCard(
      [request(), request({ tool_call_id: 'call-2', arguments: { command: 'git tag v1' } })],
      [
        config(),
        config({
          tool_call_id: 'call-2',
          allowed_decisions: ['approve', 'reject'],
          allow_always: false,
        }),
      ],
    );
    const onResolve = pinned(card);
    expect(screen.getByTestId('card-call-position')).toHaveTextContent('Call 1 of 2');
    fireEvent.click(screen.getByTestId('card-choice-1'));
    expect(screen.getByTestId('card-call-position')).toHaveTextContent('Call 2 of 2');
    expect(screen.getByTestId('card-body')).toHaveTextContent('git tag v1');
    expect(screen.getByTestId('card-call-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('card-choice-2'));
    expect(screen.getByTestId('card-choice-2')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('card-call-submit'));
    expect(onResolve).toHaveBeenCalledWith({
      kind: 'decisions',
      decisions: { 'call-1': { decision: 'approve' }, 'call-2': { decision: 'reject' } },
    });
  });

  test('a call that needs a value is the masked value card, and cancel rejects it', () => {
    const card = nativeCard(
      [request({ arguments: { command: 'sudo systemctl restart example' } })],
      [config({ value_entry: { masked: true } })],
    );
    const onResolve = pinned(card);
    expect(screen.getByTestId('card-panel')).toHaveAttribute('data-card-kind', 'value');
    const field = screen.getByTestId('card-value-input');
    expect(field).toHaveAttribute('type', 'password');
    expect(screen.queryByTestId('card-options')).toBeNull();
    fireEvent.change(field, { target: { value: SENTINEL } });
    fireEvent.click(screen.getByTestId('card-value-send'));
    expect(onResolve).toHaveBeenLastCalledWith({ kind: 'value', value: SENTINEL });
    fireEvent.click(screen.getByTestId('card-value-cancel'));
    expect(onResolve).toHaveBeenLastCalledWith({ kind: 'refuse' });
  });
});

describe('the approval card, remote', () => {
  test('the always-allow rung opens its rule; an edited rule is sent as the pattern', () => {
    const onResolve = pinned(cardFromLetibotHeadCard(headPermission()));
    fireEvent.click(screen.getByTestId('card-choice-2'));
    expect(onResolve).not.toHaveBeenCalled();
    const rule = screen.getByTestId('card-rule-input');
    expect(rule).toHaveValue('bash:git push *');
    fireEvent.click(screen.getByTestId('card-rule-send'));
    expect(onResolve).toHaveBeenLastCalledWith({ kind: 'choice', number: 2 });
    /* The rule editor replaces the numbered row until it is cancelled. */
    expect(screen.queryByTestId('card-options')).toBeNull();
    fireEvent.change(screen.getByTestId('card-rule-input'), {
      target: { value: 'bash:git push origin *' },
    });
    fireEvent.click(screen.getByTestId('card-rule-send'));
    expect(onResolve).toHaveBeenLastCalledWith({
      kind: 'choice',
      number: 2,
      pattern: 'bash:git push origin *',
    });
  });

  test('yes and no send at once, and the reply field answers in words', () => {
    const onResolve = pinned(cardFromLetibotHeadCard(headPermission()));
    fireEvent.click(screen.getByTestId('card-choice-3'));
    expect(onResolve).toHaveBeenLastCalledWith({ kind: 'choice', number: 3 });
    fireEvent.change(screen.getByTestId('card-reply-input'), { target: { value: 'not yet' } });
    fireEvent.click(screen.getByTestId('card-reply-send'));
    expect(onResolve).toHaveBeenLastCalledWith({ kind: 'reply', text: 'not yet' });
  });
});

describe('what each answer decides for a native approval', () => {
  const card = nativeCard();
  const ids = ['call-1'];
  const cases: [CardResolution, Agents.ToolApprovalWireResolution][] = [
    [
      { kind: 'choice', number: 1 },
      { tool_call_id: 'call-1', decision: 'approve' },
    ],
    [
      { kind: 'choice', number: 2 },
      { tool_call_id: 'call-1', decision: 'approve', scope: 'session' },
    ],
    [
      { kind: 'choice', number: 3 },
      { tool_call_id: 'call-1', decision: 'reject' },
    ],
    [{ kind: 'refuse' }, { tool_call_id: 'call-1', decision: 'reject' }],
    [
      { kind: 'reply', text: ' use the fork ' },
      { tool_call_id: 'call-1', decision: 'respond', responseText: 'use the fork' },
    ],
    [
      { kind: 'edit', args: { command: 'ls' } },
      { tool_call_id: 'call-1', decision: 'edit', editedArguments: { command: 'ls' } },
    ],
    [
      { kind: 'value', value: SENTINEL },
      { tool_call_id: 'call-1', decision: 'value', value: SENTINEL },
    ],
  ];
  test.each(cases)('%j', (resolution, wire) => {
    expect(approvalDecisions(card, ids, resolution)).toEqual([wire]);
  });

  test('a one-decision answer covers every call; a batch names each call', () => {
    expect(approvalDecisions(card, ['a', 'b'], { kind: 'choice', number: 1 })).toEqual([
      { tool_call_id: 'a', decision: 'approve' },
      { tool_call_id: 'b', decision: 'approve' },
    ]);
    expect(
      approvalDecisions(card, ['a', 'b'], {
        kind: 'decisions',
        decisions: { a: { decision: 'approve_always' }, b: { decision: 'respond', text: 'no' } },
      }),
    ).toEqual([
      { tool_call_id: 'a', decision: 'approve', scope: 'session' },
      { tool_call_id: 'b', decision: 'respond', responseText: 'no' },
    ]);
    expect(
      approvalDecisions(card, ['a', 'b'], {
        kind: 'decisions',
        decisions: { a: { decision: 'approve' } },
      }),
    ).toBeNull();
    expect(approvalDecisions(card, ['a', 'b'], { kind: 'value', value: SENTINEL })).toBeNull();
    expect(approvalDecisions(card, ['a'], { kind: 'choice', number: 4 })).toBeNull();
  });
});

describe('sending an answer', () => {
  function setup() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => useAnswerDecision({ endpoint: 'letibot', model: 's@h', conversationId: 'c-1' }),
      { wrapper },
    );
    return { answer: result.current, client };
  }

  test('a native value leaves in the resume request only: no context, no cache', async () => {
    let sent: unknown = null;
    mockSubmitToolApproval.mockImplementationOnce(
      (_actionId: string, opts: { decisions: unknown; onSuccess: () => void }) => {
        sent = JSON.parse(JSON.stringify(opts.decisions));
        opts.onSuccess();
        return true;
      },
    );
    const { answer, client } = setup();
    const card = nativeCard([request()], [config({ value_entry: { masked: true } })]);
    await expect(answer(nativeEntry(card), { kind: 'value', value: SENTINEL })).resolves.toEqual({
      ok: true,
    });
    expect(sent).toEqual([{ tool_call_id: 'call-1', decision: 'value', value: SENTINEL }]);
    expect(mockSetDecision).not.toHaveBeenCalled();
    const cached = JSON.stringify([
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state),
      client
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state),
    ]);
    expect(cached).not.toContain(SENTINEL);
  });

  test('a remote always-allow answer carries its edited rule as the pattern', async () => {
    mockAnswer.mockResolvedValue({ answered: true });
    const { answer } = setup();
    const entry = remoteEntry(cardFromLetibotHeadCard(headPermission()));
    await answer(entry, { kind: 'choice', number: 2, pattern: 'bash:git push origin *' });
    expect(mockAnswer).toHaveBeenCalledWith({
      endpoint: 'letibot',
      model: 's@h',
      req_id: 'perm-1',
      conversation_id: 'c-1',
      choice: 2,
      pattern: 'bash:git push origin *',
    });
  });

  test('an edit or a batch is not something a remote card can take', async () => {
    const { answer } = setup();
    const entry = remoteEntry(cardFromLetibotHeadCard(headPermission()));
    await expect(answer(entry, { kind: 'edit', args: {} })).resolves.toMatchObject({ ok: false });
    expect(mockAnswer).not.toHaveBeenCalled();
  });
});
