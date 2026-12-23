import {
  approvalToolCallIds,
  boardRowMarker,
  boardSeatLabel,
  cardFromAskUserQuestion,
  cardFromLetibotContract,
  cardFromLetibotHeadCard,
  cardFromPendingAction,
  cardFromToolApproval,
  cardKindOfLetibot,
  cardLineText,
  commonApprovalDecisions,
  isBatchedAsk,
  isLetibotMaskedCard,
  isLetibotValueCard,
  letibotHeadCardTitle,
} from './cards';
import type { Agents } from './types/agents';
import type { LetibotCardContract, LetibotHeadCard } from './letibot';

const contract = (over: Partial<LetibotCardContract> = {}): LetibotCardContract => ({
  version: 1,
  kind: 'question',
  title: 'The session asks a question',
  body: 'Which database?',
  because: 'the schema depends on it',
  target: '',
  options: [
    { number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false },
    { number: 2, label: 'sqlite', option_id: 'sql', kind: 'choice', disabled: false },
  ],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
  answer: '',
  ...over,
});

const headCard = (over: Partial<LetibotHeadCard> = {}): LetibotHeadCard => ({
  req_id: 'req-1',
  kind: 'question',
  title: 'The session asks a question',
  body: 'Which port?',
  choices: [
    { index: 1, label: '5432' },
    { index: 3, label: '7432', kind: 'allow_always', rule: 'port:*' },
  ],
  free_reply: true,
  created_ms: 1,
  ...over,
});

const ask = (over: Partial<Agents.AskUserQuestionRequest> = {}): Agents.AskUserQuestionRequest => ({
  question: 'Which environment?',
  description: 'The deploy target.',
  options: [
    { label: 'Staging', value: 'staging' },
    { label: 'Production', value: 'production' },
  ],
  ...over,
});

const batchItem = (
  id: string,
  question: string,
  over: Partial<Agents.AskUserQuestionBatchItem> = {},
): Agents.AskUserQuestionBatchItem => ({ id, ...ask({ question }), ...over });

describe('a letibot card fence contract', () => {
  it('reads as the shared card, numbered, open and unanswered', () => {
    expect(cardFromLetibotContract(contract())).toEqual({
      kind: 'question',
      variant: 'question',
      title: 'The session asks a question',
      body: 'Which database?',
      because: 'the schema depends on it',
      target: '',
      options: [
        { number: 1, label: 'postgres', optionId: null, kind: 'choice', disabled: false },
        { number: 2, label: 'sqlite', optionId: 'sql', kind: 'choice', disabled: false },
      ],
      optionsNote: '',
      reply: true,
      freeText: true,
      masked: false,
      decision: { id: '', status: 'open', answer: '' },
    });
  });

  it('names the card by the message req id and carries the settled note', () => {
    const card = cardFromLetibotContract(
      contract({ settled: true, answer: 'postgres', note: 'answered in this chat' }),
      { reqId: ' req-e2e-1 ' },
    );
    expect(card.decision).toEqual({
      id: 'req-e2e-1',
      status: 'answered',
      answer: 'postgres',
      note: 'answered in this chat',
    });
  });

  it('keeps a permission card’s disabled rung and note', () => {
    const card = cardFromLetibotContract(
      contract({
        kind: 'permission',
        reply: false,
        free_text: false,
        options_note: '2 adds a rule',
        options: [
          { number: 2, label: 'always', option_id: null, kind: 'allow_always', disabled: true },
        ],
      }),
    );
    expect(card.kind).toBe('permission');
    expect(card.options).toEqual([
      { number: 2, label: 'always', optionId: null, kind: 'allow_always', disabled: true },
    ]);
    expect(card.optionsNote).toBe('2 adds a rule');
    expect(card.reply).toBe(false);
  });
});

