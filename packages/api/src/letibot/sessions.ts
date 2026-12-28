/**
 * The session switcher's server half: list the letibot sessions head-api holds for an owner key
 * and wake a stored one. Both calls carry the requesting user's own stored key for the endpoint.
 *
 * head-api answers `/sessions` newest activity first and `/sessions/{id}/wake` with the row it
 * made live. Its 403/404/409 refusals pass through by code: the panel tells a key that cannot
 * list sessions from a session held on another machine or one the store no longer has.
 */
import { logger } from '@librechat/data-schemas';
import type { LetibotDeps, LetibotRequest } from './head';
import { MAX_MODEL_LENGTH, headCall, present, resolveTarget } from './head';

const SESSION_STATES = ['running', 'asking', 'idle', 'stopped'] as const;

export type LetibotSessionState = (typeof SESSION_STATES)[number];

/** One letibot session row as `GET {baseURL}/sessions` answers it. */
export type LetibotSession = {
  id: string;
  title: string;
  model_id: string;
  llm: string;
  workspace: string;
  host: string;
  state: LetibotSessionState;
  live: boolean;
  remote_control: boolean;
  last_activity_ms: number;
  open_cards: number;
  /** The project the session belongs to: a registry name or its folder's label. Newer heads only. */
  project?: string;
  /** Another live process holds the session: a wake would be refused, so none is offered. */
  held: LetibotSessionHold | null;
};

/** The claim on a held session: the box it names, the holding daemon's folder when known. */
export type LetibotSessionHold = {
  box: string;
  head: string | null;
  pid: number;
  since_ms: number;
};

/** A refusal the route answers as `{ error: { code, message } }` under `status`. */
export type LetibotSessionsFailure = {
  ok: false;
  status: number;
  error: { code: string; message: string };
};

export type LetibotSessionsResult =
  | { ok: true; sessions: LetibotSession[] }
  | LetibotSessionsFailure;
export type LetibotWakeResult = { ok: true; session: LetibotSession } | LetibotSessionsFailure;
export type LetibotStartResult = LetibotWakeResult;

export interface LetibotSessionsRequest extends LetibotRequest {
  archived?: boolean;
}

export interface LetibotWakeRequest extends LetibotRequest {
  sessionId: string;
  model?: string;
}

/**
 * A start: a folder on a host, or a registered project (host then defaults to its first box), and
 * the optional model, mode and first prompt.
 */
export interface LetibotStartRequest extends LetibotRequest {
  folder?: unknown;
  project?: unknown;
  host?: unknown;
  model?: unknown;
  mode?: unknown;
  prompt?: unknown;
}

/** The longest folder path and first prompt a chat sends; head-api has its own limits beyond these. */
export const MAX_START_FOLDER_LENGTH = 1024;
export const MAX_START_PROMPT_LENGTH = 32_000;
/** head-api waits up to 30 s for the row and 30 s more for the daemon to hold it live. */
export const START_TIMEOUT_MS = 75_000;
/** A registered project's name: a bare TOML key, as head-api's registry writes it. */
export const PROJECT_NAME: RegExp = /^[A-Za-z0-9_-]{1,64}$/;

const failure = (status: number, code: string, message: string): LetibotSessionsFailure => ({
  ok: false,
  status,
  error: { code, message },
});

/** The local endpoint/key refusal, keeping `no_user_key` as its own code for the client. */
function targetFailure(target: { status: number; error: string }): LetibotSessionsFailure {
  const code = target.error === 'no_user_key' ? 'no_user_key' : 'bad_request';
  return failure(target.status, code, target.error);
}

/** head-api's `{"error":{"code","message"}}`, with our own code and wording when it gives none. */
function headFailure(
  status: number,
  data: unknown,
  fallbackCode: string,
  fallbackMessage: string,
): LetibotSessionsFailure {
  const error = (data as { error?: unknown } | null)?.error;
  const code = present((error as { code?: unknown } | null)?.code)
    ? (error as { code: string }).code.trim()
    : fallbackCode;
  const message = present((error as { message?: unknown } | null)?.message)
    ? (error as { message: string }).message.trim()
    : fallbackMessage;
  return failure(status, code, message);
}

const wholeNumber = (value: unknown): number =>
  Number.isInteger(value) && (value as number) >= 0 ? (value as number) : 0;

/** `held` as head-api spells it, or null for no claim, an older head, or a malformed one. */
export function parseSessionHold(value: unknown): LetibotSessionHold | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const hold = value as Record<string, unknown>;
  if (!present(hold.box)) {
    return null;
  }
  return {
    box: hold.box.trim(),
    head: present(hold.head) ? hold.head.trim() : null,
    pid: wholeNumber(hold.pid),
    since_ms: wholeNumber(hold.since_ms),
  };
}

