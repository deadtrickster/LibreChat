import React from 'react';
import { createStore, Provider } from 'jotai';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MessageContext, pendingProposalEditsByConvoId } from '@librechat/chat/react';
import { QueryKeys } from 'librechat-data-provider';
import ProposalCard from '../ProposalCard';

const mockMutate = jest.fn();

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, unknown>) =>
    key === 'com_ui_proposal_version' ? `v${values?.[0]}` : key,
}));

jest.mock('~/data-provider/Messages/mutations', () => ({
  useSaveProposal: () => ({ mutate: mockMutate }),
}));

jest.mock('copy-to-clipboard', () => jest.fn());

const V1 = 'Fix the login redirect\n\nThe callback dropped the return path.';
const V2 = 'Keep the return path through login\n\nThe callback dropped the return path.';

let seq = 0;

function setup(
  options: { meta?: string; context?: Record<string, unknown>; messages?: unknown[] } = {},
) {
  seq += 1;
  const messageId = `m${seq}`;
  const store = createStore();
  const queryClient = new QueryClient();
  if (options.messages) {
    queryClient.setQueryData(
      [QueryKeys.messages, 'c1'],
      options.messages.map((m) => ({ ...(m as object), messageId })),
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <Provider store={store}>
        <MessageContext.Provider
          value={
            {
              messageId,
              conversationId: 'c1',
              isExpanded: true,
              ...options.context,
            } as never
          }
        >
          <ProposalCard text={`${V1}\n`} meta={options.meta ?? 'kind=commit id=p1'} />
        </MessageContext.Provider>
      </Provider>
    </QueryClientProvider>,
  );
  const pending = () => store.get(pendingProposalEditsByConvoId('c1'));
  return { pending, messageId };
}

function edit(text: string) {
  fireEvent.click(screen.getByTestId('proposal-edit'));
  fireEvent.change(screen.getByTestId('proposal-editor'), { target: { value: text } });
}

beforeEach(() => mockMutate.mockClear());

describe('ProposalCard (S7)', () => {
  it('shows the model text as v1 with its kind', () => {
    setup();
    const card = screen.getByTestId('proposal-card');
    expect(card).toHaveAttribute('data-kind', 'commit');
    expect(card).toHaveAttribute('data-version', '1');
    expect(screen.getByTestId('proposal-body')).toHaveTextContent('Fix the login redirect');
    expect(card).toHaveTextContent('com_ui_proposal_commit');
  });

  it('Done sends the edit with its diff and final text, and stores v2', () => {
    const { pending, messageId } = setup();
    edit(V2);
    fireEvent.click(screen.getByTestId('proposal-done'));
    const [staged] = pending();
    expect(staged.send).toBe(true);
    expect(staged.label).toBe('edited proposal p1 (commit) v1 -> v2');
    expect(staged.text).toContain('-Fix the login redirect\n+Keep the return path through login');
    expect(staged.text).toContain(`final text:\n\`\`\`text\n${V2}\n\`\`\``);
    expect(mockMutate).toHaveBeenCalledWith({
      conversationId: 'c1',
      messageId,
      id: 'p1',
      kind: 'commit',
      version: 2,
      text: V2,
    });
    expect(screen.getByTestId('proposal-card')).toHaveAttribute('data-version', '2');
    expect(screen.getByTestId('proposal-body')).toHaveTextContent('Keep the return path');
  });

  it('Done with no change sends "accepted unchanged" and stores nothing', () => {
    const { pending } = setup();
    fireEvent.click(screen.getByTestId('proposal-edit'));
    fireEvent.click(screen.getByTestId('proposal-done'));
    expect(pending().map((p) => p.text)).toEqual(['accepted proposal p1 (commit) v1 unchanged']);
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it('Cancel drops the edit and sends nothing', () => {
    const { pending } = setup();
    edit('something else');
    fireEvent.click(screen.getByTestId('proposal-cancel'));
    expect(pending()).toEqual([]);
    expect(mockMutate).not.toHaveBeenCalled();
    expect(screen.getByTestId('proposal-body')).toHaveTextContent('Fix the login redirect');
  });

  it('Ctrl+Enter is Done and Escape is Cancel', () => {
    const { pending } = setup();
    edit(V2);
    fireEvent.keyDown(screen.getByTestId('proposal-editor'), { key: 'Escape' });
    expect(pending()).toEqual([]);
    edit(V2);
    fireEvent.keyDown(screen.getByTestId('proposal-editor'), { key: 'Enter', ctrlKey: true });
    expect(pending()).toHaveLength(1);
  });

  it('editing again makes v3, and restoring v1 makes v4 (S12)', () => {
    const { pending } = setup();
    edit(V2);
    fireEvent.click(screen.getByTestId('proposal-done'));
    edit(`${V2}\n\nRefs: #12`);
    fireEvent.click(screen.getByTestId('proposal-done'));
    expect(pending()[1].label).toBe('edited proposal p1 (commit) v2 -> v3');
    expect(screen.getByTestId('proposal-version')).toHaveTextContent('v3');

    fireEvent.click(screen.getByTestId('proposal-older'));
    fireEvent.click(screen.getByTestId('proposal-older'));
    expect(screen.getByTestId('proposal-version')).toHaveTextContent('v1');
    expect(screen.queryByTestId('proposal-edit')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('proposal-restore'));

    expect(pending()[2].label).toBe('restored proposal p1 (commit) to v1 as v4');
    expect(mockMutate).toHaveBeenLastCalledWith(expect.objectContaining({ version: 4, text: V1 }));
    expect(screen.getByTestId('proposal-card')).toHaveAttribute('data-version', '4');
  });

  it('opens at the version the message stored', () => {
    setup({ messages: [{ metadata: { proposals: { p1: { kind: 'commit', versions: [V2] } } } }] });
    expect(screen.getByTestId('proposal-card')).toHaveAttribute('data-version', '2');
    expect(screen.getByTestId('proposal-body')).toHaveTextContent('Keep the return path');
  });

  it('offers no editing while the message is still streaming', () => {
    setup({ context: { isSubmitting: true, isLatestMessage: true } });
    expect(screen.queryByTestId('proposal-edit')).not.toBeInTheDocument();
    expect(screen.getByTestId('proposal-copy')).toBeInTheDocument();
  });

  it('lays prose out wrapped and config unwrapped', () => {
    setup({ meta: 'kind=reply id=r1 title="To Sam"' });
    expect(screen.getByTestId('proposal-body').className).toContain('whitespace-pre-wrap');
    expect(screen.getByTestId('proposal-body').className).toContain('font-sans');
    expect(screen.getByTestId('proposal-card')).toHaveTextContent('To Sam');
  });
});
