import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createStore, Provider } from 'jotai';
import type { LetibotChild, LetibotChildTranscriptResponse } from 'librechat-data-provider';

const mockGet = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
    },
  };
});

/** The chat's own part renderer, stood in for: the drawer must hand it the row's mapped part. */
const mappedParts: {
  type?: string;
  tool_call?: { name?: string; rawName?: string; label?: string };
}[] = [];
jest.mock('~/components/Chat/Messages/Content/Part', () => ({
  __esModule: true,
  default: (props: { part: { type?: string; tool_call?: { name?: string } } }) => {
    mappedParts.push(props.part);
    return (
      <div
        data-testid="native-part"
        data-part-type={props.part.type}
        data-part-name={props.part.tool_call?.name}
      />
    );
  },
}));

/** The chat's markdown renderer, mocked: the drawer draws text rows through it. */
const markdown: string[] = [];
jest.mock('~/components/Chat/Messages/Content/Markdown', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => {
    markdown.push(content);
    return <div data-testid="markdown">{content}</div>;
  },
}));

/** The English copy the tab is specified in, so a test reads as the user does. */
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, options?: Record<string, unknown>) => {
      const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
      const template = english[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
        String(options?.[name] ?? ''),
      );
    },
  }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => {
    const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
    return (key: string, options?: Record<string, unknown>) => {
      const template = english[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
        String(options?.[name] ?? ''),
      );
    };
  },
}));

jest.mock('~/Providers/ToolLabelTitlesContext', () => ({
  useToolLabelTitles: () => ({}),
}));

import SubagentsTab from '../Subagents';
import { childStateLabel } from '../Subagents';
import {
  CHILD_TRANSCRIPT_PAGE,
  letibotChildTranscriptUrl,
  letibotChildrenUrl,
  transcriptRows,
} from '~/data-provider/Letibot/children';
import { letibotDrawerChildAtom } from '../state';

const MINUTE = 60_000;

const child = (over: Partial<LetibotChild> = {}): LetibotChild => ({
  id: 's-kid',
  title: 'fix the fence',
  state: 'running',
  model: 'glm',
  started_ms: Date.now() - 5 * MINUTE,
  last_message_preview: 'eleven crates, three seams.',
  ...over,
});

const TOOL_BLOCK = [
  '```letibot-tool',
  JSON.stringify({
    version: 2,
    id: 'call_kid_read',
    name: 'read',
    target: '',
    outcome: 'ok',
    summary: 'the readme, whole',
    output: 'the readme, whole',
    output_bytes: 17,
    output_truncated: false,
    args: { path: 'README.md' },
    args_bytes: 20,
    args_truncated: false,
    label: 'Read',
  }),
  '```',
  '<!-- letibot:fallback:start -->',
  '> read - ok, the readme, whole',
  '<!-- letibot:fallback:end -->',
].join('\n');

/** The fence mapped as the API hands it over: the same `tool_call` part a chat message carries. */
const TOOL_PART = {
  type: 'tool_call',
  tool_call: {
    type: 'tool_call',
    id: 'call_kid_read',
    name: 'read_file',
    args: { path: 'README.md' },
    output: 'the readme, whole',
    progress: 1,
    runStepStatus: 'completed',
    rawName: 'read',
    outcome: 'ok',
    label: 'Read',
    summary: 'the readme, whole',
    bytes: 17,
  },
};

const PAGE: LetibotChildTranscriptResponse = {
  child: 's-kid',
  rows: [
    { i: 0, kind: 'user', speaker: 'agent', text: 'read the readme', ts: 1 },
    {
      i: 1,
      kind: 'assistant',
      text: '',
      truncated: false,
      calls: [{ id: 'call_kid_read', name: 'read' }],
      ts: 2,
    },
    {
      i: 2,
      kind: 'tool',
      call_id: 'call_kid_read',
      text: '',
      block: TOOL_BLOCK,
      part: TOOL_PART as never,
      ts: 3,
    },
    { i: 3, kind: 'assistant', text: 'it says: run the gate.', truncated: false, ts: 4 },
  ],
  total: 4,
  dropped: 0,
  next_before: null,
};

