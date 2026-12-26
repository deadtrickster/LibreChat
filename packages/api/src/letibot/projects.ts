/**
 * Projects as a chat reads them: `GET /projects` lists every project head-api knows (registry rows
 * and auto-projects named by a folder label), `GET /projects/{name}` one project with its sessions,
 * seats, rooms and board rows. Both are owner-only like the seats routes: `403 not_owner` passes
 * through untouched so the client hides the area. An older head answers 404 and the area is hidden.
 *
 * A project stores only its name, its folder per box and its defaults; everything else is read live
 * from the existing session, who and room reads and grouped by the project's keys.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadAnswer, LetibotHeadDeps, LetibotRefusal } from './target';
import type { LetibotSession } from './sessions';
import type { LetibotRoom, LetibotRoomSeat } from './rooms';
import type { LetibotSeatTodo } from './seats';
import { PROJECT_NAME, parseSession } from './sessions';
import { parseRoom, parseRoomSeat } from './rooms';
import { parseTodo } from './seats';
import {
  isPresent,
  letibotHeadCall as headCall,
  resolveLetibotTarget as resolveTarget,
} from './target';

/** One project row, as `GET /v1/projects` lists it. */
export type LetibotProject = {
  name: string;
  /** The project's folder on each box, `~`-relative or absolute on that box. */
  folders: Record<string, string>;
  keys: string[];
  default_box: string;
  model: string;
  mode: string;
  engine: string;
  sessions: number;
  live: number;
  seats: number;
  open_cards: number;
  open_rows: number;
  last_activity_ms: number;
  /** False for an auto-project: a folder label nobody has named in the registry yet. */
  registered: boolean;
  /** The project's boxes, best candidate first; `path` is the folder as head-api resolved it. */
  boxes: LetibotProjectBox[];
  /** The boxes a new session may go to, best first; empty for an auto-project. */
  prefer: string[];
  /** Opted in to lake placement: any box may run a session. Absent on heads before it exists. */
  lake?: boolean;
};

export type LetibotProjectBox = {
  box: string;
  folder: string;
  path: string;
  key: string;
  rank: number;
};

/** The room of one of the project's keys; `box` names the box whose room it is, when sent. */
export type LetibotProjectRoom = LetibotRoom & { box?: string };

/** The open board rows of one seat or session of the project. */
export type LetibotProjectBoard = {
  seat: string;
  name: string;
  box: string;
  rows: LetibotSeatTodo[];
};

/** One project with what is live in it, as `GET /v1/projects/{name}` answers. */
export type LetibotProjectDetail = LetibotProject & {
  sessions_list: LetibotSession[];
  seats_list: LetibotRoomSeat[];
  rooms: LetibotProjectRoom[];
  boards: LetibotProjectBoard[];
  /** Why the coordinator could not be read: seats and board rows are then missing, not empty. */
  rooms_error?: string;
};

export type LetibotProjectsFailure = { ok: false; status: number; code: string; message: string };
export type LetibotProjectsResult =
  | { ok: true; projects: LetibotProject[] }
  | LetibotProjectsFailure;
export type LetibotProjectResult =
  | { ok: true; project: LetibotProjectDetail }
  | LetibotProjectsFailure;

export interface LetibotProjectsRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
}

export interface LetibotProjectRequest extends LetibotProjectsRequest {
  name: unknown;
}

/** A project name is a registry key or a folder label: one short line, no slash. */
export const MAX_PROJECT_NAME_LENGTH = 200;

function failure(status: number, code: string, message: string): LetibotProjectsFailure {
  return { ok: false, status, code, message };
}

function targetFailure(refusal: LetibotRefusal): LetibotProjectsFailure {
  const code = /^[a-z][a-z_]*$/.test(refusal.error) ? refusal.error : 'bad_request';
  return failure(refusal.status, code, refusal.error);
}

const CODE_BY_STATUS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'not_owner',
  404: 'no_project',
  503: 'room_unreachable',
};