describe('a letibot open card from head-api', () => {
  it('carries its choices by head-api index and keeps an allow-always rule as an option id', () => {
    const card = cardFromLetibotHeadCard(headCard());
    expect(card.kind).toBe('question');
    expect(card.variant).toBe('question');
    expect(card.options).toEqual([
      { number: 1, label: '5432', optionId: null, kind: 'choice', disabled: false },
      { number: 3, label: '7432', optionId: 'port:*', kind: 'allow_always', disabled: false },
    ]);
    expect(card.decision).toEqual({ id: 'req-1', status: 'open', answer: '' });
    expect(card.reply).toBe(true);
    expect(card.masked).toBe(false);
  });

  it('reads sudo, secret and text as one value kind, masked unless the head says not to', () => {
    expect(cardKindOfLetibot('sudo')).toBe('value');
    expect(cardKindOfLetibot('secret')).toBe('value');
    expect(cardKindOfLetibot('text')).toBe('value');
    expect(cardKindOfLetibot('permission')).toBe('permission');
    expect(isLetibotValueCard(headCard({ kind: 'sudo' }))).toBe(true);
    expect(isLetibotValueCard(headCard({ kind: 'question' }))).toBe(false);
    expect(cardFromLetibotHeadCard(headCard({ kind: 'sudo' }))).toMatchObject({
      kind: 'value',
      variant: 'sudo',
      masked: true,
    });
    expect(isLetibotMaskedCard(headCard({ kind: 'secret', masked: false }))).toBe(false);
    expect(isLetibotMaskedCard(headCard({ kind: 'text' }))).toBe(false);
    expect(isLetibotMaskedCard(headCard({ kind: 'secret' }))).toBe(true);
  });

  it('names a board question by the seat that asked and keeps its row marker', () => {
    const card = headCard({ owner: 'board', seat: 'ops@box1', board_row: 'release 3' });
    expect(letibotHeadCardTitle(card)).toBe('Board question from ops@box1');
    expect(boardRowMarker(card)).toBe('On the board · release 3');
    expect(boardSeatLabel({ seat: 'x/cc-9' })).toBe('a seat on x');
    expect(boardSeatLabel({})).toBe('a seat');
    expect(boardRowMarker(headCard())).toBe('');
  });
});

describe('a native ask_user_question pause', () => {
  it('reads one question as the card itself, options valued for the resume', () => {
    const card = cardFromAskUserQuestion({ actionId: 'act-1', question: ask() });
    expect(card).toEqual({
      kind: 'question',
      variant: 'ask_user_question',
      title: '',
      body: 'Which environment?',
      because: 'The deploy target.',
      target: '',
      options: [
        { number: 1, label: 'Staging', optionId: 'staging', kind: 'choice', disabled: false },
        { number: 2, label: 'Production', optionId: 'production', kind: 'choice', disabled: false },
      ],
      optionsNote: '',
      reply: true,
      freeText: true,
      masked: false,
      decision: { id: 'act-1', status: 'open', answer: '' },
    });
  });

  it('keeps a batch’s every question so the one card collects every answer', () => {
    const card = cardFromAskUserQuestion({
      actionId: 'act-2',
      question: ask(),
      questions: [
        batchItem('env', 'Which environment?', { header: 'Deploy' }),
        batchItem('when', 'When?', { multiSelect: true, description: 'UTC.' }),
      ],
    });
    expect(card.title).toBe('Deploy');
    expect(card.body).toBe('Which environment?');
    expect(card.questions).toEqual([
      {
        id: 'env',
        header: 'Deploy',
        body: 'Which environment?',
        because: 'The deploy target.',
        options: [
          { number: 1, label: 'Staging', optionId: 'staging', kind: 'choice', disabled: false },
          {
            number: 2,
            label: 'Production',
            optionId: 'production',
            kind: 'choice',
            disabled: false,
          },
        ],
        multiSelect: false,
      },
      {
        id: 'when',
        header: '',
        body: 'When?',
        because: 'UTC.',
        options: [
          { number: 1, label: 'Staging', optionId: 'staging', kind: 'choice', disabled: false },
          {
            number: 2,
            label: 'Production',
            optionId: 'production',
            kind: 'choice',
            disabled: false,
          },
        ],
        multiSelect: true,
      },
    ]);
  });

  it('carries a one-item batch as its one question, keeping the answer key', () => {
    const card = cardFromAskUserQuestion({
      actionId: 'act-3',
      question: ask(),
      questions: [batchItem('env', 'Which environment?')],
    });
    expect(card.body).toBe('Which environment?');
    expect(card.questions).toEqual([
      {
        id: 'env',
        header: '',
        body: 'Which environment?',
        because: 'The deploy target.',
        options: [
          { number: 1, label: 'Staging', optionId: 'staging', kind: 'choice', disabled: false },
          {
            number: 2,
            label: 'Production',
            optionId: 'production',
            kind: 'choice',
            disabled: false,
          },
        ],
        multiSelect: false,
      },
    ]);
  });

  it('moves a model-supplied catch-all option into the reply placeholder', () => {
    const card = cardFromAskUserQuestion({
      actionId: 'act-4',
      question: ask({
        options: [
          { label: 'Staging', value: 'staging' },
          { label: 'Something else', value: 'other' },
        ],
      }),
    });
    expect(card.options.map((option) => option.label)).toEqual(['Staging']);
    expect(card.otherLabel).toBe('Something else');
  });

  it('tells a batched pause from a legacy single-prompt pause', () => {
    const payload = (over: Partial<Agents.AskUserQuestionInterruptPayload>) =>
      ({
        type: 'ask_user_question',
        question: ask(),
        ...over,
      }) as Agents.AskUserQuestionInterruptPayload;
    expect(isBatchedAsk(payload({ questions: [batchItem('a', 'A?')] }))).toBe(true);
    expect(isBatchedAsk(payload({ questions: [] }))).toBe(false);
    expect(isBatchedAsk(payload({}))).toBe(false);
  });
});