function renderTab(opened: string | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = createStore();
  store.set(letibotDrawerChildAtom, { 'letibot/e2e-session@staging': opened });
  return render(
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <SubagentsTab
          endpoint="letibot"
          model="e2e-session@staging"
          locale="en"
          child={opened}
          onOpenChild={() => {}}
          onCloseChild={() => {}}
        />
      </QueryClientProvider>
    </Provider>,
  );
}

beforeEach(() => {
  mockGet.mockReset();
  mappedParts.length = 0;
  markdown.length = 0;
});

test('the list shows each child with its title, its state and when it last ran', async () => {
  mockGet.mockResolvedValue({
    children: [
      child(),
      child({
        id: 's-done',
        title: 'survey the tree',
        state: 'done',
        started_ms: Date.now() - 3 * 60 * MINUTE,
      }),
      child({ id: 's-untitled', title: '', state: 'stopped mid-turn', last_message_preview: '' }),
    ],
  });
  renderTab();
  const rows = await screen.findAllByTestId('letibot-child-row');
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveAttribute('data-state', 'running');
  expect(rows[0]).toHaveTextContent('fix the fence');
  expect(rows[0]).toHaveTextContent('5m ago');
  expect(rows[0]).toHaveTextContent('eleven crates, three seams.');
  expect(rows[1]).toHaveAttribute('data-state', 'done');
  // An untitled child is named by its short id, and its model stands in for the preview.
  expect(rows[2]).toHaveTextContent('s-untitled');
  expect(rows[2]).toHaveTextContent('glm');
  expect(within(rows[2]).getByTestId('letibot-child-dot')).toHaveAttribute(
    'data-state',
    'stopped mid-turn',
  );
  expect(mockGet).toHaveBeenCalledWith(letibotChildrenUrl('letibot', 'e2e-session@staging'));
});

test('a session with no subagents says so, and a key that is not an owner says why', async () => {
  mockGet.mockResolvedValue({ children: [] });
  const first = renderTab();
  expect(await screen.findByTestId('letibot-children-empty')).toHaveTextContent('no subagents yet');
  first.unmount();

  mockGet.mockRejectedValue({
    response: { status: 403, data: { error: { code: 'not_owner', message: 'owner only' } } },
  });
  renderTab();
  expect(await screen.findByTestId('letibot-children-empty')).toHaveTextContent(
    'pair an owner key',
  );
});

test('the transcript is read for the child, its rows drawn in transcript order with the chat renderer', async () => {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/children/s-kid/transcript')) {
      return Promise.resolve(PAGE);
    }
    return Promise.resolve({ children: [child()] });
  });
  renderTab('s-kid');
  const items = await screen.findAllByTestId('letibot-child-row-item');
  // The calls-only assistant row (1) is its tool rows' preamble and draws nothing, so its item
  // is empty; every other row is drawn under its own ordinal.
  expect(items.map((el) => el.firstElementChild?.getAttribute('data-row') ?? null)).toEqual([
    '0',
    null,
    '2',
    '3',
  ]);
  // The user row says who spoke: a seat by its handle, the operator in words, nobody as a prompt.
  expect(screen.getByTestId('letibot-child-user')).toHaveTextContent('agent');
  expect(screen.getByTestId('letibot-child-user')).toHaveTextContent('read the readme');
  expect(markdown).toContain('it says: run the gate.');
  // The tool row's fence was mapped by the API into the same `tool_call` part a chat message
  // carries, and the drawer hands that part to the chat's own renderer: the same call, drawn once.
  expect(mappedParts).toHaveLength(1);
  expect(mappedParts[0]).toMatchObject({
    type: 'tool_call',
    tool_call: { id: 'call_kid_read', name: 'read_file', rawName: 'read', label: 'Read' },
  });
  const native = screen.getByTestId('native-part');
  expect(native).toHaveAttribute('data-part-type', 'tool_call');
  expect(native).toHaveAttribute('data-part-name', 'read_file');
  // A row that carries only calls is their tool rows' preamble, and draws nothing by itself.
  expect(screen.queryAllByTestId('letibot-child-assistant')).toHaveLength(1);
  expect(mockGet).toHaveBeenCalledWith(
    letibotChildTranscriptUrl('letibot', 'e2e-session@staging', 's-kid', {
      limit: CHILD_TRANSCRIPT_PAGE,
      before: null,
    }),
  );
});

