import type { MindMapEdge, MindMapNode } from '~/data-provider/MindMap/queries';

export type PlacedNode = MindMapNode & { x: number; y: number; r: number; side: 1 | -1 };
export type PlacedEdge = MindMapEdge & { x1: number; y1: number; x2: number; y2: number };
export type MindMapLayout = {
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
};

const TOPIC_RING = 200;
const CONV_RING = 380;
const CONV_STAGGER = 70;

/**
 * Radial layout: the period in the centre, topics on an inner ring with angular sectors sized
 * by their conversations, each conversation on the outer ring inside its primary topic's sector.
 */
export function layoutMindMap(nodes: MindMapNode[], edges: MindMapEdge[]): MindMapLayout {
  const topics = nodes.filter((n) => n.type === 'topic');
  const conversations = nodes.filter((n) => n.type === 'conversation');
  const primaryOf = new Map<string, string>();
  for (const e of edges) {
    if (e.type === 'mentions' && e.primary !== false && !primaryOf.has(e.target)) {
      primaryOf.set(e.target, e.source);
    }
  }
  const membersOf = new Map<string, MindMapNode[]>(topics.map((t) => [t.id, []]));
  const orphans: MindMapNode[] = [];
  for (const c of conversations) {
    const members = membersOf.get(primaryOf.get(c.id) ?? '');
    if (members) {
      members.push(c);
    } else {
      orphans.push(c);
    }
  }

  const placed = new Map<string, PlacedNode>();
  const put = (n: MindMapNode, angle: number, radius: number, r: number) => {
    const x = Math.round(Math.cos(angle) * radius);
    const y = Math.round(Math.sin(angle) * radius);
    placed.set(n.id, { ...n, x, y, r, side: x < -1 ? -1 : 1 });
  };

  const period = nodes.find((n) => n.type === 'period');
  if (period) {
    placed.set(period.id, { ...period, x: 0, y: 0, r: 26, side: 1 });
  }

  const shares = topics.map((t) => Math.max(1, membersOf.get(t.id)?.length ?? 0));
  const total = shares.reduce((s, x) => s + x, 0) + orphans.length;
  let cursor = -Math.PI / 2;
  topics.forEach((topic, i) => {
    const span = (2 * Math.PI * shares[i]) / Math.max(1, total);
    const ring = topics.length === 1 && orphans.length === 0 ? TOPIC_RING * 0.7 : TOPIC_RING;
    put(topic, cursor + span / 2, ring, 14 + 5 * Math.sqrt(topic.weight ?? 1));
    const members = membersOf.get(topic.id) ?? [];
    members.forEach((c, j) => {
      const angle = cursor + (span * (j + 0.5)) / members.length;
      const radius = CONV_RING + (members.length > 6 && j % 2 === 1 ? CONV_STAGGER : 0);
      put(c, angle, radius, 7 + 9 * Math.min(1, c.importance ?? 0.3));
    });
    cursor += span;
  });
  orphans.forEach((c, j) => {
    const span = (2 * Math.PI) / Math.max(1, total);
    put(c, cursor + span * (j + 0.5), CONV_RING, 7 + 9 * Math.min(1, c.importance ?? 0.3));
  });

  const placedEdges: PlacedEdge[] = [];
  for (const e of edges) {
    const a = placed.get(e.source);
    const b = placed.get(e.target);
    if (a && b) {
      placedEdges.push({ ...e, x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }
  }
  const all = [...placed.values()];
  const pad = 140;
  const bounds = {
    minX: Math.min(0, ...all.map((n) => n.x)) - pad,
    minY: Math.min(0, ...all.map((n) => n.y)) - pad / 2,
    maxX: Math.max(0, ...all.map((n) => n.x)) + pad,
    maxY: Math.max(0, ...all.map((n) => n.y)) + pad / 2,
  };
  return { nodes: all, edges: placedEdges, bounds };
}

/** Moves a YYYY-MM-DD date by whole periods. */
export function shiftDate(date: string, kind: 'day' | 'week', steps: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const time = Date.UTC(y, m - 1, d) + steps * (kind === 'week' ? 7 : 1) * 86_400_000;
  return new Date(time).toISOString().slice(0, 10);
}

/** Periods are UTC days on the server, so "today" is the UTC date. */
export function todayUtc(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}
