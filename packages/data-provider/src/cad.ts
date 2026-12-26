/**
 * CAD as a selectable type, shared by the fork's card and its server: path words, the labels
 * `cad_topology` prints, and the element list. The facts are cad-mcp's; nothing here measures.
 */
import type { DescribedElement, ElementRef, SelectionElement, SelectionKind } from './selection';

export const CAD_OPS = [
  'resize',
  'hole',
  'fillet',
  'chamfer',
  'extrude',
  'move',
  'remove',
] as const;
export type CadOp = (typeof CAD_OPS)[number];

/** A version label (`v4` or `4`) as cad-mcp's number; 1 when it names none. */
export function cadVersionNumber(value: unknown, fallback = 1): number {
  const match = /^\s*v?(\d+)\s*$/i.exec(String(value ?? ''));
  const n = match ? Number(match[1]) : Number.NaN;
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export type CadFate = 'preserved' | 'moved' | 'split' | 'replaced' | 'stale';

export interface CadAxis {
  direction?: number[];
  point?: number[];
}

export interface CadEntity {
  kind: 'body' | 'face' | 'edge' | 'vertex' | 'point';
  noun?: string;
  path: string;
  id?: string;
  body?: string;
  body_key?: string;
  key?: string;
  label?: string | null;
  index?: number;
  surface?: string;
  surface_type?: number;
  curve?: string;
  curve_type?: number;
  area?: number;
  length?: number;
  centroid?: number[];
  point?: number[];
  dir?: number[];
  normal?: number[] | null;
  axis?: CadAxis | null;
  radius?: number | null;
  major_radius?: number | null;
  size_mm?: number[];
  bbox_min?: number[];
  bbox_max?: number[];
  convexity?: string | null;
  angle_deg?: number;
  adjacency?: Record<string, number>;
  neighbours?: string[];
  faces?: string[] | number;
  edges?: string[] | number;
  vertices?: string[];
  face_paths?: string[];
  volume_mm3?: number;
  holes?: number;
  fillets?: number;
  hole?: {
    diameter?: number;
    radius?: number;
    through?: boolean;
    depth?: number;
    axis?: number[];
    axis_point?: number[];
  } | null;
  fillet?: { radius?: number; type?: string } | null;
  [key: string]: unknown;
}

export interface CadTopology {
  schema?: number;
  engine?: string;
  units?: string;
  bbox?: { min?: number[]; max?: number[] };
  bodies?: CadEntity[];
  faces?: CadEntity[];
  edges?: CadEntity[];
  vertices?: CadEntity[];
  points?: CadEntity[];
  counts?: Record<string, number>;
  view?: {
    triangles?: number;
    bytes?: number;
    coarse?: boolean;
    linear_tolerance?: number;
    angular_tolerance?: number;
  };
  limited?: Record<string, unknown> | null;
}

/** One version as `cad_history` lists it. */
export interface CadVersion {
  version: string;
  parent?: string | null;
  change?: string;
  engine?: string;
  mesh_sha256?: string;
  created_at?: string;
  [key: string]: unknown;
}

/** `cad_history`'s answer: the latest version label and every version, oldest first. */
export interface CadHistory {
  model_id: string;
  engine?: string;
  created_at?: string;
  latest?: string | null;
  versions: CadVersion[];
}

/** One element as `cad_topology` answers it, and as the card lists it. */
export interface CadElement extends SelectionElement {
  noun: string;
}

export interface CadPath {
  /** The body key: its label when the source set one, else its index. `body/<key>`. */
  body: string;
  kind: 'body' | 'face' | 'edge' | 'vertex' | 'point';
  index?: number;
}

const KIND_WORDS = new Set(['face', 'edge', 'vertex', 'point']);

/** Parses `body/<key>[/face|<edge|<vertex|<point>/<i>]`. Null for any other form. */
export function parseCadPath(path: string): CadPath | null {
  const parts = String(path ?? '').split('/');
  if (parts.length < 2 || parts[0] !== 'body' || !parts[1]) {
    return null;
  }
  if (parts.length === 2) {
    return { body: parts[1], kind: 'body' };
  }
  if (parts.length !== 4 || !KIND_WORDS.has(parts[2])) {
    return null;
  }
  const index = Number(parts[3]);
  if (!Number.isInteger(index) || index < 0) {
    return null;
  }
  return { body: parts[1], kind: parts[2] as CadPath['kind'], index };
}

export const isCadPath = (path: string): boolean => parseCadPath(path) != null;

export const cadBodyPath = (body: string): string => `body/${body}`;

export function cadPathOf(body: string, kind: CadPath['kind'], index?: number): string {
  return kind === 'body' ? cadBodyPath(body) : `body/${body}/${kind}/${index}`;
}

/** The body key a cad path names, whatever its kind. */
export function cadBodyOf(path: string): string {
  return parseCadPath(path)?.body ?? '';
}

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

function fmt(value: unknown): string {
  const text = num(value).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return text === '-0' || text === '' ? '0' : text;
}

const fmtVec = (values: unknown): string =>
  `(${(Array.isArray(values) ? values : []).map(fmt).join(', ')})`;

function unit(values: unknown): number[] {
  const v = (Array.isArray(values) ? values : [0, 0, 0]).map(Number);
  const len = Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
  return len > 0 ? v.map((x) => x / len) : [0, 0, 0];
}

function axisLetter(direction: unknown): string | null {
  const d = unit(direction);
  const letters = ['X', 'Y', 'Z'];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(Math.abs(d[i]) - 1) <= 1e-3) {
      return letters[i];
    }
  }
  return null;
}