export function parseSession(value: unknown): LetibotSession | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (!present(row.id)) {
    return null;
  }
  const state = SESSION_STATES.includes(row.state as LetibotSessionState)
    ? (row.state as LetibotSessionState)
    : 'stopped';
  return {
    id: row.id.trim(),
    title: present(row.title) ? row.title : '',
    model_id: present(row.model_id) ? row.model_id : '',
    llm: present(row.llm) ? row.llm : '',
    workspace: present(row.workspace) ? row.workspace : '',
    host: present(row.host) ? row.host.trim() : 'local',
    state,
    live: row.live === true,
    remote_control: row.remote_control === true,
    last_activity_ms: Number.isFinite(row.last_activity_ms) ? (row.last_activity_ms as number) : 0,
    open_cards:
      Number.isFinite(row.open_cards) && (row.open_cards as number) > 0
        ? Math.floor(row.open_cards as number)
        : 0,
    held: parseSessionHold(row.held),
    ...(present(row.project) ? { project: row.project.trim() } : {}),
  };
}

function parseSessions(data: unknown): LetibotSession[] {
  const list = (data as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(list)) {
    return [];
  }
  return list.map(parseSession).filter((session): session is LetibotSession => session !== null);
}

/** The sessions head-api holds for this owner, newest activity first, exactly as it lists them. */
export async function fetchLetibotSessions(
  deps: LetibotDeps,
  request: LetibotSessionsRequest,
): Promise<LetibotSessionsResult> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const url = `${target.baseURL}/sessions${request.archived === true ? '?archived=1' : ''}`;
  const answer = await headCall(deps, target.apiKey, url, { method: 'GET' });
  if (answer === null) {
    return failure(502, 'unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    const pass =
      answer.status === 401 ||
      answer.status === 403 ||
      answer.status === 404 ||
      answer.status === 409;
    return headFailure(
      pass ? answer.status : 502,
      answer.data,
      'head_error',
      'letibot head-api could not list sessions',
    );
  }
  return { ok: true, sessions: parseSessions(answer.data) };
}

/**
 * Wake one stored session on the machine that holds its store: head-api answers the row it made
 * live. `held_elsewhere` (409) means another machine owns it; `not_in_store` (404) means it is gone.
 */
