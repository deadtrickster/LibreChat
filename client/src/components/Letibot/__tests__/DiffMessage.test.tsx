import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ChatContext, MessageContext } from '@librechat/chat/react';
import type { PartMetadata, ToolEditDiff } from 'librechat-data-provider';
import { FileDiffRevealProvider } from '~/components/Chat/Messages/Content/Parts/FileDiff';
import { WithLetibotExtras } from '~/components/Letibot/ToolExtras';
import LetibotMessage from '~/components/Chat/Messages/Content/LetibotMessage';

const hunk = {
  oldStart: 1,
  oldLines: 2,
  newStart: 1,
  newLines: 2,
  lines: [
    { op: 'context' as const, old: 1, new: 1, text: 'const a = 1;' },
    { op: 'del' as const, old: 2, new: null, text: 'const b = 2;' },
    { op: 'add' as const, old: null, new: 2, text: 'const b = 3;' },
  ],
};

const edits: ToolEditDiff[] = [
  {
    path: 'src/app.ts',
    created: false,
    added: 1,
    removed: 1,
    truncated: false,
    note: '',
    hunks: [hunk],
  },
  {
    path: 'notes.md',
    created: true,
    added: 2,
    removed: 0,
    truncated: false,
    note: '',
    hunks: [
      {
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: 2,
        lines: [
          { op: 'add', old: null, new: 1, text: '# Notes' },
          { op: 'add', old: null, new: 2, text: '' },
        ],
      },
    ],
  },
];

/** The mapped tool call of an edit: a `tool_call` part's own body, as the mapper writes it. */
type MappedCall = PartMetadata & {
  id: string;
  name: string;
  args: Record<string, unknown> | string;
  output: string;
};

const editCall = (
  over: Partial<MappedCall> = {},
): MappedCall & { id: string; name: string; args: unknown; output: string } => ({
  id: 'call_edit_1',
  name: 'multi_edit',
  args: {},
  output: 'raw tool output\nline 2',
  rawName: 'multi_edit',
  outcome: 'ok',
  summary: '2 files',
  target: 'src/app.ts',
  ...over,
});

/** Stands in for the native row: this spec is about what hangs under it, and the provider. */
function NativeRow({ call }: { call: MappedCall }) {
  return <div data-testid="tool-call" data-outcome={call.outcome} data-name={call.name} />;
}

function Mapped({ call }: { call: MappedCall }) {
  return (
    <WithLetibotExtras toolCall={call}>
      <NativeRow call={call} />
    </WithLetibotExtras>
  );
}

const filesFence = (paths = ['src/app.ts', 'notes.md']) =>
  [
    '```letibot-files',
    JSON.stringify({
      version: 1,
      files: paths.map((path) => {
        const edit = edits.find((candidate) => candidate.path === path);
        return {
          path,
          added: edit?.added ?? 4,
          removed: edit?.removed ?? 0,
          created: edit?.created ?? false,
        };
      }),
    }),
    '```',
    '<!-- letibot:fallback:start -->',
    '**Files changed this turn**',
    ...paths.map((path) => `- ${path}`),
    '<!-- letibot:fallback:end -->',
  ].join('\n');

function renderMessage(call: MappedCall, text = 'Done.') {
  render(
    <FileDiffRevealProvider>
      <ChatContext.Provider
        value={
          { ask: jest.fn(), conversation: { endpoint: 'letibot', conversationId: 'c-1' } } as never
        }
      >
        <MessageContext.Provider
          value={{ messageId: 'm-1', conversationId: 'c-1', isExpanded: false } as never}
        >
          <Mapped call={call} />
          <LetibotMessage
            text={text}
            isLetibot
            renderMarkdown={(segment) => <div data-testid="md">{segment}</div>}
          />
        </MessageContext.Provider>
      </ChatContext.Provider>
    </FileDiffRevealProvider>,
  );
}

test('an edit tool shows one diff card per file under its row, not the raw output', () => {
  renderMessage(editCall({ edits }));
  expect(screen.getAllByTestId('tool-call')).toHaveLength(1);
  const cards = screen.getAllByTestId('file-diff');
  expect(cards.map((card) => card.getAttribute('data-file-path'))).toEqual([
    'src/app.ts',
    'notes.md',
  ]);
  // A created file reads -0,0 +1,N, the way diff -u prints a new file.
  expect(within(cards[1]).getByTestId('file-diff-hunk')).toHaveTextContent('@@ -0,0 +1,2 @@');
  expect(within(cards[1]).getByText('new file')).toBeInTheDocument();
  // The cards hang off the row inside one group, in the order of the edits.
  expect(screen.getByTestId('letibot-tool-diffs')).toContainElement(cards[0]);
  expect(screen.getByTestId('md')).toHaveTextContent('Done.');
  expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'done');
});

test('a file row draws its own edits, so nothing hangs under it a second time', () => {
  renderMessage(editCall({ name: 'edit_file', rawName: 'edit', edits }));
  expect(screen.queryByTestId('letibot-tool-diffs')).toBeNull();
  expect(screen.queryByTestId('file-diff')).toBeNull();
});

test('a tool call without edits draws no diff group at all', () => {
  renderMessage(editCall({ name: 'read_file', rawName: 'read' }));
  expect(screen.queryByTestId('letibot-tool-diffs')).toBeNull();
  expect(screen.queryByTestId('file-diff')).toBeNull();
});

test("the files fence is the summary card; a row opens and focuses that file's diff", () => {
  renderMessage(editCall({ edits }), `Done.\n${filesFence()}`);
  const summary = screen.getByTestId('file-changes');
  expect(summary).toHaveTextContent('Files changed this turn');
  const rows = screen.getAllByTestId('file-change-row');
  expect(rows.map((row) => row.tagName)).toEqual(['BUTTON', 'BUTTON']);
  // The fence's readable fallback is not shown twice.
  expect(screen.getAllByTestId('md').map((md) => md.textContent)).toEqual(['Done.']);

  const cards = screen.getAllByTestId('file-diff');
  const diff = cards[1];
  fireEvent.click(within(diff).getByTestId('file-diff-header'));
  expect(diff).toHaveAttribute('data-open', 'false');
  fireEvent.click(rows[1]);
  expect(diff).toHaveAttribute('data-open', 'true');
  expect(within(diff).getByTestId('file-diff-header')).toHaveFocus();
  expect(within(diff).getByTestId('file-diff-hunk')).toHaveTextContent('@@ -0,0 +1,2 @@');
});

test('a file the summary lists with no diff in the message is a plain row', () => {
  renderMessage(editCall({ edits }), filesFence(['src/app.ts', 'docs/guide.md']));
  const [drawn, listed] = screen.getAllByTestId('file-change-row');
  expect(drawn.tagName).toBe('BUTTON');
  expect(listed.tagName).toBe('DIV');
  expect(listed).toHaveTextContent('guide.md');
  expect(listed).toHaveTextContent('+4');
});

test('a refused edit keeps its failed row and its card says the change was not applied', () => {
  renderMessage(
    editCall({
      outcome: 'refused',
      edits: [{ ...edits[0], note: 'old text not found in the file' }],
    }),
  );
  expect(screen.getByTestId('tool-call')).toHaveAttribute('data-outcome', 'refused');
  const card = screen.getByTestId('file-diff');
  expect(card).toHaveAttribute('data-applied', 'false');
  expect(within(card).getByTestId('file-diff-note')).toHaveTextContent(
    'Not applied: old text not found in the file',
  );
});