function axisPhrase(direction: unknown): string {
  const letter = axisLetter(direction);
  if (!letter) {
    return fmtVec(unit(direction));
  }
  const d = unit(direction);
  return `${d['XYZ'.indexOf(letter)] > 0 ? '+' : '-'}${letter}`;
}

function axisPointPhrase(direction: unknown, point: unknown): string {
  const p = (Array.isArray(point) ? point : [0, 0, 0]).map(Number);
  const letter = axisLetter(direction);
  if (letter === 'X') {
    return fmtVec(p.slice(1, 3));
  }
  if (letter === 'Y') {
    return fmtVec([p[0], p[2]]);
  }
  if (letter === 'Z') {
    return fmtVec(p.slice(0, 2));
  }
  return fmtVec(p);
}

const indexOfPath = (path: string): number => Number(path.slice(path.lastIndexOf('/') + 1)) || 0;

/** All entities of a topology by path, in the order `cad_topology` lists them. */
export function cadEntities(topology: CadTopology): CadEntity[] {
  return [
    ...(topology.bodies ?? []),
    ...(topology.faces ?? []),
    ...(topology.edges ?? []),
    ...(topology.vertices ?? []),
    ...(topology.points ?? []),
  ];
}

export function cadIndex(topology: CadTopology): Map<string, CadEntity> {
  return new Map(cadEntities(topology).map((entity) => [entity.path, entity]));
}

/** The words `cad_topology` prints for an entity: `face 7 - hole d=5 mm, through, ...`. */
export function cadLabel(entity: CadEntity, topology: CadTopology): string {
  const bodyKey =
    entity.body_key ||
    cadBodyOf(entity.body ?? '') ||
    (entity.kind === 'body' ? entity.key || entity.path : '');
  if (entity.kind === 'body') {
    const key = entity.key ?? String(entity.index ?? 0);
    const size = entity.size_mm ?? [0, 0, 0];
    const volume = num(entity.volume_mm3) / 1000;
    const parts = [`body ${key} - ${fmt(size[0])}x${fmt(size[1])}x${fmt(size[2])} mm`];
    parts.push(`${volume.toFixed(2)} cm3`);
    if (entity.holes) {
      parts.push(`${entity.holes} holes`);
    }
    if (entity.fillets) {
      parts.push(`${entity.fillets} fillets`);
    }
    return parts.join(', ');
  }
  if (entity.kind === 'face') {
    const index = indexOfPath(entity.path);
    const surface = entity.surface;
    const hole = entity.hole;
    const fillet = entity.fillet;
    if (hole) {
      const through = hole.through ? 'through' : `depth ${fmt(hole.depth ?? 0)} mm`;
      const axis = axisPhrase(hole.axis ?? [0, 0, 1]);
      const point = axisPointPhrase(hole.axis ?? [0, 0, 1], hole.axis_point ?? [0, 0, 0]);
      return `face ${index} - hole d=${fmt(hole.diameter ?? 0)} mm, ${through}, axis ${axis} at ${point}, on body ${bodyKey}`;
    }
    if (fillet) {
      return `face ${index} - fillet r=${fmt(fillet.radius ?? 0)} mm, on body ${bodyKey}`;
    }
    if (surface === 'plane') {
      const size = entity.size_mm ?? [0, 0];
      return `face ${index} - planar, ${fmt(size[0])}x${fmt(size[1])} mm, normal ${axisPhrase(
        entity.normal ?? [0, 0, 1],
      )}, on body ${bodyKey}`;
    }
    if (surface === 'cylinder') {
      const axis = axisPhrase(entity.axis?.direction ?? [0, 0, 1]);
      const convexity = entity.convexity ?? 'cylinder';
      return `face ${index} - cylinder r=${fmt(entity.radius ?? 0)} mm, ${convexity}, axis ${axis}, on body ${bodyKey}`;
    }
    return `face ${index} - ${surface}, area ${fmt(entity.area)} mm2, on body ${bodyKey}`;
  }
  if (entity.kind === 'edge') {
    const index = indexOfPath(entity.path);
    const curve = entity.curve;
    const length = num(entity.length);
    const direction = entity.dir ?? [0, 0, 0];
    const convexity = entity.convexity;
    const angle = entity.angle_deg;
    const faces = Array.isArray(entity.faces) ? entity.faces : [];
    const faceIds = faces.length
      ? faces.map((path) => String(indexOfPath(path))).join(' and ')
      : 'no face';
    let shape: string;
    if (curve === 'line') {
      const along = axisLetter(direction);
      shape = `line ${fmt(length)} mm${along ? ` along ${along}` : ''}`;
    } else if (curve === 'circle') {
      shape = `circle r=${fmt(entity.radius ?? 0)} mm, ${fmt(length)} mm`;
    } else {
      shape = `${curve} ${fmt(length)} mm`;
    }
    let conv = '';
    if (convexity) {
      conv = `, ${convexity}`;
      if (angle != null && convexity !== 'smooth') {
        conv += ` ${fmt(angle)} deg`;
      }
    }
    return `edge ${index} - ${shape}${conv}, between faces ${faceIds}`;
  }
  if (entity.kind === 'vertex') {
    return `vertex ${indexOfPath(entity.path)} at ${fmtVec(entity.point ?? [0, 0, 0])}`;
  }
  if (entity.kind === 'point') {
    return `surface point on body ${bodyKey} at ${fmtVec(entity.point ?? [0, 0, 0])}`;
  }
  return `${entity.kind} ${entity.path}`;
}

