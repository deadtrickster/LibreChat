/* eslint-disable i18next/no-literal-string -- rendered text the selection is made in */
/**
 * The two new surfaces on the shared store: a draw.io card's framed viewer (S3: picks, the menu,
 * a hand drag saved and reported to the model) and text selected with the browser's own
 * selection (S6: "Add to prompt", and "changed - reselect?" when the text moves on).
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Provider as JotaiProvider, useAtomValue } from 'jotai';
import { pendingProposalEditsByConvoId } from '@librechat/chat/react';
import { dataService } from 'librechat-data-provider';
import type { TSelection } from 'librechat-data-provider';
import type {
  DrawioSelectEvent,
  DrawioViewerSelection,
} from '~/components/Messages/Content/Drawio/DrawioViewer';
import DrawioSelectView from '~/components/Messages/Content/Drawio/DrawioSelectView';
import TextSelectionSurface from '../TextSelectionSurface';
import SelectionBar from '../SelectionBar';
import SelectionAttached from '../SelectionAttached';
import { resetDocs } from '../registry';
import { drawioFixture } from '../testkit/fixtures';
import '..';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      getSelection: jest.fn(),
      putSelection: jest.fn(),
      clearSelection: jest.fn(),
    },
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, args?: Record<string, unknown>) =>
    args ? `${key}:${Object.values(args).join(',')}` : key,
}));

const mockMutateAsync = jest.fn();
jest.mock('~/data-provider', () => ({
  useSaveDrawioDiagram: () => ({ mutateAsync: mockMutateAsync }),
}));

/** The framed viewer, replaced by a handle on what the card hands it. */
const mockViewer: { current?: DrawioViewerSelection } = {};
jest.mock('~/components/Messages/Content/Drawio/DrawioViewer', () => ({
  __esModule: true,
  default: (props: { selection?: DrawioViewerSelection; xml: string }) => {
    mockViewer.current = props.selection;
    return jest
      .requireActual<typeof import('react')>('react')
      .createElement('div', { 'data-testid': 'drawio-viewer', 'data-xml': props.xml });
  },
}));
const mutateAsync = mockMutateAsync;

const CONVO = 'convo-1';
let server: TSelection;

beforeEach(() => {
  resetDocs();
  mockViewer.current = undefined;
  mutateAsync.mockReset();
  mutateAsync.mockResolvedValue({});
  server = { v: 1, rev: 0, entries: [] };
  jest.mocked(dataService.getSelection).mockImplementation(async () => server);
  jest.mocked(dataService.putSelection).mockImplementation(async (_c, entries) => {
    server = { v: 1, rev: server.rev + 1, entries };
    return server;
  });
  jest.mocked(dataService.clearSelection).mockImplementation(async () => {
    server = { v: 1, rev: server.rev + 1, entries: [] };
    return server;
  });
});

function PendingEdits() {
  const edits = useAtomValue(pendingProposalEditsByConvoId(CONVO));
  return <output data-testid="pending">{edits.map((edit) => edit.text).join('\n---\n')}</output>;
}

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <JotaiProvider>
        {ui}
        <SelectionBar conversationId={CONVO} />
        <SelectionAttached conversationId={CONVO} />
        <PendingEdits />
      </JotaiProvider>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

const send = (event: DrawioSelectEvent) => act(() => mockViewer.current!.onEvent(event));

