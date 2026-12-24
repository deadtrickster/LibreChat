/**
 * The edit side (S1, S9, S12): the hint folded under a sent message, the version strip with
 * Restore, the `also changed` note with Undo, and a landed edit moving the card's cache.
 */
import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryKeys, dataService } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import SentSelection from '../SentSelection';
import VersionStrip from '../VersionStrip';
import SelectionEditEcho, { parseEditResult } from '../SelectionEditEcho';
import { mermaidSelectable } from '../adapters/mermaid';
import { useMermaidVersions } from '../useContentVersions';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: { ...actual.dataService, getSelectionContent: jest.fn() },
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, args?: Record<string, unknown>) =>
    args ? `${key}:${Object.values(args).join(',')}` : key,
}));

jest.mock('~/Providers', () => ({ useMessageContext: () => ({}) }));

const HINT =
  '[selection: the person has 1 node in mermaid "flowchart" (flowchart) selected; call get_selection to read it if the request refers to it]';

describe('the hint under a sent message (S9)', () => {
  it('folds the hint line into a quiet note and keeps the words', () => {
    render(
      <SentSelection
        text={`make it bigger\n\n${HINT}`}
        render={(words) => <p data-testid="words">{words}</p>}
      />,
    );
    expect(screen.getByTestId('words').textContent).toBe('make it bigger');
    expect(screen.getByTestId('sent-selection-hint')).toHaveTextContent(
      'com_ui_selection_hinted:1 node in mermaid "flowchart" (flowchart)',
    );
    expect(screen.queryByTestId('sent-selection')).toBeNull();
  });
});

describe('the version strip (S12)', () => {
  it('steps between versions and offers Restore only on an older one', () => {
    const onStep = jest.fn();
    const onRestore = jest.fn();
    const { rerender } = render(
      <VersionStrip shown={2} current={2} onStep={onStep} onRestore={onRestore} />,
    );
    expect(screen.getByTestId('version-label')).toHaveTextContent('com_ui_proposal_version:2');
    expect(screen.queryByTestId('version-restore')).toBeNull();
    expect(screen.getByTestId('version-newer')).toBeDisabled();
    fireEvent.click(screen.getByTestId('version-older'));
    expect(onStep).toHaveBeenCalledWith(1);
    rerender(<VersionStrip shown={1} current={2} onStep={onStep} onRestore={onRestore} />);
    fireEvent.click(screen.getByTestId('version-restore'));
    expect(onRestore).toHaveBeenCalled();
  });

  it('shows what else the newest edit changed, with Undo, only on the newest version (S1)', () => {
    const onUndo = jest.fn();
    const { rerender } = render(
      <VersionStrip shown={2} current={2} onStep={jest.fn()} also={['Retry']} onUndo={onUndo} />,
    );
    expect(screen.getByTestId('also-changed')).toHaveTextContent('com_ui_also_changed:Retry');
    fireEvent.click(screen.getByTestId('also-changed-undo'));
    expect(onUndo).toHaveBeenCalled();
    rerender(
      <VersionStrip shown={1} current={2} onStep={jest.fn()} also={['Retry']} onUndo={onUndo} />,
    );
    expect(screen.queryByTestId('also-changed')).toBeNull();
  });
});

describe('a landed edit', () => {
  const message: TMessage = {
    messageId: 'm1',
    conversationId: 'convo-1',
    text: '```mermaid\ngraph TD\n  A --> B\n```',
    isCreatedByUser: false,
  } as TMessage;

  it('reads only a successful report', () => {
    expect(parseEditResult('{"ok":true,"message":"m1","version":2}')).toEqual({
      message: 'm1',
      version: 2,
    });
    expect(parseEditResult('{"ok":false,"error":"x"}')).toBeNull();
    expect(parseEditResult('not json')).toBeNull();
  });

  it('reloads the message versions, and the card and the doc loader move to v2', async () => {
    const client = new QueryClient();
    client.setQueryData([QueryKeys.messages, 'convo-1'], [message]);
    const v2 = {
      text: 'graph TD\n  A --> B\n  style B fill:red',
      by: 'model',
      from: 1,
      changed: ['node/B'],
    };
    (dataService.getSelectionContent as jest.Mock).mockResolvedValue({
      messageId: 'm1',
      metadata: { mermaidVersions: { '0:0': { versions: [v2] } } },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useMermaidVersions('convo-1', 'm1', 0, 0), { wrapper });
    expect(result.current).toEqual([]);
    await act(async () => {
      render(
        <SelectionEditEcho
          conversationId="convo-1"
          output='{"ok":true,"message":"m1","version":2}'
        />,
        { wrapper },
      );
    });
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(result.current[0].text).toContain('style B fill:red');
    const messages = client.getQueryData<TMessage[]>([QueryKeys.messages, 'convo-1'])!;
    const doc = mermaidSelectable.fromMessages!({ message: 'm1', part: 0, block: 0 }, messages);
    expect(doc).toMatchObject({ version: 2, source: v2.text });
  });
});
