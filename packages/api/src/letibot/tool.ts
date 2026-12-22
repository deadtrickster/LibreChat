/**
 * The whole of one tool call: the other half of the tool fence's preview. head-api reads the
 * session's own rows, so a call id another session holds is simply absent, and a spilled result
 * whose file is gone answers `full: false` with what the row kept.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps, LetibotRefusal } from './target';
import {
  isPresent,
  letibotHeadCall as headCall,
  MAX_MODEL_LENGTH,
  resolveLetibotTarget as resolveTarget,
} from './target';

/** What the call was sent: the object the model sent, or the bounded raw text of one too long. */
export type LetibotToolArgs = Record<string, unknown> | string;

/** One call's whole arguments and whole output, as head-api answers the route. */
export type LetibotToolCall = {
  version: number;
  id: string;
  name: string;
  target: string;
  outcome: string;
  args: LetibotToolArgs;
  args_bytes: number;
  args_truncated: boolean;
  output: string;
  output_bytes: number;
  /** Whether `output` really is the whole thing: false when a spilled file was gone. */
  full: boolean;
  /** Present only when the output spilled. */
  spill?: string;
};

/** A refusal with a code the client can name and a sentence it can show. */
export type LetibotToolFailure = { ok: false; status: number; code: string; message: string };

export type LetibotToolCallResult = { ok: true; tool: LetibotToolCall } | LetibotToolFailure;

export interface LetibotToolCallRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
  model: string;
  /** The call the fence named: head-api looks it up in this session's own rows. */
  callId: string;
}

/** A call id is one path segment; nothing longer is an id head-api hands out. */
const MAX_CALL_ID_LENGTH = 512;

function failure(status: number, code: string, message: string): LetibotToolFailure {
  return { ok: false, status, code, message };
}

/** Our own refusal to reach the head: `no_user_key` is a code, anything else is a sentence. */
function targetFailure(refusal: LetibotRefusal): LetibotToolFailure {
  const code = /^[a-z][a-z_]*$/.test(refusal.error) ? refusal.error : 'bad_request';
  return failure(refusal.status, code, refusal.error);
}

/** The code head-api's status carries, when its body does not spell one out. */
const CODE_BY_STATUS: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'not_owner',
  404: 'no_call',
  409: 'conflict',
};

/** head-api's `{"error":{"code":"…","message":"…"}}`, or its `{"error":"…"}`, or its status. */
function headFailure(status: number, data: unknown): LetibotToolFailure {
  const error = (data as { error?: unknown } | null)?.error;
  const code = (error as { code?: unknown } | null)?.code;
  const message = (error as { message?: unknown } | null)?.message;
  const named = [message, error].find(isPresent) ?? '';
  return failure(
    status,
    isPresent(code) ? code.trim() : (CODE_BY_STATUS[status] ?? 'head_failed'),
    named.trim() || `head-api answered ${status}`,
  );
}

/** `args` as the route answers it: the object, or the raw text as a string; `{}` when none. */
function parseArgs(value: unknown): LetibotToolArgs {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return typeof value === 'string' ? value : {};
}

function parseTool(data: unknown): LetibotToolCall | null {
  if (typeof data !== 'object' || data === null) {
    return null;
  }
  const row = data as Record<string, unknown>;
  if (!isPresent(row.name)) {
    return null;
  }
  return {
    version: typeof row.version === 'number' ? row.version : 1,
    id: isPresent(row.id) ? row.id : '',
    name: row.name,
    target: isPresent(row.target) ? row.target : '',
    outcome: isPresent(row.outcome) ? row.outcome : 'ok',
    args: parseArgs(row.args),
    args_bytes: typeof row.args_bytes === 'number' ? row.args_bytes : 0,
    args_truncated: row.args_truncated === true,
    output: typeof row.output === 'string' ? row.output : '',
    output_bytes: typeof row.output_bytes === 'number' ? row.output_bytes : 0,
    full: row.full !== false,
    ...(isPresent(row.spill) ? { spill: row.spill } : {}),
  };
}

/** The whole arguments and whole output of one call of this session. */
export async function fetchLetibotToolCall(
  deps: LetibotHeadDeps,
  request: LetibotToolCallRequest,
): Promise<LetibotToolCallResult> {
  const { model, callId } = request;
  if (!isPresent(model) || model.length > MAX_MODEL_LENGTH) {
    return failure(400, 'model_required', 'model is required');
  }
  if (!isPresent(callId) || callId.length > MAX_CALL_ID_LENGTH) {
    return failure(400, 'call_required', 'a call id is required');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return targetFailure(target);
  }
  const url = `${target.baseURL}/sessions/${encodeURIComponent(model)}/tool/${encodeURIComponent(callId)}`;
  const answer = await headCall(deps, target.apiKey, url, { method: 'GET' });
  if (answer === null) {
    return failure(502, 'no_daemon', 'letibot head-api is unreachable');
  }
  if (answer.status !== 200) {
    return headFailure(answer.status, answer.data);
  }
  const tool = parseTool(answer.data);
  if (tool === null) {
    return failure(502, 'no_daemon', 'head-api answered a call this chat cannot read');
  }
  return { ok: true, tool };
}
