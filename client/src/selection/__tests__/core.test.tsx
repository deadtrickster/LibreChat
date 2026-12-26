/**
 * The type-agnostic core: the store mirror, the shared gestures (S1 click, S10 right-click,
 * long-press and the keyboard, S11 Esc and empty space), the chips and the block (S10, S11).
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Provider as JotaiProvider } from 'jotai';
import { dataService } from 'librechat-data-provider';
import type { SelectionEntry, TSelection } from 'librechat-data-provider';
import { annotateMermaidSvg, makeMermaidDoc, mermaidSelectable } from '../adapters/mermaid';
import type { MermaidDoc } from '../adapters/mermaid';
import { describeEntries, groupEntries, selectionBlock } from '../describe';
import { putDoc, resetDocs } from '../registry';
import { useSelection } from '../store';
import { LONG_PRESS_MS, useSelectableSurface } from '../useSelectableSurface';
import SelectionAttached from '../SelectionAttached';
import SelectionBar from '../SelectionBar';
import SelectionMenu from '../SelectionMenu';
import SentSelection from '../SentSelection';
import ElementList from '../ElementList';
import useReanchor from '../useReanchor';
import '..';
import { fixture } from '../testkit/fixtures';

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

const CONVO = 'convo-1';

/* jsdom has no PointerEvent: without one a pointer event carries no pointerType. */
if (typeof window.PointerEvent === 'undefined') {
  class PointerEventShim extends MouseEvent {
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  (window as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventShim;
}
const container = { message: 'msg-1', part: 0, block: 0 };
let server: TSelection;

beforeEach(() => {
  resetDocs();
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

function flowDoc(): MermaidDoc {
  const { source, svg } = fixture('flowchart', 'mermaid-diagram-1-a');
  annotateMermaidSvg(svg);
  return makeMermaidDoc(container, source, svg);
}

/** A surface over the flowchart drawing, with the store, its menu and its chips. */
function Surface({ doc }: { doc: MermaidDoc }) {
  const selection = useSelection(CONVO);
  useReanchor(mermaidSelectable, doc, selection);
  const surface = useSelectableSurface({ type: mermaidSelectable, doc, selection, enabled: true });
  const host = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    host.current?.replaceChildren(doc.svg!.cloneNode(true));
  }, [doc]);
  return (
    <>
      <div ref={host} data-testid="surface" tabIndex={0} {...surface.handlers} />
      <output data-testid="paths">{[...surface.selectedPaths].join(' ')}</output>
      <SelectionMenu
        menu={surface.menu}
        onAdd={surface.attach}
        onClear={surface.clearHere}
        onClose={surface.closeMenu}
      />
      <SelectionBar conversationId={CONVO} />
      <SelectionAttached conversationId={CONVO} />
    </>
  );
}

function renderSurface(doc = flowDoc()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <JotaiProvider>
        <Surface doc={doc} />
      </JotaiProvider>
    </QueryClientProvider>,
  );
  const node = (path: string) => {
    const el = screen.getByTestId('surface').querySelector(`[data-sel-path="${path}"]`)!;
    return el.firstElementChild ?? el;
  };
  const paths = () => screen.getByTestId('paths').textContent;
  return { ...view, client, node, paths };
}

/** The surface once its first read of the stored selection has landed. */
async function renderLoaded(doc = flowDoc()) {
  const view = renderSurface(doc);
  await waitFor(() => expect(view.client.getQueryData(['selection', CONVO])).toBeDefined());
  return view;
}

describe('gestures on a selectable surface', () => {
  it('S1: a click selects one node, another click replaces it, shift-click adds', async () => {
    const { node, paths } = await renderLoaded();
    fireEvent.pointerDown(node('node/B'), { pointerType: 'mouse' });
    fireEvent.click(node('node/B'));
    await waitFor(() => expect(paths()).toBe('node/B'));
    fireEvent.click(node('node/A'));
    await waitFor(() => expect(paths()).toBe('node/A'));
    fireEvent.click(node('edge/L_A_B_0'), { shiftKey: true });
    await waitFor(() => expect(paths()).toBe('node/A edge/L_A_B_0'));
    await waitFor(() => expect(server.entries).toHaveLength(2));
    expect(server.entries[0]).toEqual({
      ref: { type: 'mermaid', container, version: 1, path: 'node/A' },
      kind: 'node',
      label: 'Login',
    });
    expect(screen.getByTestId('selection-chip').textContent).toContain(
      '1 node, 1 edge - flowchart',
    );
  });

  it('S10: right-click opens the menu, and Add puts the attached chip in the composer', async () => {
    const { node } = await renderLoaded();
    fireEvent.contextMenu(node('node/C'), { clientX: 40, clientY: 50 });
    const menu = await screen.findByTestId('selection-menu');
    expect(server.entries.map((e) => e.ref.path)).toEqual(['node/C']);
    fireEvent.click(screen.getByText('com_ui_selection_add_to_prompt'));
    expect(menu).not.toBeInTheDocument();
    expect(await screen.findByTestId('selection-attached')).toHaveTextContent('1 node');
    fireEvent.click(screen.getByTestId('selection-attached-remove'));
    expect(screen.queryByTestId('selection-attached')).not.toBeInTheDocument();
    expect(server.entries).toHaveLength(1);
  });

  it('S10: a long-press on a phone adds the element and opens the menu, without a click after', async () => {
    const { node, paths } = await renderLoaded();
    fireEvent.pointerDown(node('node/A'), { pointerType: 'touch', clientX: 10, clientY: 10 });
    await act(() => new Promise((resolve) => setTimeout(resolve, LONG_PRESS_MS + 50)));
    fireEvent.pointerUp(node('node/A'));
    fireEvent.click(node('node/A'));
    expect(screen.getByTestId('selection-menu')).toBeInTheDocument();
    await waitFor(() => expect(paths()).toBe('node/A'));
    /* A plain tap adds on a phone; a second tap takes it away. */
    fireEvent.pointerDown(node('node/B'), { pointerType: 'touch' });
    fireEvent.pointerUp(node('node/B'));
    fireEvent.click(node('node/B'));
    await waitFor(() => expect(paths()).toBe('node/A node/B'));
    fireEvent.pointerDown(node('node/B'), { pointerType: 'touch' });
    fireEvent.pointerUp(node('node/B'));
    fireEvent.click(node('node/B'));
    await waitFor(() => expect(paths()).toBe('node/A'));
  });

  it('S10, S11: `a` attaches from the keyboard, Esc and a click on empty space clear', async () => {
    const { node, paths } = await renderLoaded();
    fireEvent.click(node('node/A'));
    await waitFor(() => expect(paths()).toBe('node/A'));
    fireEvent.keyDown(screen.getByTestId('surface'), { key: 'a' });
    expect(await screen.findByTestId('selection-attached')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId('surface'), { key: 'Escape' });
    await waitFor(() => expect(paths()).toBe(''));
    /* Clearing the last element takes the attached chip with it. */
    expect(screen.queryByTestId('selection-attached')).not.toBeInTheDocument();
    fireEvent.click(node('node/B'));
    await waitFor(() => expect(paths()).toBe('node/B'));
    fireEvent.click(screen.getByTestId('surface'));
    await waitFor(() => expect(paths()).toBe(''));
    await waitFor(() => expect(server.entries).toEqual([]));
  });

  it('S11: the bar clears one piece of content with ×', async () => {
    const { node, paths } = await renderLoaded();
    fireEvent.click(node('node/A'));
    await waitFor(() => expect(paths()).toBe('node/A'));
    fireEvent.click(screen.getByTestId('selection-chip-clear'));
    await waitFor(() => expect(paths()).toBe(''));
    expect(screen.queryByTestId('selection-bar')).not.toBeInTheDocument();
  });

  it('S13: a selection the letibot session cannot keep says it goes as text only', async () => {
    /* The chat's own read says so; the person's writes keep the mark. */
    server = { v: 1, rev: 0, entries: [], textOnly: true };
    jest.mocked(dataService.putSelection).mockImplementation(async (_c, entries) => {
      server = { v: 1, rev: server.rev + 1, entries, textOnly: true };
      return server;
    });
    const { node, paths } = await renderLoaded();
    expect(screen.queryByTestId('selection-chip-text-only')).not.toBeInTheDocument();
    fireEvent.click(node('node/A'));
    await waitFor(() => expect(paths()).toBe('node/A'));
    expect(await screen.findByTestId('selection-chip-text-only')).toHaveTextContent(
      'com_ui_selection_text_only',
    );
  });

  it('S11: a pan that ends on a node does not select it', () => {
    const { node, paths } = renderSurface();
    fireEvent.pointerDown(node('node/A'), { pointerType: 'mouse', clientX: 0, clientY: 0 });
    fireEvent.pointerMove(node('node/A'), { clientX: 40, clientY: 0 });
    fireEvent.click(node('node/A'));
    expect(paths()).toBe('');
  });
});

describe('re-anchoring onto a new version (S11)', () => {
  it('keeps elements that still exist and strikes out the ones that are gone', async () => {
    server = {
      v: 1,
      rev: 4,
      entries: [
        {
          ref: { type: 'mermaid', container, version: 1, path: 'node/A' },
          kind: 'node',
          label: 'Login',
        },
        {
          ref: { type: 'mermaid', container, version: 1, path: 'node/Gone' },
          kind: 'node',
          label: 'Old',
        },
      ],
    };
    renderSurface();
    await waitFor(() =>
      expect(server.entries.find((e) => e.ref.path === 'node/Gone')?.stale).toBe(true),
    );
    expect(server.entries.find((e) => e.ref.path === 'node/A')?.stale).toBeUndefined();
    const chip = await screen.findByTestId('selection-chip');
    expect(chip).toHaveAttribute('data-stale', 'true');
    expect(chip).toHaveTextContent('1 node - flowchart');
  });
});

describe('what is sent (S10, S11)', () => {
  const entry = (path: string, stale?: boolean): SelectionEntry => ({
    ref: { type: 'mermaid', container, version: 1, path },
    kind: path.startsWith('edge') ? 'edge' : 'node',
    label: path,
    ...(stale ? { stale } : {}),
  });

  it('builds the block from describe(), never from a stale entry', () => {
    putDoc(flowDoc());
    const block = selectionBlock([entry('node/B'), entry('edge/L_A_B_0'), entry('node/Z', true)]);
    expect(block).toBe(
      [
        '```selection',
        'selected: 1 node, 1 edge in mermaid "flowchart" (flowchart) v1',
        '- node/B "Check"',
        '- edge/L_A_B_0 "ok" (A -> B)',
        'source:',
        '2: A[Login] -->|ok| B{Check}',
        '3: B -->|yes| C[Home]',
        '4: B -.->|no| A',
        '```',
      ].join('\n'),
    );
    expect(selectionBlock([entry('node/Z', true)])).toBe('');
  });

  it('falls back to the stored label when the content is not loaded', () => {
    const [group] = describeEntries([{ ...entry('node/A'), label: 'Login' }]);
    expect(group.elements[0]).toMatchObject({ label: 'Login', kind: 'node' });
    expect(groupEntries([entry('node/A')])[0].name).toBe('mermaid');
  });

  it('shows a sent block as a chip under the words', () => {
    putDoc(flowDoc());
    const text = `make it red\n\n${selectionBlock([entry('node/B')])}`;
    render(<SentSelection text={text} render={(words) => <p data-testid="words">{words}</p>} />);
    expect(screen.getByTestId('words').textContent).toBe('make it red');
    expect(screen.getByTestId('sent-selection')).toHaveTextContent(
      'com_ui_selection_sent:1 node in mermaid "flowchart" (flowchart) v1',
    );
  });
});

describe('the element list (S2, S10)', () => {
  it('toggles an element from anywhere on its row', () => {
    const onToggle = jest.fn();
    const doc = flowDoc();
    const elements = mermaidSelectable.elements(doc);
    render(<ElementList elements={elements} selected={new Set(['node/A'])} onToggle={onToggle} />);
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(elements.length);
    expect(boxes[0]).toBeChecked();
    fireEvent.click(screen.getByText('Check'));
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ path: 'node/B' }));
  });
});