describe('a native tool-approval pause', () => {
  const request = (over: Partial<Agents.ToolApprovalRequest> = {}): Agents.ToolApprovalRequest => ({
    name: 'bash_tool',
    arguments: { command: 'ls' },
    tool_call_id: 'tc-1',
    ...over,
  });
  const config = (over: Partial<Agents.ToolReviewConfig> = {}): Agents.ToolReviewConfig => ({
    action_name: 'bash_tool',
    tool_call_id: 'tc-1',
    allowed_decisions: ['approve', 'reject', 'respond', 'edit'],
    ...over,
  });
  const payload = (
    requests: Agents.ToolApprovalRequest[],
    configs: Agents.ToolReviewConfig[],
  ): Agents.ToolApprovalInterruptPayload => ({
    type: 'tool_approval',
    action_requests: requests,
    review_configs: configs,
  });

  it('offers only the decisions every paused call allows, in a stable order', () => {
    const value = payload(
      [request(), request({ tool_call_id: 'tc-2' })],
      [
        config({ allowed_decisions: ['respond', 'approve', 'reject'] }),
        config({ tool_call_id: 'tc-2', allowed_decisions: ['reject', 'approve'] }),
      ],
    );
    expect(commonApprovalDecisions(value)).toEqual(['approve', 'reject']);
    expect(approvalToolCallIds(value)).toEqual(['tc-1', 'tc-2']);
    expect(commonApprovalDecisions(payload([request()], []))).toEqual([]);
  });

  it('reads as one permission card naming the tool, answered by the action id', () => {
    const card = cardFromToolApproval(
      payload([request({ description: 'Run ls in the workspace.' })], [config()]),
      'act-9',
    );
    expect(card).toEqual({
      kind: 'permission',
      variant: 'tool_approval',
      title: '',
      body: 'Run ls in the workspace.',
      because: '',
      target: 'bash_tool',
      options: [
        { number: 1, label: '', optionId: 'approve', kind: 'decision', disabled: false },
        { number: 2, label: '', optionId: 'reject', kind: 'decision', disabled: false },
      ],
      optionsNote: '',
      reply: false,
      freeText: false,
      masked: false,
      decision: { id: 'act-9', status: 'open', answer: '' },
    });
  });

  it('pins no card when no paused call takes approve or reject', () => {
    expect(
      cardFromToolApproval(
        payload([request()], [config({ allowed_decisions: ['respond', 'edit'] })]),
        'act-10',
      ),
    ).toBeNull();
  });
});

describe('a pending action as a card', () => {
  const action = (
    payload: Agents.HumanInterruptPayload,
  ): Pick<Agents.PendingAction, 'actionId' | 'payload'> => ({
    actionId: 'act-1',
    payload,
  });

  it('reads an ask pause and an approval pause, and nothing else', () => {
    expect(
      cardFromPendingAction(action({ type: 'ask_user_question', question: ask() }))?.kind,
    ).toBe('question');
    expect(
      cardFromPendingAction(
        action({
          type: 'tool_approval',
          action_requests: [{ name: 'read_file', arguments: {}, tool_call_id: 'tc-1' }],
          review_configs: [
            { action_name: 'read_file', tool_call_id: 'tc-1', allowed_decisions: ['approve'] },
          ],
        }),
      )?.kind,
    ).toBe('permission');
    expect(
      cardFromPendingAction(action({ type: 'oauth' } as unknown as Agents.HumanInterruptPayload)),
    ).toBeNull();
    expect(cardFromPendingAction(null)).toBeNull();
  });
});

describe('the line a card shows in the transcript', () => {
  it('is its question, else its title, with whitespace flattened', () => {
    const card = cardFromAskUserQuestion({ actionId: 'a', question: ask() });
    expect(cardLineText(card)).toBe('Which environment?');
    expect(cardLineText({ ...card, body: '', title: 'A title' })).toBe('A title');
    expect(cardLineText({ ...card, body: 'one\ntwo', title: '' })).toBe('one two');
  });
});