function headFailure(status: number, data: unknown): LetibotProjectsFailure {
  const error = (data as { error?: unknown } | null)?.error;
  const code = (error as { code?: unknown } | null)?.code;
  const message = (error as { message?: unknown } | null)?.message;
  const named = isPresent(code) ? (code as string).trim() : CODE_BY_STATUS[status];
  let sentence = `head-api answered ${status}`;
  if (isPresent(message)) {
    sentence = (message as string).trim();
  } else if (isPresent(error)) {
    sentence = (error as string).trim();
  }
  return failure(status in CODE_BY_STATUS ? status : 502, named ?? 'head_failed', sentence);
}

/** A project name the route puts in a path, or the refusal. */
export function projectNameRefusal(name: unknown): LetibotProjectsFailure | null {
  if (!isPresent(name)) {
    return failure(400, 'project_required', 'a project name is required');
  }
  const trimmed = (name as string).trim();
  const dirty = Array.from(trimmed).some((char) => {
    const point = char.codePointAt(0) ?? 0;
    return char === '/' || point <= 0x1f || point === 0x7f;
  });
  if (trimmed.length > MAX_PROJECT_NAME_LENGTH || dirty) {
    return failure(400, 'project_invalid', 'a project name is one short word, e.g. stroppy');
  }
  return null;
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;

const text = (value: unknown): string => (isPresent(value) ? (value as string).trim() : '');

function parseBoxes(value: unknown): LetibotProjectBox[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null)
    .filter((b) => isPresent(b.box))
    .map((b, index) => ({
      box: text(b.box),
      folder: text(b.folder),
      path: text(b.path) || text(b.folder),
      key: text(b.key),
      rank: typeof b.rank === 'number' && Number.isInteger(b.rank) ? b.rank : index,
    }))
    .sort((a, b) => a.rank - b.rank);
}

function parseFolders(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return out;
  }
  for (const [box, path] of Object.entries(value as Record<string, unknown>)) {
    if (isPresent(box) && isPresent(path)) {
      out[box.trim()] = (path as string).trim();
    }
  }
  return out;
}

export function parseProject(value: unknown): LetibotProject | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (!isPresent(row.name)) {
    return null;
  }
  const last = row.last_activity_ms;
  const boxes = parseBoxes(row.boxes);
  const folders = parseFolders(row.folders);
  for (const b of boxes) {
    if (!(b.box in folders) && b.folder !== '') {
      folders[b.box] = b.folder;
    }
  }
  return {
    name: (row.name as string).trim(),
    folders,
    boxes,
    prefer: Array.isArray(row.prefer) ? row.prefer.filter(isPresent).map((b) => b.trim()) : [],
    keys: Array.isArray(row.keys) ? row.keys.filter(isPresent).map((key) => key.trim()) : [],
    default_box: text(row.default_box),
    model: text(row.model),
    mode: text(row.mode),
    engine: text(row.engine) || 'letibot',
    sessions: count(row.sessions),
    live: count(row.live),
    seats: count(row.seats),
    open_cards: count(row.open_cards),
    open_rows: count(row.open_rows),
    last_activity_ms: typeof last === 'number' && Number.isFinite(last) && last > 0 ? last : 0,
    registered: row.registered === true,
    ...(row.lake === true ? { lake: true } : {}),
  };
}

function list<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  return Array.isArray(value) ? value.map(parse).filter((item): item is T => item !== null) : [];
}

function parseTodos(value: unknown): LetibotSeatTodo[] {
  return list(value, parseTodo);
}

/**
 * The board rows of the project's seats and sessions: a list of `{seat, name?, box?, rows}`, or a
 * map of seat id to rows. A seat with no open rows is left out.
 */
function parseBoards(value: unknown): LetibotProjectBoard[] {
  const boards: LetibotProjectBoard[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'object' || item === null) {
        continue;
      }
      const row = item as Record<string, unknown>;
      const seat = text(row.seat) || text(row.id);
      if (seat === '') {
        continue;
      }
      boards.push({ seat, name: text(row.name), box: text(row.box), rows: parseTodos(row.rows) });
    }
  } else if (typeof value === 'object' && value !== null) {
    for (const [seat, rows] of Object.entries(value as Record<string, unknown>)) {
      if (isPresent(seat)) {
        boards.push({ seat: seat.trim(), name: '', box: '', rows: parseTodos(rows) });
      }
    }
  }
  return boards.filter((board) => board.rows.length > 0);
}

