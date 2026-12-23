import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Spinner } from '@librechat/client';
import { ChevronLeft, ChevronRight, Maximize2, X } from 'lucide-react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from 'react';
import type { MindMapKind } from '~/data-provider/MindMap/queries';
import type { MindMapLayout, PlacedNode } from './layout';
import { useMindMapEnabledQuery, useMindMapQuery } from '~/data-provider/MindMap/queries';
import { layoutMindMap, shiftDate, todayUtc } from './layout';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import { useDocumentTitle, useLocalize } from '~/hooks';
import { getAppTitle } from '~/utils/documentTitle';
import { cn } from '~/utils';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TAP_SLOP = 6;

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

type View = { x: number; y: number; k: number };

function anchorOf(n: PlacedNode) {
  if (n.type === 'topic') {
    return 'middle';
  }
  return n.side > 0 ? 'start' : 'end';
}

function MindMapCanvas({
  layout,
  selected,
  onTopic,
  onConversation,
  fitLabel,
}: {
  layout: MindMapLayout;
  selected: string | null;
  onTopic: (id: string) => void;
  onConversation: (conversationId: string) => void;
  fitLabel: string;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(0);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });

  const fit = useCallback(() => {
    const el = svgRef.current;
    const w = el?.clientWidth || 800;
    const h = el?.clientHeight || 600;
    const { minX, minY, maxX, maxY } = layout.bounds;
    const k = Math.min(w / (maxX - minX), h / (maxY - minY), 1.5);
    setView({ k, x: w / 2 - ((minX + maxX) / 2) * k, y: h / 2 - ((minY + maxY) / 2) * k });
  }, [layout]);

  useEffect(() => {
    fit();
  }, [fit]);

  const zoomAt = (px: number, py: number, factor: number) =>
    setView((v) => {
      const k = Math.min(4, Math.max(0.15, v.k * factor));
      const f = k / v.k;
      return { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f };
    });

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (pointers.current.size === 0) {
      moved.current = 0;
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) {
      return;
    }
    const cur = { x: e.clientX, y: e.clientY };
    if (pointers.current.size === 1) {
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      moved.current += Math.abs(dx) + Math.abs(dy);
      if (moved.current > TAP_SLOP) {
        /** Capture only once it is a drag, so a tap still clicks the node under it. */
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
    } else if (pointers.current.size === 2) {
      const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const rect = e.currentTarget.getBoundingClientRect();
        const before = Math.hypot(prev.x - other.x, prev.y - other.y) || 1;
        const after = Math.hypot(cur.x - other.x, cur.y - other.y);
        moved.current += TAP_SLOP;
        zoomAt((cur.x + other.x) / 2 - rect.left, (cur.y + other.y) / 2 - rect.top, after / before);
      }
    }
    pointers.current.set(e.pointerId, cur);
  };

  const onPointerEnd = (e: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
  };

  const onWheel = (e: ReactWheelEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    zoomAt(e.clientX - rect.left, e.clientY - rect.top, e.deltaY < 0 ? 1.15 : 1 / 1.15);
  };

  const activate = (node: PlacedNode) => {
    if (moved.current > TAP_SLOP) {
      return;
    }
    if (node.type === 'conversation' && node.conversationId) {
      onConversation(node.conversationId);
    } else if (node.type === 'topic') {
      onTopic(node.id);
    }
  };

  const ordered = [...layout.nodes].sort(
    (a, b) => Number(a.type === 'topic') - Number(b.type === 'topic'),
  );

  return (
    <div className="absolute inset-0">
      <svg
        ref={svgRef}
        data-testid="mindmap-canvas"
        className="h-full w-full cursor-grab touch-none select-none active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onWheel={onWheel}
      >
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {layout.edges.map((e) => {
            const key = `${e.type}:${e.source}:${e.target}`;
            if (e.type === 'related') {
              const cx = ((e.x1 + e.x2) / 2) * 0.35;
              const cy = ((e.y1 + e.y2) / 2) * 0.35;
              return (
                <path
                  key={key}
                  d={`M ${e.x1} ${e.y1} Q ${cx} ${cy} ${e.x2} ${e.y2}`}
                  fill="none"
                  className="text-file-code stroke-current"
                  strokeWidth={1 + 4 * e.weight}
                  strokeDasharray="6 5"
                  opacity={0.7}
                />
              );
            }
            return (
              <line
                key={key}
                x1={e.x1}
                y1={e.y1}
                x2={e.x2}
                y2={e.y2}
                className="text-text-secondary stroke-current"
                strokeWidth={e.type === 'covers' ? 2 : 1 + 2 * e.weight}
                strokeDasharray={e.primary === false ? '3 4' : undefined}
                opacity={e.type === 'covers' ? 0.5 : 0.2 + 0.5 * e.weight}
              />
            );
          })}
          {ordered.map((n) => {
            const isTopic = n.type === 'topic';
            const isConversation = n.type === 'conversation';
            const interactive = isTopic || isConversation;
            return (
              <g
                key={n.id}
                data-testid={`mindmap-node-${n.id}`}
                transform={`translate(${n.x} ${n.y})`}
                role={interactive ? 'button' : undefined}
                tabIndex={interactive ? 0 : undefined}
                aria-label={interactive ? n.label : undefined}
                aria-pressed={isTopic ? selected === n.id : undefined}
                className={cn(interactive && 'cursor-pointer focus:outline-none')}
                onClick={() => activate(n)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    moved.current = 0;
                    activate(n);
                  }
                }}
              >
                <title>{n.summary ? `${n.label}\n${n.summary}` : n.label}</title>
                <circle
                  r={n.r}
                  className={cn(
                    'fill-current',
                    n.type === 'period' && 'text-text-primary',
                    isTopic && 'text-link',
                    isConversation && 'text-file-sheet',
                  )}
                  stroke={selected === n.id ? 'currentColor' : undefined}
                  strokeWidth={selected === n.id ? 4 : undefined}
                  opacity={isConversation ? 0.85 : 1}
                />
                {n.type === 'period' ? null : (
                  <text
                    x={isTopic ? 0 : n.side * (n.r + 5)}
                    y={isTopic ? n.r + 16 : 0}
                    textAnchor={anchorOf(n)}
                    dominantBaseline={isTopic ? undefined : 'middle'}
                    className={cn(
                      'text-text-primary fill-current',
                      isTopic ? 'text-1sm font-semibold' : 'text-xs',
                    )}
                  >
                    {clip(n.label, isTopic ? 30 : 28)}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      <Button
        size="icon"
        variant="outline"
        aria-label={fitLabel}
        className="absolute top-3 right-3 h-9 w-9"
        onClick={fit}
      >
        <Maximize2 className="h-4 w-4" aria-hidden="true" />
      </Button>
    </div>
  );
}

export default function MindMapView() {
  const localize = useLocalize();
  const navigate = useNavigate();
  const isSmallScreen = useDrawerViewport();
  const [params, setParams] = useSearchParams();
  const kind: MindMapKind = params.get('kind') === 'week' ? 'week' : 'day';
  const rawDate = params.get('date') ?? '';
  const date = DATE_RE.test(rawDate) ? rawDate : todayUtc();
  const [selected, setSelected] = useState<string | null>(null);
  useDocumentTitle(`${localize('com_ui_mindmap')} | ${getAppTitle()}`);

  const { data: enabled } = useMindMapEnabledQuery();
  const { data, isLoading } = useMindMapQuery(kind, date);
  const layout = useMemo(() => layoutMindMap(data?.nodes ?? [], data?.edges ?? []), [data]);

  const go = (nextKind: MindMapKind, nextDate: string) => {
    setSelected(null);
    setParams({ kind: nextKind, date: nextDate });
  };
  const openConversation = useCallback(
    (conversationId: string) => navigate(`/c/${conversationId}`),
    [navigate],
  );

  if (enabled?.enabled === false) {
    return <Navigate to="/c/new" replace />;
  }

  const topic = data?.nodes.find((n) => n.id === selected && n.type === 'topic');
  const topicConversations = topic
    ? (data?.edges ?? [])
        .filter((e) => e.type === 'mentions' && e.source === topic.id)
        .sort((a, b) => b.weight - a.weight)
        .map((e) => data?.nodes.find((n) => n.id === e.target))
        .filter((n): n is NonNullable<typeof n> => !!n?.conversationId)
    : [];
  const days = data?.period.kind === 'week' ? data.days : [];
  const hasGraph = layout.nodes.some((n) => n.type !== 'period');

  return (
    <div className="bg-surface-primary-alt text-text-primary flex h-full w-full min-w-0 flex-col">
      <header className="z-20 flex min-h-14 w-full shrink-0 flex-wrap items-center gap-2 px-3 py-2 md:px-6">
        {isSmallScreen && <OpenSidebar />}
        <h1 className="me-auto text-base font-semibold">{localize('com_ui_mindmap')}</h1>
        <div role="group" className="border-border-light flex rounded-lg border p-0.5">
          {(['day', 'week'] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={kind === k}
              onClick={() => go(k, date)}
              className={cn(
                'rounded-md px-3 py-1 text-sm',
                kind === k ? 'bg-surface-active font-semibold' : 'text-text-secondary',
              )}
            >
              {localize(k === 'day' ? 'com_ui_mindmap_day' : 'com_ui_mindmap_week')}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="icon"
            variant="ghost"
            aria-label={localize('com_ui_mindmap_previous')}
            onClick={() => go(kind, shiftDate(date, kind, -1))}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
          <input
            type="date"
            aria-label={localize('com_ui_mindmap_date')}
            value={date}
            onChange={(e) => DATE_RE.test(e.target.value) && go(kind, e.target.value)}
            className="border-border-light bg-surface-primary rounded-md border px-2 py-1 text-sm"
          />
          <Button
            size="icon"
            variant="ghost"
            aria-label={localize('com_ui_mindmap_next')}
            onClick={() => go(kind, shiftDate(date, kind, 1))}
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button variant="ghost" onClick={() => go(kind, todayUtc())}>
            {localize('com_ui_mindmap_today')}
          </Button>
        </div>
      </header>
      {days.length > 0 && (
        <nav className="flex shrink-0 gap-1 overflow-x-auto px-3 pb-2 md:px-6">
          {days.map((d) => (
            <button
              key={d.date}
              type="button"
              onClick={() => go('day', d.date)}
              className="border-border-light hover:bg-surface-hover flex shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs"
            >
              <span>
                {new Date(`${d.date}T00:00:00Z`).toLocaleDateString(undefined, {
                  weekday: 'short',
                  day: 'numeric',
                  timeZone: 'UTC',
                })}
              </span>
              <span className="text-text-secondary">{d.conversations}</span>
            </button>
          ))}
        </nav>
      )}
      <main className="relative min-h-0 flex-1 overflow-hidden">
        {hasGraph && (
          <MindMapCanvas
            layout={layout}
            selected={selected}
            onTopic={(id) => setSelected((cur) => (cur === id ? null : id))}
            onConversation={openConversation}
            fitLabel={localize('com_ui_mindmap_fit')}
          />
        )}
        {(isLoading || data?.status === 'building') && (
          <div
            role="status"
            className="bg-surface-secondary absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full px-3 py-1 text-sm shadow"
          >
            <Spinner className="h-4 w-4" />
            {localize('com_ui_mindmap_building')}
          </div>
        )}
        {!isLoading && !hasGraph && data?.status !== 'building' && (
          <p className="text-text-secondary absolute inset-0 flex items-center justify-center p-6 text-center text-sm">
            {localize(data?.status === 'error' ? 'com_ui_mindmap_error' : 'com_ui_mindmap_empty')}
          </p>
        )}
        {topic && (
          <aside
            aria-label={topic.label}
            className="bg-surface-primary border-border-light absolute inset-x-0 bottom-0 max-h-[50%] overflow-y-auto rounded-t-xl border p-4 shadow-lg sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-80 sm:rounded-xl"
          >
            <div className="mb-2 flex items-start gap-2">
              <h2 className="flex-1 font-semibold">{topic.label}</h2>
              <button
                type="button"
                aria-label={localize('com_ui_close')}
                onClick={() => setSelected(null)}
                className="text-text-secondary"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {topic.summary && <p className="text-text-secondary mb-3 text-sm">{topic.summary}</p>}
            <ul className="flex flex-col gap-1">
              {topicConversations.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => c.conversationId && openConversation(c.conversationId)}
                    className="hover:bg-surface-hover w-full rounded-md px-2 py-1 text-start text-sm"
                  >
                    <span className="block font-medium">{c.label}</span>
                    {c.summary && (
                      <span className="text-text-secondary block text-xs">{c.summary}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </main>
    </div>
  );
}
