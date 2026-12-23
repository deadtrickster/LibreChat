import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ChatContext, MessageContext } from '@librechat/chat/react';
import type { LetibotFileDiffContract, LetibotHunkContract } from 'librechat-data-provider';
import LetibotMessage from '~/components/Chat/Messages/Content/LetibotMessage';

/** The native row stands in as what it was given, so the test can see its output; everything
 *  else the package exports (the payload panel and its helpers) stays the real thing. */
jest.mock('@librechat/chat/components', () => ({
  ...jest.requireActual('@librechat/chat/components'),
  ToolCall: ({ name, output }: { name: string; output?: string | null }) => (
    <div data-testid="tool-call" data-name={name}>
      <span data-testid="tool-output">{output}</span>
    </div>
  ),
}));

const hunk: LetibotHunkContract = {
  old_start: 1,
  old_lines: 2,
  new_start: 1,
  new_lines: 2,
  lines: [
    { op: 'context', old: 1, new: 1, text: 'const a = 1;' },
    { op: 'del', old: 2, new: null, text: 'const b = 2;' },
    { op: 'add', old: null, new: 2, text: 'const b = 3;' },
  ],
};

const edits: LetibotFileDiffContract[] = [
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
        old_start: 0,
        old_lines: 0,
        new_start: 1,
        new_lines: 2,
        lines: [
          { op: 'add', old: null, new: 1, text: '# Notes' },
          { op: 'add', old: null, new: 2, text: '' },
        ],
      },
    ],
  },
];

/** A tool fence; version 2 is the one head-api writes with the call's arguments and sizes. */
const toolFence = (
  withEdits: boolean,
  editsOf?: LetibotFileDiffContract[],
  outcome = 'ok',
  version = 1,
) =>
  [
    '```letibot-tool',
    JSON.stringify({
      version,
      id: 'call_edit_1',
      name: 'edit',
      target: 'src/app.ts',
      outcome,
      summary: '2 files',
      output: 'raw tool output\nline 2',
      ...(version === 2
        ? {
            args: '{"path":"src/app.ts","old":"const b = 2;","new":"const b = 3;"}',
            args_bytes: 52,
            args_truncated: false,
            output_bytes: 0,
            output_truncated: false,
            spill: null,
          }
        : {}),
      ...(withEdits ? { edits: editsOf ?? edits } : {}),
    }),
    '```',
    '<!-- letibot:fallback:start -->',
    `> edit: src/app.ts - ${outcome}`,
    '<!-- letibot:fallback:end -->',
  ].join('\n');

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

function renderMessage(text: string) {
  render(
    <ChatContext.Provider
      value={
        { ask: jest.fn(), conversation: { endpoint: 'letibot', conversationId: 'c-1' } } as never
      }
    >
      <MessageContext.Provider
        value={{ messageId: 'm-1', conversationId: 'c-1', isExpanded: false } as never}
      >
        <LetibotMessage
          text={text}
          isLetibot
          renderMarkdown={(segment) => <div data-testid="md">{segment}</div>}
        />
      </MessageContext.Provider>
    </ChatContext.Provider>,
  );
}

test('an edit tool shows one diff card per file under its row, not the raw output', () => {
  renderMessage(`Changed the app.\n${toolFence(true)}`);
  expect(screen.getAllByTestId('tool-call')).toHaveLength(1);
  expect(screen.getByTestId('tool-output')).toHaveTextContent('');
  const cards = screen.getAllByTestId('letibot-diff');
  expect(cards.map((card) => card.getAttribute('data-file-path'))).toEqual([
    'src/app.ts',
    'notes.md',
  ]);
  // A created file reads -0,0 +1,N, the way diff -u prints a new file.
  expect(within(cards[1]).getByTestId('letibot-diff-hunk')).toHaveTextContent('@@ -0,0 +1,2 @@');
  expect(within(cards[1]).getByText('new file')).toBeInTheDocument();
  expect(screen.getByTestId('md')).toHaveTextContent('Changed the app.');
  expect(screen.getByTestId('letibot-status')).toHaveAttribute('data-status', 'done');
});

test('a version 2 fence draws the same cards, and the keys it adds are not shown', () => {
  renderMessage(toolFence(true, undefined, 'ok', 2));
  expect(screen.getAllByTestId('letibot-diff')).toHaveLength(2);
  expect(screen.getByTestId('tool-output')).toHaveTextContent('');
  expect(document.body.textContent).not.toContain('args_bytes');
});

test('a tool fence without edits is the row it always was: its raw output, no diff', () => {
  renderMessage(toolFence(false));
  expect(screen.getByTestId('tool-output')).toHaveTextContent('raw tool output');
  expect(screen.queryByTestId('letibot-tool-diffs')).toBeNull();
  expect(screen.queryByTestId('letibot-diff')).toBeNull();
});

test("the files fence is the summary card; a row opens and focuses that file's diff", () => {
  renderMessage(`Done.\n${toolFence(true)}\n${filesFence()}`);
  const summary = screen.getByTestId('letibot-files');
  expect(summary).toHaveTextContent('Files changed this turn');
  const rows = screen.getAllByTestId('letibot-file-row');
  expect(rows.map((row) => row.tagName)).toEqual(['BUTTON', 'BUTTON']);
  // The fence's readable fallback is not shown twice.
  expect(screen.getAllByTestId('md').map((md) => md.textContent)).toEqual(['Done.']);

  const cards = screen.getAllByTestId('letibot-diff');
  const diff = cards[1];
  fireEvent.click(within(diff).getByTestId('letibot-diff-header'));
  expect(diff).toHaveAttribute('data-open', 'false');
  fireEvent.click(rows[1]);
  expect(diff).toHaveAttribute('data-open', 'true');
  expect(within(diff).getByTestId('letibot-diff-header')).toHaveFocus();
  expect(within(diff).getByTestId('letibot-diff-hunk')).toHaveTextContent('@@ -0,0 +1,2 @@');
});

test('a file the summary lists with no diff in the message is a plain row', () => {
  renderMessage(`${toolFence(true)}\n${filesFence(['src/app.ts', 'docs/guide.md'])}`);
  const [drawn, listed] = screen.getAllByTestId('letibot-file-row');
  expect(drawn.tagName).toBe('BUTTON');
  expect(listed.tagName).toBe('DIV');
  expect(listed).toHaveTextContent('guide.md');
  expect(listed).toHaveTextContent('+4');
});

test('a refused edit keeps its failed row and its card says the change was not applied', () => {
  renderMessage(
    toolFence(true, [{ ...edits[0], note: 'old text not found in the file' }], 'refused'),
  );
  expect(screen.getByTestId('letibot-tool')).toHaveAttribute('data-outcome', 'refused');
  const card = screen.getByTestId('letibot-diff');
  expect(card).toHaveAttribute('data-applied', 'false');
  expect(within(card).getByTestId('letibot-diff-note')).toHaveTextContent(
    'Not applied: old text not found in the file',
  );
});