function parseProjectRoom(value: unknown): LetibotProjectRoom | null {
  const room = parseRoom(value);
  if (room === null) {
    return null;
  }
  const box = text((value as Record<string, unknown>).box);
  return box === '' ? room : { ...room, box };
}

export function parseProjectDetail(value: unknown): LetibotProjectDetail | null {
  const data = value as Record<string, unknown> | null;
  /* The head may wrap the row as `{project: {...}}` or answer the row itself. */
  const row =
    typeof data?.project === 'object' && data.project !== null
      ? (data.project as Record<string, unknown>)
      : data;
  const project = parseProject(row);
  if (project === null || row == null) {
    return null;
  }
  const sessions = list(row.sessions, parseSession);
  const seats = list(row.seats, parseRoomSeat);
  return {
    ...project,
    /* The detail's lists replace the counts' keys, so the counts come from the lists themselves. */
    sessions: Array.isArray(row.sessions) ? sessions.length : project.sessions,
    live: Array.isArray(row.sessions) ? sessions.filter((s) => s.live).length : project.live,
    seats: Array.isArray(row.seats) ? seats.length : project.seats,
    sessions_list: sessions,
    seats_list: seats,
    rooms: list(row.rooms, parseProjectRoom),
    /* head-api names the list `board`; `boards` is kept for the shape the design first wrote. */
    boards: parseBoards(row.board ?? row.boards),
    ...(isPresent(row.rooms_error) ? { rooms_error: (row.rooms_error as string).trim() } : {}),
  };
}

async function projectsCall(
  deps: LetibotHeadDeps,
  request: LetibotProjectsRequest,
  path: string,
): Promise<LetibotHeadAnswer | LetibotProjectsFailure> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer = await headCall(deps, target.apiKey, `${target.baseURL}${path}`, {
    method: 'GET',
  });
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  return answer;
}

/** Every project, registry rows and auto-projects, as head-api orders them. */
export async function fetchLetibotProjects(
  deps: LetibotHeadDeps,
  request: LetibotProjectsRequest,
): Promise<LetibotProjectsResult> {
  const answer = await projectsCall(deps, request, '/projects');
  if ('ok' in answer) {
    return answer;
  }
  const rows = (answer.data as { projects?: unknown } | null)?.projects;
  return { ok: true, projects: list(rows, parseProject) };
}

/** One project with its sessions, seats, rooms and board rows. */
export async function fetchLetibotProject(
  deps: LetibotHeadDeps,
  request: LetibotProjectRequest,
): Promise<LetibotProjectResult> {
  const refusal = projectNameRefusal(request.name);
  if (refusal !== null) {
    return refusal;
  }
  const name = (request.name as string).trim();
  const answer = await projectsCall(deps, request, `/projects/${encodeURIComponent(name)}`);
  if ('ok' in answer) {
    return answer;
  }
  const project = parseProjectDetail(answer.data);
  if (project === null) {
    return failure(502, 'head_failed', 'head-api answered a project without its row');
  }
  return { ok: true, project };
}

/** What head-api found at a folder on a box, as `POST /v1/folders/check` answers. */
export type LetibotFolderCheck = {
  host: string;
  /** The registry's name for the box; `local` resolves to head-api's own box. */
  box: string;
  folder: string;
  /** Absolute on that box; empty when it could not be resolved. */
  path: string;
  ok: boolean;
  dir: boolean;
  git: boolean;
  /** The project the path is in, registered or an auto label; empty for none. */
  project: string;
  registered: boolean;
  /** Why the folder cannot hold a session; empty when it can. */
  why: string;
};

export type LetibotFolderCheckResult =
  | { ok: true; check: LetibotFolderCheck }
  | LetibotProjectsFailure;

export interface LetibotFolderCheckRequest extends LetibotProjectsRequest {
  host: unknown;
  folder: unknown;
}

/** A new registry row: the folder per box and the optional defaults. */
export interface LetibotProjectSaveRequest extends LetibotProjectsRequest {
  name: unknown;
  folders: unknown;
  prefer?: unknown;
  model?: unknown;
  mode?: unknown;
  engine?: unknown;
}

/** The longest box name or folder path a chat sends. */
const MAX_BOX_LENGTH = 200;
const MAX_FOLDER_LENGTH = 1024;