test('a child of another session is refused by name, and never drawn as an empty transcript', async () => {
  mockGet.mockRejectedValue({
    response: { status: 404, data: { error: { code: 'no_child', message: 'not a child' } } },
  });
  renderTab('s-foreign');
  expect(await screen.findByTestId('letibot-child-transcript-error')).toHaveTextContent(
    "not one of this session's",
  );
  expect(screen.queryAllByTestId('letibot-child-row-item')).toHaveLength(0);
});

test('"Load older" walks the cursor the page answered', async () => {
  // The newest page ends at ordinal 0 and names a cursor; the older page fills the ordinals below it.
  const first: LetibotChildTranscriptResponse = { ...PAGE, next_before: 0, total: 6 };
  const older: LetibotChildTranscriptResponse = {
    child: 's-kid',
    rows: [
      { i: -2, kind: 'user', speaker: 'agent', text: 'the first prompt', ts: 0 },
      { i: -1, kind: 'assistant', text: 'older still', ts: -1 },
    ],
    total: 6,
    dropped: 0,
    next_before: null,
  };
  mockGet.mockImplementation((url: string) => {
    if (url.includes('before=0')) {
      return Promise.resolve(older);
    }
    if (url.includes('/transcript')) {
      return Promise.resolve(first);
    }
    return Promise.resolve({ children: [child()] });
  });
  renderTab('s-kid');
  await screen.findAllByTestId('letibot-child-row-item');
  fireEvent.click(screen.getByTestId('letibot-child-load-older'));
  // Four rows from the first page, two from the older one, each ordinal once, oldest first.
  await waitFor(() => expect(screen.getAllByTestId('letibot-child-row-item')).toHaveLength(6));
  expect(screen.getByText('the first prompt')).toBeInTheDocument();
  expect(screen.getByText('older still')).toBeInTheDocument();
  expect(screen.getByText('it says: run the gate.')).toBeInTheDocument();
  // The cursor is spent: nothing older is left to ask for.
  await waitFor(() => expect(screen.queryByTestId('letibot-child-load-older')).toBeNull());
});

test('pages join in transcript order, each ordinal once', () => {
  const a: LetibotChildTranscriptResponse = {
    ...PAGE,
    rows: [
      { i: 4, kind: 'assistant', text: 'd', ts: 1 },
      { i: 5, kind: 'assistant', text: 'e', ts: 1 },
    ],
  };
  const b: LetibotChildTranscriptResponse = {
    ...PAGE,
    rows: [
      { i: 4, kind: 'assistant', text: 'd', ts: 1 },
      { i: 1, kind: 'assistant', text: 'a', ts: 1 },
      { i: 2, kind: 'assistant', text: 'b', ts: 1 },
    ],
  };
  expect(transcriptRows([a, b]).map((row) => [row.i, row.text])).toEqual([
    [1, 'a'],
    [2, 'b'],
    [4, 'd'],
    [5, 'e'],
  ]);
  expect(transcriptRows(undefined)).toEqual([]);
});

test("a state this reader does not know reads as itself, and head-api's five as words", () => {
  const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
  const fake = (key: string) => english[key] ?? key;
  expect(childStateLabel(fake, 'running')).toBe('Running');
  expect(childStateLabel(fake, 'stopped mid-turn')).toBe('Stopped mid-turn');
  expect(childStateLabel(fake, 'paused' as LetibotChild['state'])).toBe('paused');
});