describe('a draw.io card in select mode (S3)', () => {
  const xml = drawioFixture('architecture').xml;

  function DrawioHarness({ mode = true }: { mode?: boolean }) {
    const reportRef = React.useRef(null);
    const [shown, setShown] = React.useState(xml);
    return (
      <DrawioSelectView
        xml={shown}
        conversationId={CONVO}
        messageId="msg-1"
        partIndex={0}
        selectMode={mode}
        reportRef={reportRef}
        onXml={setShown}
      />
    );
  }

  async function renderCard() {
    const view = wrap(<DrawioHarness />);
    await waitFor(() => expect(view.client.getQueryData(['selection', CONVO])).toBeDefined());
    return view;
  }

  it('selects a tapped shape, adds a shift-tapped one, and names them on the chip', async () => {
    await renderCard();
    send({ type: 'pick', id: 'pg', additive: false, touch: false });
    send({ type: 'pick', id: 'redis', additive: true, touch: false });
    await waitFor(() => expect(mockViewer.current!.ids).toEqual(['pg', 'redis']));
    expect(screen.getByTestId('selection-chip')).toHaveTextContent('2 shapes - architecture');
    await waitFor(() =>
      expect(server.entries.map((entry) => entry.ref.path)).toEqual(['cell/pg', 'cell/redis']),
    );
    expect(server.entries[0].ref.container).toEqual({ message: 'msg-1', part: 0, block: 0 });
    /* Empty space clears. */
    send({ type: 'pick', id: null, additive: false, touch: false });
    await waitFor(() => expect(mockViewer.current!.ids).toEqual([]));
  });

  it('opens the menu on a right-click and adds the selection to the prompt', async () => {
    await renderCard();
    send({ type: 'context', id: 'web', x: 100, y: 120, touch: false });
    await waitFor(() => expect(screen.getByTestId('selection-menu')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('menuitem', { name: 'com_ui_selection_add_to_prompt' }));
    await waitFor(() => expect(screen.getByTestId('selection-attached')).toBeInTheDocument());
    expect(mockViewer.current!.ids).toEqual(['web']);
  });

  it('clears with Esc from the frame', async () => {
    await renderCard();
    send({ type: 'pick', id: 'pg', additive: false, touch: false });
    await waitFor(() => expect(mockViewer.current!.ids).toEqual(['pg']));
    send({ type: 'key', key: 'Escape' });
    await waitFor(() => expect(mockViewer.current!.ids).toEqual([]));
  });

  it('saves a hand drag as the next version and tells the model with the next send', async () => {
    await renderCard();
    send({ type: 'pick', id: 'pg', additive: false, touch: false });
    await waitFor(() => expect(mockViewer.current!.ids).toEqual(['pg']));
    await act(async () =>
      mockViewer.current!.onEvent({ type: 'drag', ids: ['pg'], dx: 40, dy: 0 }),
    );
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    const saved = mutateAsync.mock.calls[0][0];
    expect(saved).toMatchObject({ conversationId: CONVO, messageId: 'msg-1', previous: xml });
    expect(saved.xml).toMatch(/<mxCell id="pg"[^>]*>\s*<mxGeometry x="200" y="180"/);
    await waitFor(() =>
      expect(screen.getByTestId('pending').textContent).toBe(
        'edited diagram "architecture" v1 -> v2\n- moved cell/pg "Postgres" by (40, 0) to (200, 180)',
      ),
    );
    /* The selection follows the cell onto the new version. */
    await waitFor(() => expect(server.entries[0]?.ref.version).toBe(2));
    expect(server.entries[0].stale).toBeUndefined();
  });

  it('puts the shapes back and says so when the save fails', async () => {
    mutateAsync.mockRejectedValueOnce(new Error('409'));
    await renderCard();
    send({ type: 'pick', id: 'pg', additive: false, touch: false });
    await act(async () =>
      mockViewer.current!.onEvent({ type: 'drag', ids: ['pg'], dx: 40, dy: 0 }),
    );
    expect(screen.getByTestId('drawio-edit-error')).toHaveTextContent('com_ui_drawio_edit_failed');
    expect(mockViewer.current!.resetDrag).toBe(1);
    expect(screen.getByTestId('pending').textContent).toBe('');
  });
});

describe('text selected with the browser (S6)', () => {
  const SOURCE = '# README\n\nAtlas is **fast** and small.\n\nIt runs anywhere.';

  function TextHarness({ source }: { source: string }) {
    return (
      <TextSelectionSurface
        conversationId={CONVO}
        container={{ artifact: 'readme' }}
        source={source}
        name="README"
      >
        <h1>README</h1>
        <p data-testid="para">
          {source.includes('fast') ? (
            <>
              Atlas is <strong>fast</strong> and small.
            </>
          ) : (
            'Atlas is slow.'
          )}
        </p>
        <p>It runs anywhere.</p>
      </TextSelectionSurface>
    );
  }

  beforeAll(() => {
    /* jsdom lays nothing out. */
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 100, 16);
  });

  function selectText(node: Node, start: number, end: Node, endOffset: number) {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(end, endOffset);
    const native = document.getSelection()!;
    native.removeAllRanges();
    native.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  }

  it('offers "Add to prompt" for a selection, and adding it stores the span attached', async () => {
    jest.useFakeTimers();
    try {
      const view = wrap(<TextHarness source={SOURCE} />);
      await waitFor(() => expect(view.client.getQueryData(['selection', CONVO])).toBeDefined());
      const para = screen.getByTestId('para');
      /* "fast and small." from inside <strong> to the end of the paragraph. */
      selectText(
        para.querySelector('strong')!.firstChild!,
        0,
        para.lastChild!,
        para.lastChild!.textContent!.length,
      );
      act(() => {
        jest.advanceTimersByTime(200);
      });
      const add = await screen.findByTestId('text-selection-add');
      fireEvent.click(add);
      await waitFor(() => expect(server.entries).toHaveLength(1));
      expect(server.entries[0]).toMatchObject({
        kind: 'span',
        label: 'fast and small.',
        ref: {
          type: 'text',
          container: { artifact: 'readme' },
          path: 'span/L3-L3',
          selector: { type: 'TextQuoteSelector', exact: '**fast** and small.' },
          position: { type: 'TextPositionSelector', start: 19, end: 38 },
        },
      });
      expect(screen.getByTestId('selection-chip')).toHaveTextContent('line 3 - README');
      expect(screen.getByTestId('selection-attached')).toBeInTheDocument();
      expect(screen.queryByTestId('text-selection-add')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('offers nothing for a selection outside the text', async () => {
    jest.useFakeTimers();
    try {
      const view = wrap(<TextHarness source={SOURCE} />);
      await waitFor(() => expect(view.client.getQueryData(['selection', CONVO])).toBeDefined());
      const outside = document.createElement('p');
      outside.textContent = 'elsewhere';
      document.body.appendChild(outside);
      selectText(outside.firstChild!, 0, outside.firstChild!, 4);
      act(() => {
        jest.advanceTimersByTime(200);
      });
      expect(screen.queryByTestId('text-selection-add')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads "README changed - reselect?" when the text moved on under the selection', async () => {
    const start = SOURCE.indexOf('**fast**');
    server = {
      v: 1,
      rev: 1,
      entries: [
        {
          kind: 'span',
          label: 'fast and small.',
          ref: {
            type: 'text',
            container: { artifact: 'readme' },
            version: 1,
            path: 'span/L3-L3',
            selector: {
              type: 'TextQuoteSelector',
              exact: '**fast** and small.',
              prefix: SOURCE.slice(start - 32 < 0 ? 0 : start - 32, start),
              suffix: SOURCE.slice(start + 19, start + 51),
            },
          },
        },
      ],
    };
    const view = wrap(<TextHarness source={SOURCE} />);
    await waitFor(() =>
      expect(screen.getByTestId('selection-chip')).toHaveTextContent('line 3 - README'),
    );
    view.rerender(
      <QueryClientProvider client={view.client}>
        <JotaiProvider>
          <TextHarness source={'# README\n\nAtlas is slow.\n\nIt runs anywhere.'} />
          <SelectionBar conversationId={CONVO} />
        </JotaiProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('selection-chip')).toHaveTextContent(
        'com_ui_selection_changed:README',
      ),
    );
    expect(screen.getByTestId('selection-chip')).toHaveAttribute('data-stale', 'true');
    await waitFor(() => expect(server.entries[0].stale).toBe(true));
  });
});