/** The contract kind a CAD entity maps onto: faces, bodies and vertices are nodes. */
export function cadKind(entity: CadEntity): SelectionKind {
  return entity.kind === 'edge' ? 'edge' : 'node';
}

export function cadNoun(entity: CadEntity): string {
  return entity.noun || entity.kind;
}

export const cadRef = (
  modelId: string,
  version: number,
  path: string,
  type = 'cad',
): ElementRef => ({ type, container: { cad: modelId }, version, path });

/** Every element of a version's topology, in `cad_topology`'s order. */
export function cadElements(topology: CadTopology, modelId: string, version: number): CadElement[] {
  return cadEntities(topology).map((entity) => {
    const label = cadLabel(entity, topology);
    const position =
      entity.kind === 'vertex' || entity.kind === 'point' ? entity.point : entity.centroid;
    const size = entity.kind === 'body' || entity.kind === 'face' ? entity.size_mm : undefined;
    const rels =
      entity.kind === 'body' && Array.isArray(entity.face_paths)
        ? { contains: entity.face_paths }
        : entity.kind === 'face' && Array.isArray(entity.edges)
          ? { contains: entity.edges as string[] }
          : entity.kind === 'edge' && Array.isArray(entity.vertices) && entity.vertices.length >= 2
            ? { connects: [entity.vertices[0], entity.vertices[1]] as [string, string] }
            : undefined;
    return {
      ref: cadRef(modelId, version, entity.path),
      kind: cadKind(entity),
      noun: cadNoun(entity),
      label,
      props: {
        text: label,
        ...(position ? { position: position as [number, number] } : {}),
        ...(size ? { size: size as [number, number] } : {}),
        ...(entity.kind === 'edge' && Array.isArray(entity.faces)
          ? { faces: entity.faces as string[] }
          : {}),
      },
      ...(rels ? { rels } : {}),
    };
  });
}

export interface CadDescribeExtras {
  /** Candidate PARAMS entries and the hint, from `cad_topology` with detail = source. */
  params?: { name: string; value: number; dimension?: string; drives?: string[] }[];
  selectorHint?: {
    selector?: string | null;
    verified?: boolean;
    count?: number;
    message?: string;
    source?: string;
  } | null;
}

/**
 * The described element from the topology alone; the server's copy also carries the source
 * detail (`params`, `selector_hint`) it gets from `cad_topology`.
 */
export function cadDescribe(
  topology: CadTopology,
  ref: ElementRef,
  detail: 'ids' | 'source' | 'facts',
  extras: CadDescribeExtras = {},
): DescribedElement {
  const entity = cadIndex(topology).get(ref.path);
  const label = entity ? cadLabel(entity, topology) : ref.path;
  const kind: SelectionKind = entity
    ? cadKind(entity)
    : ref.path.includes('/edge/')
      ? 'edge'
      : 'node';
  const noun = entity ? cadNoun(entity) : ref.path.split('/')[2] || 'body';
  const base: DescribedElement = { ref, kind, noun, label };
  if (detail === 'ids') {
    return base;
  }
  const excerpt: [number, string][] = [];
  let line = 1;
  if (detail === 'source') {
    for (const param of extras.params ?? []) {
      const drives = param.drives?.length ? ` (${param.drives.length} more)` : '';
      excerpt.push([
        line++,
        `param ${param.name} = ${fmt(param.value)}${param.dimension ? ` -> ${param.dimension}` : ''}${drives}`,
      ]);
    }
    const hint = extras.selectorHint;
    if (hint) {
      const text = hint.verified
        ? `selector_hint: ${hint.selector} (verified, ${hint.count ?? 0})`
        : `selector_hint: none found${hint.selector ? ` (closest ${hint.selector}, ${hint.count ?? 0})` : ''}`;
      excerpt.push([line++, text]);
    }
    if (excerpt.length === 0) {
      excerpt.push([line++, label]);
    }
  }
  return {
    ...base,
    ...(excerpt.length > 0 ? { excerpt } : {}),
  };
}