/** Codes head-api answers for these calls, passed through under their own status. */
const PASS_STATUS = new Set([400, 401, 403, 404, 409, 500, 502]);

function writeFailure(status: number, data: unknown): LetibotProjectsFailure {
  const named = headFailure(status, data);
  return PASS_STATUS.has(status) ? { ...named, status } : named;
}

async function projectsWrite(
  deps: LetibotHeadDeps,
  request: LetibotProjectsRequest,
  path: string,
  init: { method: string; body: unknown },
  expect: number,
): Promise<LetibotHeadAnswer | LetibotProjectsFailure> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer = await headCall(deps, target.apiKey, `${target.baseURL}${path}`, init);
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== expect && answer.status !== 200) {
    return writeFailure(answer.status, answer.data);
  }
  return answer;
}

export function parseFolderCheck(value: unknown): LetibotFolderCheck | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (typeof row.ok !== 'boolean') {
    return null;
  }
  return {
    host: text(row.host),
    box: text(row.box) || text(row.host),
    folder: text(row.folder),
    path: text(row.path),
    ok: row.ok,
    dir: row.dir === true,
    git: row.git === true,
    project: text(row.project),
    registered: row.registered === true,
    why: text(row.why),
  };
}

/** Asks the box whether a folder exists there, is a git work tree, and which project holds it. */
export async function checkLetibotFolder(
  deps: LetibotHeadDeps,
  request: LetibotFolderCheckRequest,
): Promise<LetibotFolderCheckResult> {
  const host = text(request.host);
  const folder = text(request.folder);
  if (host === '' || host.length > MAX_BOX_LENGTH) {
    return failure(400, 'invalid_request', 'a box is required');
  }
  if (folder === '' || folder.length > MAX_FOLDER_LENGTH) {
    return failure(400, 'invalid_request', 'a folder is required');
  }
  const answer = await projectsWrite(
    deps,
    request,
    '/folders/check',
    { method: 'POST', body: { host, folder } },
    200,
  );
  if ('ok' in answer) {
    return answer;
  }
  const check = parseFolderCheck(answer.data);
  if (check === null) {
    return failure(502, 'head_failed', 'head-api answered a folder check without its result');
  }
  return { ok: true, check };
}

/** Writes a new registry row and answers the project as `GET /v1/projects/{name}` reads it. */
export async function saveLetibotProject(
  deps: LetibotHeadDeps,
  request: LetibotProjectSaveRequest,
): Promise<LetibotProjectResult> {
  const name = text(request.name);
  if (!PROJECT_NAME.test(name)) {
    return failure(400, 'invalid_project', 'a project name is letters, digits, - and _');
  }
  const folders = parseFolders(request.folders);
  const boxes = Object.keys(folders);
  if (
    boxes.length === 0 ||
    boxes.some((box) => box.length > MAX_BOX_LENGTH || folders[box].length > MAX_FOLDER_LENGTH)
  ) {
    return failure(400, 'invalid_project', 'a project needs a folder on at least one box');
  }
  const body: Record<string, unknown> = { folders };
  if (request.prefer !== undefined && request.prefer !== null) {
    if (!Array.isArray(request.prefer) || !request.prefer.every(isPresent)) {
      return failure(400, 'invalid_project', 'prefer is a list of boxes');
    }
    body.prefer = request.prefer.map((box: string) => box.trim());
  }
  for (const key of ['model', 'mode', 'engine'] as const) {
    const value = request[key];
    if (value === undefined || value === null || value === '') {
      continue;
    }
    if (typeof value !== 'string' || value.length > MAX_BOX_LENGTH) {
      return failure(400, 'invalid_project', `${key} must be a short string`);
    }
    if (value.trim() !== '') {
      body[key] = value.trim();
    }
  }
  const answer = await projectsWrite(
    deps,
    request,
    `/projects/${encodeURIComponent(name)}`,
    { method: 'PUT', body },
    201,
  );
  if ('ok' in answer) {
    return answer;
  }
  const project = parseProjectDetail(answer.data);
  if (project === null) {
    return failure(502, 'head_failed', 'head-api answered a saved project without its row');
  }
  return { ok: true, project };
}
