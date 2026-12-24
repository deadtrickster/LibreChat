import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  cardFromAskUserQuestion,
  cardFromLetibotContract,
  cardFromToolApproval,
} from 'librechat-data-provider';
import type { Agents, CardPayload, LetibotCardContract } from 'librechat-data-provider';
import { CardView } from '../CardView';

const QUESTION: LetibotCardContract = {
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

const questionCard = (over: Partial<LetibotCardContract> = {}, reqId = ''): CardPayload =>
  cardFromLetibotContract({ ...QUESTION, ...over }, { reqId });

describe('the card line in a message', () => {
  test('an open card is its question cut to one line, with an open chip and a button to pin it', () => {
    const onOpen = jest.fn();
    render(<CardView placement="inline" card={questionCard()} onOpen={onOpen} />);
    const line = screen.getByTestId('card');
    expect(line).toHaveAttribute('data-card-kind', 'question');
    expect(line).toHaveAttribute('data-settled', 'false');
    expect(screen.getByTestId('card-text')).toHaveTextContent(
      'which database should the migration target?',
    );
    expect(screen.getByTestId('card-state')).toHaveAttribute('data-state', 'open');
    // No options, no reason, no card box: one line that opens the dock.
    expect(screen.queryByTestId('card-options')).toBeNull();
    expect(screen.queryByText('the schema depends on it')).toBeNull();
    expect(screen.queryByText('postgres')).toBeNull();
    expect(line.className).not.toMatch(/\bborder(-\w+)?\b/);
    fireEvent.click(line);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  test('a card with no question of its own shows its title', () => {
    render(<CardView placement="inline" card={questionCard({ body: '' })} onOpen={jest.fn()} />);
    expect(screen.getByTestId('card-text')).toHaveTextContent('The session asks a question');
  });

  test('a card answered in this chat shows the choice and takes no action', () => {
    render(
      <CardView
        placement="inline"
        card={questionCard({ settled: true, note: 'answered in this chat', answer: 'postgres' })}
        onOpen={jest.fn()}
      />,
    );
    expect(screen.getByTestId('card')).toHaveAttribute('data-settled', 'true');
    const chip = screen.getByTestId('card-state');
    expect(chip).toHaveAttribute('data-state', 'answered');
    expect(chip).toHaveTextContent('answered: postgres');
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a card settled elsewhere reads answered, with its note as the tooltip', () => {
    render(
      <CardView
        placement="inline"
        card={questionCard({ settled: true, note: 'answered in a terminal head' })}
      />,
    );
    const chip = screen.getByTestId('card-state');
    expect(chip).toHaveAttribute('data-state', 'answered');
    expect(chip).toHaveTextContent(/^answered$/);
    expect(screen.getByTestId('card')).toHaveAttribute(
      'title',
      expect.stringContaining('answered in a terminal head'),
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a card named by req_id carries it; one with no req_id names itself by its text', () => {
    const { unmount } = render(
      <CardView placement="inline" card={questionCard({}, 'q-s-1-abc')} onOpen={jest.fn()} />,
    );
    expect(screen.getByTestId('card')).toHaveAttribute('data-req-id', 'q-s-1-abc');
    unmount();
    render(<CardView placement="inline" card={questionCard()} onOpen={jest.fn()} />);
    expect(screen.getByTestId('card')).not.toHaveAttribute('data-req-id');
  });

  test('a line still streaming is the same line, not yet a card the dock holds', () => {
    render(
      <CardView
        placement="inline"
        card={{ ...questionCard(), decision: { ...questionCard().decision, status: 'streaming' } }}
        streaming
        onOpen={jest.fn()}
      />,
    );
    const line = screen.getByTestId('card');
    expect(line).toHaveAttribute('data-streaming', 'true');
    expect(screen.getByTestId('card-text')).toHaveTextContent(
      'which database should the migration target?',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the pinned card', () => {
  test('a question card pins only its question, options and a reply field', () => {
    render(<CardView placement="pinned" card={questionCard()} onResolve={jest.fn()} />);
    expect(screen.getByTestId('card-panel')).toHaveAttribute('data-card-kind', 'question');
    expect(screen.getByTestId('card-title')).toHaveTextContent(
      'which database should the migration target?',
    );
    expect(screen.queryByText('The session asks a question')).toBeNull();
    expect(screen.queryByTestId('card-body')).toBeNull();
    expect(screen.queryByTestId('card-because')).toBeNull();
    expect(screen.getByTestId('card-choice-1')).toHaveTextContent('postgres');
    expect(screen.getByTestId('card-choice-2')).toHaveTextContent('sqlite');
    expect(screen.getByTestId('card-reply-input')).toBeInTheDocument();
  });

  test('a choice sends its number and a typed reply sends its text', () => {
    const onResolve = jest.fn();
    render(<CardView placement="pinned" card={questionCard()} onResolve={onResolve} />);
    fireEvent.click(screen.getByTestId('card-choice-2'));
    expect(onResolve).toHaveBeenLastCalledWith({ kind: 'choice', number: 2 });

    const input = screen.getByTestId('card-reply-input');
    fireEvent.change(input, { target: { value: 'use sqlite please' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onResolve).toHaveBeenLastCalledWith({ kind: 'reply', text: 'use sqlite please' });
  });

  test('a masked value is a password field, toggles, is sent once and is kept nowhere', async () => {
    const onResolve = jest.fn().mockResolvedValue({ ok: true });
    const store = new Map<string, string>();
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation((key, value) => {
      store.set(key, value);
    });
    render(
      <CardView
        placement="pinned"
        card={{
          ...questionCard({ body: 'sudo needs the password', target: 'cmd' }),
          kind: 'value',
          variant: 'sudo',
          masked: true,
          reply: false,
          options: [],
        }}
        onResolve={onResolve}
      />,
    );
    const input = screen.getByTestId('card-value-input') as HTMLInputElement;
    expect(input).toHaveAttribute('type', 'password');
    expect(input).toHaveAttribute('autocomplete', 'new-password');
    fireEvent.click(screen.getByTestId('card-value-toggle'));
    expect(input).toHaveAttribute('type', 'text');
    fireEvent.change(input, { target: { value: 'hunter2' } });
    fireEvent.click(screen.getByTestId('card-value-send'));
    expect(onResolve).toHaveBeenCalledWith({ kind: 'value', value: 'hunter2' });
    await waitFor(() => expect(input.value).toBe(''));
    expect(JSON.stringify([...store])).not.toContain('hunter2');
    expect(document.body.innerHTML).not.toContain('hunter2');
    jest.restoreAllMocks();
  });

  test('a batch question steps through its questions and submits every answer at once', () => {
    const onResolve = jest.fn();
    const card = cardFromAskUserQuestion({
      actionId: 'a-1',
      question: {
        question: 'Which database?',
        options: [{ label: 'postgres', value: 'postgres' }],
      },
      questions: [
        {
          id: 'q-1',
          header: 'Database',
          question: 'Which database?',
          options: [
            { label: 'postgres', value: 'postgres' },
            { label: 'sqlite', value: 'sqlite' },
          ],
        },
        { id: 'q-2', header: 'Port', question: 'Which port?', options: [] },
      ],
    });
    render(<CardView placement="pinned" card={card} onResolve={onResolve} />);
    expect(screen.getByTestId('card-title')).toHaveTextContent('Which database?');
    expect(screen.queryByText('Database')).toBeNull();
    expect(screen.getByTestId('card-question-position')).toHaveTextContent('1 of 2');
    fireEvent.click(screen.getByTestId('card-choice-2'));
    fireEvent.click(screen.getByTestId('card-question-next'));
    expect(screen.getByTestId('card-title')).toHaveTextContent('Which port?');
    expect(screen.getByTestId('card-question-position')).toHaveTextContent('2 of 2');
    expect(screen.getByTestId('card-question-submit')).toHaveTextContent('Submit');
    fireEvent.change(screen.getByTestId('card-reply-input'), { target: { value: '5432' } });
    fireEvent.click(screen.getByTestId('card-question-submit'));
    expect(onResolve).toHaveBeenCalledWith({
      kind: 'answers',
      answers: { 'q-1': 'sqlite', 'q-2': '5432' },
    });
  });

  test('one checkable question has no counter and no Next, and its button is Reply', () => {
    const onResolve = jest.fn();
    const card = cardFromAskUserQuestion({
      actionId: 'a-9',
      question: { question: 'Which tools?' },
      questions: [
        {
          id: 'q-1',
          header: 'Intent',
          question: 'Which tools?',
          multiSelect: true,
          options: [
            { label: 'grep', value: 'grep' },
            { label: 'sed', value: 'sed' },
          ],
        },
      ],
    });
    render(<CardView placement="pinned" card={card} onResolve={onResolve} />);
    expect(screen.getByTestId('card-title')).toHaveTextContent('Which tools?');
    expect(screen.queryByText('Intent')).toBeNull();
    expect(screen.queryByTestId('card-question-position')).toBeNull();
    expect(screen.queryByTestId('card-question-next')).toBeNull();
    expect(screen.getByTestId('card-reply-input')).toHaveAttribute(
      'placeholder',
      'Type your answer…',
    );
    fireEvent.click(screen.getByTestId('card-choice-1'));
    const send = screen.getByTestId('card-question-submit');
    expect(send).toHaveTextContent('Reply');
    fireEvent.click(send);
    expect(onResolve).toHaveBeenCalledWith({ kind: 'answers', answers: { 'q-1': 'grep' } });
  });

  test('skipping a batch declines every question at once', () => {
    const onResolve = jest.fn();
    const card = cardFromAskUserQuestion({
      actionId: 'a-2',
      question: { question: 'Which database?' },
      questions: [
        { id: 'q-1', header: 'Database', question: 'Which database?', options: [] },
        { id: 'q-2', header: 'Port', question: 'Which port?', options: [] },
      ],
    });
    render(<CardView placement="pinned" card={card} onResolve={onResolve} />);
    fireEvent.click(screen.getByTestId('card-question-skip'));
    expect(onResolve).toHaveBeenCalledWith({
      kind: 'answers',
      answers: {
        'q-1': 'The user chose not to answer this question.',
        'q-2': 'The user chose not to answer this question.',
      },
    });
  });

  test('a checkable batch collects several picks and joins them', () => {
    const onResolve = jest.fn();
    const card = cardFromAskUserQuestion({
      actionId: 'a-3',
      question: { question: 'Which tools?' },
      questions: [
        {
          id: 'q-1',
          question: 'Which tools?',
          multiSelect: true,
          options: [
            { label: 'read', value: 'read' },
            { label: 'write', value: 'write' },
          ],
        },
      ],
    });
    render(<CardView placement="pinned" card={card} onResolve={onResolve} />);
    fireEvent.click(screen.getByTestId('card-choice-1'));
    fireEvent.click(screen.getByTestId('card-choice-2'));
    fireEvent.click(screen.getByTestId('card-question-submit'));
    expect(onResolve).toHaveBeenCalledWith({
      kind: 'answers',
      answers: { 'q-1': 'read, write' },
    });
  });

  test('an approval card offers every decision its call allows, in their own words', () => {
    const onResolve = jest.fn();
    const payload: Agents.ToolApprovalInterruptPayload = {
      type: 'tool_approval',
      action_requests: [
        {
          name: 'write_file',
          arguments: { path: 'out.txt' },
          tool_call_id: 'call-1',
          description: 'wants to write out.txt',
        },
      ],
      review_configs: [
        {
          action_name: 'write_file',
          tool_call_id: 'call-1',
          allowed_decisions: ['approve', 'edit', 'reject'],
        },
      ],
    };
    const card = cardFromToolApproval(payload, 'a-4');
    render(<CardView placement="pinned" card={card as CardPayload} onResolve={onResolve} />);
    expect(screen.getByTestId('card-panel')).toHaveAttribute('data-card-kind', 'permission');
    expect(screen.getByTestId('card-title')).toHaveTextContent('wants to write out.txt');
    expect(screen.getByTestId('card-body')).toHaveTextContent('out.txt');
    expect(screen.getByTestId('card-target')).toHaveTextContent('write_file');
    expect(screen.getByTestId('card-choice-1')).toHaveTextContent('Approve');
    expect(screen.getByTestId('card-choice-2')).toHaveTextContent('Reject');
    expect(screen.getByTestId('card-choice-3')).toHaveTextContent('Edit');
    expect(screen.queryByTestId('card-reply-input')).toBeNull();
    fireEvent.click(screen.getByTestId('card-choice-1'));
    expect(onResolve).toHaveBeenCalledWith({ kind: 'choice', number: 1 });
  });

  test('a settled or busy card takes no answer', () => {
    const onResolve = jest.fn();
    const { unmount } = render(
      <CardView
        placement="pinned"
        card={{ ...questionCard(), decision: { id: 'r-1', status: 'answered', answer: 'x' } }}
        onResolve={onResolve}
      />,
    );
    expect(screen.getByTestId('card-choice-1')).toBeDisabled();
    unmount();
    render(<CardView placement="pinned" card={questionCard()} busy onResolve={onResolve} />);
    expect(screen.getByTestId('card-choice-1')).toBeDisabled();
    fireEvent.click(screen.getByTestId('card-choice-1'));
    expect(onResolve).not.toHaveBeenCalled();
  });

  test('a failed answer shows its reason under the card', () => {
    render(
      <CardView
        placement="pinned"
        card={questionCard()}
        error="This request is no longer waiting"
        onResolve={jest.fn()}
      />,
    );
    expect(screen.getByTestId('card-error')).toHaveTextContent('This request is no longer waiting');
  });
});

describe('the pinned card keeps what was typed until the answer lands', () => {
  const approval = (
    calls: Array<{ id: string; path: string }>,
    allowed: Agents.ToolApprovalDecisionType[] = ['approve', 'reject', 'edit', 'respond'],
  ): CardPayload =>
    cardFromToolApproval(
      {
        type: 'tool_approval',
        action_requests: calls.map((call) => ({
          name: 'write_file',
          arguments: { path: call.path },
          tool_call_id: call.id,
        })),
        review_configs: calls.map((call) => ({
          action_name: 'write_file',
          tool_call_id: call.id,
          allowed_decisions: allowed,
        })),
      },
      'a-keep',
    ) as CardPayload;

  test('a failed reply keeps the typed text; an accepted one clears it', async () => {
    const onResolve = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'temporary failure' })
      .mockResolvedValueOnce({ ok: true });
    render(<CardView placement="pinned" card={questionCard()} onResolve={onResolve} />);
    const field = screen.getByTestId('card-reply-input');
    fireEvent.change(field, { target: { value: 'mariadb' } });
    fireEvent.click(screen.getByTestId('card-reply-send'));
    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(field).toHaveValue('mariadb');
    expect(screen.getByTestId('card-reply-send')).toBeEnabled();

    fireEvent.click(screen.getByTestId('card-reply-send'));
    await waitFor(() => expect(field).toHaveValue(''));
    expect(onResolve).toHaveBeenLastCalledWith({ kind: 'reply', text: 'mariadb' });
  });

  test('a rejected send keeps the typed text too', async () => {
    const onResolve = jest.fn().mockRejectedValueOnce(new Error('network'));
    render(<CardView placement="pinned" card={questionCard()} onResolve={onResolve} />);
    const field = screen.getByTestId('card-reply-input');
    fireEvent.change(field, { target: { value: 'mariadb' } });
    fireEvent.click(screen.getByTestId('card-reply-send'));
    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(field).toHaveValue('mariadb');
  });

  test('a failed edit keeps the argument editor open with what was typed', async () => {
    const onResolve = jest.fn().mockResolvedValueOnce({ ok: false, error: 'temporary failure' });
    render(
      <CardView
        placement="pinned"
        card={approval([{ id: 'c-1', path: 'out.txt' }])}
        onResolve={onResolve}
      />,
    );
    fireEvent.click(screen.getByTestId('card-choice-3'));
    fireEvent.change(screen.getByTestId('card-edit-input'), {
      target: { value: '{"path":"edited.txt"}' },
    });
    fireEvent.click(screen.getByTestId('card-edit-send'));
    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(screen.getByTestId('card-edit-input')).toHaveValue('{"path":"edited.txt"}');
  });

  test('invalid arguments are the editor’s description and draw its border destructive', () => {
    render(
      <CardView
        placement="pinned"
        card={approval([{ id: 'c-1', path: 'out.txt' }])}
        onResolve={jest.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('card-choice-3'));
    const editor = screen.getByTestId('card-edit-input');
    expect(editor).toHaveAttribute('aria-invalid', 'false');
    expect(editor).not.toHaveAttribute('aria-describedby');
    expect(editor.className).not.toMatch(/border-border-destructive/);

    fireEvent.change(editor, { target: { value: '{' } });
    expect(editor).toHaveAttribute('aria-invalid', 'true');
    expect(editor).toHaveAccessibleDescription('Invalid JSON');
    expect(editor.className).toMatch(/border-border-destructive/);
    expect(editor.className).not.toMatch(/border-border-medium/);
    expect(screen.getByTestId('card-edit-invalid')).toHaveAttribute(
      'id',
      editor.getAttribute('aria-describedby'),
    );
    expect(screen.getByTestId('card-edit-send')).toBeDisabled();

    fireEvent.change(editor, { target: { value: '{"path":"ok.txt"}' } });
    expect(editor).toHaveAttribute('aria-invalid', 'false');
    expect(editor).not.toHaveAttribute('aria-describedby');
    expect(editor.className).not.toMatch(/border-border-destructive/);
  });

  test('an expired card locks every decision and offers Refresh beside the error', () => {
    const onRefresh = jest.fn();
    render(
      <CardView
        placement="pinned"
        card={approval([{ id: 'c-1', path: 'out.txt' }])}
        busy
        expired
        error="This request expired or was already handled."
        onRefresh={onRefresh}
        onResolve={jest.fn()}
      />,
    );
    expect(screen.getByTestId('card-error')).toHaveTextContent(
      'This request expired or was already handled.',
    );
    for (const id of ['card-choice-1', 'card-choice-2', 'card-choice-3']) {
      expect(screen.getByTestId(id)).toBeDisabled();
    }
    expect(screen.getByTestId('card-reply-input')).toBeDisabled();
    const refresh = screen.getByTestId('card-refresh');
    expect(refresh).toBeEnabled();
    fireEvent.click(refresh);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('an ordinary error offers no Refresh', () => {
    render(
      <CardView
        placement="pinned"
        card={questionCard()}
        error="head is down"
        onRefresh={jest.fn()}
        onResolve={jest.fn()}
      />,
    );
    expect(screen.getByTestId('card-error')).toHaveTextContent('head is down');
    expect(screen.queryByTestId('card-refresh')).toBeNull();
  });

  test('a batch starts from the draft above it and reports each decision back', () => {
    const card = approval([
      { id: 'c-1', path: 'a.txt' },
      { id: 'c-2', path: 'b.txt' },
    ]);
    const onCallDraft = jest.fn();
    render(
      <CardView
        placement="pinned"
        card={card}
        callDraft={{ step: 1, decisions: { 'c-1': { decision: 'approve' } } }}
        onCallDraft={onCallDraft}
        onResolve={jest.fn()}
      />,
    );
    expect(screen.getByTestId('card-call-position')).toHaveTextContent('Call 2 of 2');
    fireEvent.click(screen.getByTestId('card-choice-2'));
    expect(onCallDraft).toHaveBeenLastCalledWith({
      step: 1,
      decisions: { 'c-1': { decision: 'approve' }, 'c-2': { decision: 'reject' } },
    });
    fireEvent.click(screen.getByTestId('card-call-back'));
    expect(screen.getByTestId('card-choice-1')).toHaveAttribute('aria-pressed', 'true');
    expect(onCallDraft).toHaveBeenLastCalledWith(expect.objectContaining({ step: 0 }));
  });

  test('a typed value never reaches the draft above the card', () => {
    const card = cardFromToolApproval(
      {
        type: 'tool_approval',
        action_requests: [
          { name: 'write_file', arguments: { path: 'a.txt' }, tool_call_id: 'c-1' },
          { name: 'sudo', arguments: { cmd: 'ls' }, tool_call_id: 'c-2' },
        ],
        review_configs: [
          { action_name: 'write_file', tool_call_id: 'c-1', allowed_decisions: ['approve'] },
          {
            action_name: 'sudo',
            tool_call_id: 'c-2',
            allowed_decisions: ['approve', 'reject'],
            value_entry: { masked: true },
          },
        ],
      } as Agents.ToolApprovalInterruptPayload,
      'a-value',
    ) as CardPayload;
    const onCallDraft = jest.fn();
    render(
      <CardView placement="pinned" card={card} onCallDraft={onCallDraft} onResolve={jest.fn()} />,
    );
    fireEvent.click(screen.getByTestId('card-choice-1'));
    fireEvent.change(screen.getByTestId('card-value-input'), { target: { value: 'hunter2' } });
    expect(JSON.stringify(onCallDraft.mock.calls)).not.toContain('hunter2');
    expect(onCallDraft).toHaveBeenLastCalledWith({
      step: 1,
      decisions: { 'c-1': { decision: 'approve' } },
    });
  });
});
