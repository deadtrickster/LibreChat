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
  test('a question card pins its title, body, reason, options and a reply field', () => {
    render(<CardView placement="pinned" card={questionCard()} onResolve={jest.fn()} />);
    expect(screen.getByTestId('card-panel')).toHaveAttribute('data-card-kind', 'question');
    expect(screen.getByTestId('card-title')).toHaveTextContent('The session asks a question');
    expect(screen.getByTestId('card-body')).toHaveTextContent(
      'which database should the migration target?',
    );
    expect(screen.getByTestId('card-because')).toHaveTextContent('the schema depends on it');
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
    expect(screen.getByTestId('card-question-header')).toHaveTextContent('Database');
    fireEvent.click(screen.getByTestId('card-choice-2'));
    fireEvent.click(screen.getByTestId('card-question-next'));
    expect(screen.getByTestId('card-body')).toHaveTextContent('Which port?');
    fireEvent.change(screen.getByTestId('card-reply-input'), { target: { value: '5432' } });
    fireEvent.click(screen.getByTestId('card-question-submit'));
    expect(onResolve).toHaveBeenCalledWith({
      kind: 'answers',
      answers: { 'q-1': 'sqlite', 'q-2': '5432' },
    });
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