export async function wakeLetibotSession(
  deps: LetibotDeps,
  request: LetibotWakeRequest,
): Promise<LetibotWakeResult> {
  const sessionId = request.sessionId.trim();
  if (!present(sessionId)) {
    return failure(400, 'bad_request', 'session id is required');
  }
  const model = present(request.model) ? request.model.trim() : '';
  if (model.length > MAX_MODEL_LENGTH) {
    return failure(400, 'bad_request', 'model is too long');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const url = `${target.baseURL}/sessions/${encodeURIComponent(sessionId)}/wake`;
  const answer = await headCall(deps, target.apiKey, url, {
    method: 'POST',
    body: model === '' ? {} : { model },
  });
  if (answer === null) {
    return failure(502, 'unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    const pass = answer.status === 403 || answer.status === 404 || answer.status === 409;
    return headFailure(
      pass ? answer.status : 502,
      answer.data,
      'head_error',
      'letibot head-api could not wake the session',
    );
  }
  const session = parseSession(answer.data);
  if (session === null) {
    logger.warn('[letibot] head-api answered a wake without a session row');
    return failure(502, 'head_error', 'letibot head-api answered a wake without a session');
  }
  return { ok: true, session };
}

/**
 * Open a new session in a folder on a host, or in a registered project (`POST /sessions`), the
 * chain `leticode_start` runs.
 * head-api answers 201 with the session's row once its daemon holds it live; its 400 codes
 * (`unknown_folder`, `unknown_host`) and a 502 `start_failed` pass through by code and sentence.
 */
export async function startLetibotSession(
  deps: LetibotDeps,
  request: LetibotStartRequest,
): Promise<LetibotStartResult> {
  const folder = present(request.folder) ? request.folder.trim() : '';
  const project = present(request.project) ? request.project.trim() : '';
  const host = present(request.host) ? request.host.trim() : '';
  if (folder !== '' && project !== '') {
    return failure(400, 'invalid_request', 'a start names a folder or a project, not both');
  }
  if (project !== '' && !PROJECT_NAME.test(project)) {
    return failure(400, 'unknown_project', 'a project name is letters, digits, - and _');
  }
  if (project === '' && (folder === '' || folder.length > MAX_START_FOLDER_LENGTH)) {
    return failure(400, 'unknown_folder', 'a folder is required');
  }
  if ((project === '' && host === '') || host.length > MAX_MODEL_LENGTH) {
    return failure(400, 'unknown_host', 'a host is required');
  }
  const body: Record<string, string> = project !== '' ? { project } : { folder };
  if (host !== '') {
    body.host = host;
  }
  for (const key of ['model', 'mode', 'prompt'] as const) {
    const value = request[key];
    if (value === undefined || value === null || value === '') {
      continue;
    }
    if (typeof value !== 'string') {
      return failure(400, 'invalid_request', `${key} must be a string`);
    }
    if (value.trim() !== '') {
      body[key] = key === 'prompt' ? value : value.trim();
    }
  }
  if ((body.prompt ?? '').length > MAX_START_PROMPT_LENGTH) {
    return failure(400, 'invalid_request', 'the first prompt is too long');
  }
  if ((body.model ?? '').length > MAX_MODEL_LENGTH || (body.mode ?? '').length > MAX_MODEL_LENGTH) {
    return failure(400, 'invalid_request', 'model or mode is too long');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer = await headCall(
    deps,
    target.apiKey,
    `${target.baseURL}/sessions`,
    { method: 'POST', body },
    deps.timeoutMs ?? START_TIMEOUT_MS,
  );
  if (answer === null) {
    return failure(502, 'unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200 && answer.status !== 201) {
    const pass = [400, 401, 403, 404, 409].includes(answer.status);
    return headFailure(
      pass ? answer.status : 502,
      answer.data,
      answer.status === 502 ? 'start_failed' : 'head_error',
      'letibot head-api could not start the session',
    );
  }
  const session = parseSession(answer.data);
  if (session === null) {
    logger.warn('[letibot] head-api answered a start without a session row');
    return failure(502, 'head_error', 'letibot head-api answered a start without a session');
  }
  return { ok: true, session };
}

/** A package's name as head-api's branch spells it: what `pk/<id>/<name>` may hold. */
export const PACKAGE_NAME: RegExp = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A package start: its name, a folder in a repository on the head's box, and the brief. */
export interface LetibotPackageRequest extends LetibotRequest {
  package?: unknown;
  folder?: unknown;
  brief?: unknown;
  model?: unknown;
  mode?: unknown;
}

/** The worktree and branch head-api cut for a package, beside its session's row. */
export type LetibotPackage = {
  package: string;
  worktree: string;
  branch: string;
  base_sha: string;
  base_from: string;
};

export type LetibotPackageResult =
  | { ok: true; session: LetibotSession; package: LetibotPackage }
  | LetibotSessionsFailure;

const PACKAGE_UNSUPPORTED = 'this letibot does not start packages yet';

/**
 * Start a package (`POST /sessions` with `package` and `brief`). The body names the folder and
 * never `host` or `project`: an older head ignores `package`, and with a host or a project it
 * would start a plain session; without either it refuses `unknown_host`, read here as
 * `package_unsupported`, and so is a 404 or a 201 without a branch.
 */
export async function startLetibotPackage(
  deps: LetibotDeps,
  request: LetibotPackageRequest,
): Promise<LetibotPackageResult> {
  const name = present(request.package) ? request.package.trim() : '';
  if (!PACKAGE_NAME.test(name)) {
    return failure(400, 'invalid_package', 'a package name is letters, digits, -, _ and .');
  }
  const folder = present(request.folder) ? request.folder.trim() : '';
  if (folder === '' || folder.length > MAX_START_FOLDER_LENGTH) {
    return failure(400, 'unknown_folder', 'a folder is required');
  }
  if (!present(request.brief) || request.brief.trim() === '') {
    return failure(400, 'invalid_request', 'a package needs a brief');
  }
  if (request.brief.length > MAX_START_PROMPT_LENGTH) {
    return failure(400, 'invalid_request', 'the brief is too long');
  }
  const body: Record<string, string> = { package: name, folder, brief: request.brief };
  for (const key of ['model', 'mode'] as const) {
    const value = request[key];
    if (value === undefined || value === null || value === '') {
      continue;
    }
    if (typeof value !== 'string' || value.trim().length > MAX_MODEL_LENGTH) {
      return failure(400, 'invalid_request', `${key} must be a short string`);
    }
    if (value.trim() !== '') {
      body[key] = value.trim();
    }
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const answer = await headCall(
    deps,
    target.apiKey,
    `${target.baseURL}/sessions`,
    { method: 'POST', body },
    deps.timeoutMs ?? START_TIMEOUT_MS,
  );
  if (answer === null) {
    return failure(502, 'unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status === 404) {
    return failure(400, 'package_unsupported', PACKAGE_UNSUPPORTED);
  }
  if (answer.status !== 200 && answer.status !== 201) {
    const refused = headFailure(
      [400, 401, 403, 409].includes(answer.status) ? answer.status : 502,
      answer.data,
      answer.status === 502 ? 'start_failed' : 'head_error',
      'letibot head-api could not start the package',
    );
    return refused.error.code === 'unknown_host'
      ? failure(400, 'package_unsupported', PACKAGE_UNSUPPORTED)
      : refused;
  }
  const session = parseSession(answer.data);
  const row = (answer.data ?? {}) as Record<string, unknown>;
  if (session === null) {
    logger.warn('[letibot] head-api answered a package start without a session row');
    return failure(502, 'head_error', 'letibot head-api answered a start without a session');
  }
  if (!present(row.branch)) {
    logger.warn(`[letibot] head-api started ${session.id} without a package branch`);
    return failure(502, 'package_unsupported', PACKAGE_UNSUPPORTED);
  }
  const text = (value: unknown) => (present(value) ? value.trim() : '');
  return {
    ok: true,
    session,
    package: {
      package: text(row.package) || name,
      worktree: text(row.worktree),
      branch: text(row.branch),
      base_sha: text(row.base_sha),
      base_from: text(row.base_from),
    },
  };
}
