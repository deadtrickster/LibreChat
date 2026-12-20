import React from 'react';
import userEvent from '@testing-library/user-event';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import type { MindMapGraph, MindMapKind } from '~/data-provider/MindMap/queries';
import { layoutMindMap, shiftDate } from '../layout';
import MindMapView from '../MindMapView';

const dayGraph: MindMapGraph = {
  period: { kind: 'day', id: '2026-12-14', start: '', end: '' },
  status: 'ready',
  builtAt: '2026-12-14T20:00:00Z',
  days: [],
  nodes: [
    { id: 'period', type: 'period', label: '2026-12-14' },
    {
      id: 'topic:bread',
      type: 'topic',
      label: 'Sourdough',
      summary: 'Starter care and dough hydration',
      weight: 2,
    },
    { id: 'topic:k8s', type: 'topic', label: 'Kubernetes', summary: 'Pods', weight: 1 },
    {
      id: 'conv:c-1',
      type: 'conversation',
      label: 'Starter',
      summary: 'Feeding schedule',
      conversationId: 'c-1',
      importance: 0.8,
    },
    { id: 'conv:c-2', type: 'conversation', label: 'Hydration', conversationId: 'c-2' },
    { id: 'conv:c-3', type: 'conversation', label: 'Pods crash', conversationId: 'c-3' },
  ],
  edges: [
    { source: 'period', target: 'topic:bread', type: 'covers', weight: 2 },
    { source: 'period', target: 'topic:k8s', type: 'covers', weight: 1 },
    { source: 'topic:bread', target: 'conv:c-1', type: 'mentions', weight: 0.9, primary: true },
    { source: 'topic:bread', target: 'conv:c-2', type: 'mentions', weight: 0.8, primary: true },
    { source: 'topic:k8s', target: 'conv:c-3', type: 'mentions', weight: 1, primary: true },
    { source: 'topic:bread', target: 'topic:k8s', type: 'related', weight: 0.3 },
  ],
};

const weekGraph: MindMapGraph = {
  ...dayGraph,
  period: { kind: 'week', id: '2026-W51', start: '', end: '', days: [] },
  days: [
    { date: '2026-12-14', conversations: 3 },
    { date: '2026-12-15', conversations: 0 },
  ],
};

const mockUseMindMapQuery = jest.fn((kind: MindMapKind, _date: string) => ({
  data: kind === 'week' ? weekGraph : dayGraph,
  isLoading: false,
}));

jest.mock('~/data-provider/MindMap/queries', () => ({
  useMindMapEnabledQuery: () => ({ data: { enabled: true } }),
  useMindMapQuery: (kind: MindMapKind, date: string) => mockUseMindMapQuery(kind, date),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useDocumentTitle: () => undefined,
}));

jest.mock('~/hooks/Nav/useDrawerViewport', () => ({ __esModule: true, default: () => false }));

jest.mock('~/components/Chat/Menus/OpenSidebar', () => ({ __esModule: true, default: () => null }));

function ChatPage() {
  const { conversationId } = useParams();
  return <div data-testid="chat">{conversationId}</div>;
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/mindmap" element={<MindMapView />} />
        <Route path="/c/:conversationId" element={<ChatPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const lastCall = () => mockUseMindMapQuery.mock.calls[mockUseMindMapQuery.mock.calls.length - 1];

describe('MindMapView', () => {
  beforeEach(() => mockUseMindMapQuery.mockClear());

  test('renders topics and conversations as nodes', () => {
    renderAt('/mindmap?kind=day&date=2026-12-14');
    expect(lastCall()).toEqual(['day', '2026-12-14']);
    const canvas = screen.getByTestId('mindmap-canvas');
    for (const label of ['Sourdough', 'Kubernetes', 'Starter', 'Hydration', 'Pods crash']) {
      expect(within(canvas).getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByTestId('mindmap-node-period')).toBeInTheDocument();
  });

  test('clicking a conversation node opens the conversation', async () => {
    const user = userEvent.setup();
    renderAt('/mindmap?kind=day&date=2026-12-14');
    await user.click(screen.getByRole('button', { name: 'Pods crash' }));
    expect(screen.getByTestId('chat')).toHaveTextContent('c-3');
  });

  test('clicking a topic shows its summary and its conversations', async () => {
    const user = userEvent.setup();
    renderAt('/mindmap?kind=day&date=2026-12-14');
    await user.click(screen.getByRole('button', { name: 'Sourdough' }));
    const panel = screen.getByRole('complementary', { name: 'Sourdough' });
    expect(within(panel).getByText('Starter care and dough hydration')).toBeInTheDocument();
    await user.click(within(panel).getByText('Hydration'));
    expect(screen.getByTestId('chat')).toHaveTextContent('c-2');
  });

  test('week view lists its days, and a day opens the day map', async () => {
    const user = userEvent.setup();
    renderAt('/mindmap?kind=week&date=2026-12-16');
    expect(lastCall()).toEqual(['week', '2026-12-16']);
    await user.click(screen.getByText('3').closest('button') as HTMLElement);
    expect(lastCall()).toEqual(['day', '2026-12-14']);
  });

  test('previous and next move by one period', async () => {
    const user = userEvent.setup();
    renderAt('/mindmap?kind=week&date=2026-12-16');
    await user.click(screen.getByRole('button', { name: 'com_ui_mindmap_previous' }));
    expect(lastCall()).toEqual(['week', '2026-12-09']);
    await user.click(screen.getByRole('button', { name: 'com_ui_mindmap_day' }));
    await user.click(screen.getByRole('button', { name: 'com_ui_mindmap_next' }));
    expect(lastCall()).toEqual(['day', '2026-12-10']);
  });

  test('an empty period says so', () => {
    mockUseMindMapQuery.mockImplementationOnce(() => ({
      data: { ...dayGraph, status: 'empty', nodes: [], edges: [] },
      isLoading: false,
    }));
    renderAt('/mindmap?kind=day&date=2026-12-01');
    expect(screen.getByText('com_ui_mindmap_empty')).toBeInTheDocument();
  });
});

describe('mind map layout', () => {
  test('topics ring the period, conversations sit outside their topic', () => {
    const { nodes } = layoutMindMap(dayGraph.nodes, dayGraph.edges);
    const at = (id: string) => nodes.find((n) => n.id === id)!;
    const dist = (id: string) => Math.hypot(at(id).x, at(id).y);
    expect(at('period')).toMatchObject({ x: 0, y: 0 });
    expect(dist('conv:c-1')).toBeGreaterThan(dist('topic:bread'));
    expect(dist('topic:bread')).toBeGreaterThan(0);
    expect(at('conv:c-1').r).toBeGreaterThan(at('conv:c-2').r);
    expect(layoutMindMap(dayGraph.nodes, dayGraph.edges)).toEqual(
      layoutMindMap(dayGraph.nodes, dayGraph.edges),
    );
  });

  test('shiftDate crosses months and years', () => {
    expect(shiftDate('2026-12-31', 'day', 1)).toBe('2027-01-01');
    expect(shiftDate('2026-03-02', 'week', -1)).toBe('2026-02-23');
  });
});
