import type { Agents, TToolApprovalPolicy } from 'librechat-data-provider';
import { isHITLEnabled, matchesToolApprovalPatterns } from './policy';

/**
 * A value typed into an approval card (a password, a token) for one paused call.
 *
 * It arrives once, in the resume request, and is taken out of the body before any middleware,
 * log or store reads it. Until the approved call runs it is held here in process memory under its
 * user and tool call; the call takes it once, and an untaken value expires.
 */
export const MAX_APPROVAL_VALUE_LENGTH = 4096;
export const APPROVAL_VALUE_TTL_MS: number = 10 * 60 * 1000;

/** The values taken out of one resume request, keyed by tool call id. Never serialized. */
export const APPROVAL_VALUES: unique symbol = Symbol('librechat.approvalValues');

export type ApprovalValueCarrier = {
  body?: { decisions?: unknown };
  [APPROVAL_VALUES]?: Map<string, string>;
};

/** Whether the policy names this tool as one that needs a value to run. */
export function toolNeedsApprovalValue(
  policy: TToolApprovalPolicy | undefined,
  toolName: string,
): boolean {
  return isHITLEnabled(policy) && matchesToolApprovalPatterns(policy.valueEntry, toolName);
}

/**
 * Mark each paused call the policy names in `valueEntry`: its card asks for a masked value. Such a
 * call is never offered "Always allow", since a remembered approval would run it with no value.
 */
export function markToolApprovalValueEntry(
  payload: Agents.ToolApprovalInterruptPayload,
  policy: TToolApprovalPolicy | undefined,
): Agents.ToolApprovalInterruptPayload {
  if (!isHITLEnabled(policy) || !(policy.valueEntry?.length ?? 0)) {
    return payload;
  }
  const nameById = new Map(
    payload.action_requests.map((request) => [request.tool_call_id, request.name]),
  );
  let changed = false;
  const review_configs = payload.review_configs.map((config) => {
    const name = nameById.get(config.tool_call_id);
    if (
      name == null ||
      !config.allowed_decisions.includes('approve') ||
      !toolNeedsApprovalValue(policy, name)
    ) {
      return config;
    }
    changed = true;
    const { allow_always: _dropped, ...rest } = config;
    return { ...rest, value_entry: { masked: true } };
  });
  return changed ? { ...payload, review_configs } : payload;
}

/**
 * Take every `value` decision out of a resume body: the value moves to a map on the request
 * (under a symbol, so nothing that serializes the request sees it) and the decision becomes a
 * plain `approve`. Returns an error for a malformed value; the body then carries no value either.
 */
export function takeApprovalValuesFromBody(req: ApprovalValueCarrier): { error?: string } {
  const decisions = req.body?.decisions;
  if (!Array.isArray(decisions)) {
    return {};
  }
  const values = new Map<string, string>();
  let error: string | undefined;
  for (let index = 0; index < decisions.length; index++) {
    const entry = decisions[index] as Record<string, unknown> | null;
    if (entry == null || typeof entry !== 'object') {
      continue;
    }
    const hasValue = Object.prototype.hasOwnProperty.call(entry, 'value');
    if (entry.decision !== 'value' && !hasValue) {
      continue;
    }
    const { value, ...rest } = entry;
    const id = typeof rest.tool_call_id === 'string' ? rest.tool_call_id : '';
    if (
      entry.decision !== 'value' ||
      id === '' ||
      typeof value !== 'string' ||
      value.length === 0 ||
      value.length > MAX_APPROVAL_VALUE_LENGTH ||
      values.has(id)
    ) {
      error = 'A value decision needs one non-empty value for one paused call';
      decisions[index] = { ...rest, decision: 'reject' };
      continue;
    }
    values.set(id, value);
    decisions[index] = { tool_call_id: id, decision: 'approve' };
  }
  if (values.size > 0 && error == null) {
    req[APPROVAL_VALUES] = values;
  }
  return error != null ? { error } : {};
}

type GuardRequest = ApprovalValueCarrier & { method?: string; path?: string };
type GuardResponse = { status: (code: number) => { json: (body: unknown) => unknown } };

/**
 * The resume route's first middleware: a value typed into an approval card leaves the body before
 * any other middleware (PII filter, moderation, logging) reads it.
 */
export function approvalValueGuard(
  req: GuardRequest,
  res: GuardResponse,
  next: () => void,
): unknown {
  if (req.method !== 'POST' || req.path !== '/resume') {
    return next();
  }
  const { error } = takeApprovalValuesFromBody(req);
  if (error) {
    return res.status(400).json({ error });
  }
  return next();
}

/** The tool call ids of a request's values that the paused action did not ask a value for. */
export function unexpectedApprovalValues(
  req: ApprovalValueCarrier,
  payload: Agents.ToolApprovalInterruptPayload | undefined,
): string[] {
  const values = req[APPROVAL_VALUES];
  if (values == null || values.size === 0) {
    return [];
  }
  const asked = new Set(
    (payload?.review_configs ?? [])
      .filter((config) => config.value_entry != null)
      .map((config) => config.tool_call_id),
  );
  return [...values.keys()].filter((id) => !asked.has(id));
}

type HeldValue = { value: string; expires: number };

const held = new Map<string, HeldValue>();

const heldKey = (userId: string, toolCallId: string) => `${userId}\u0000${toolCallId}`;

function sweep(now: number) {
  for (const [key, entry] of held) {
    if (entry.expires <= now) {
      held.delete(key);
    }
  }
}

/** Hand a request's values to the calls they were typed for; the request keeps none. */
export function holdApprovalValues(userId: string, req: ApprovalValueCarrier): number {
  const values = req[APPROVAL_VALUES];
  delete req[APPROVAL_VALUES];
  if (values == null || values.size === 0 || !userId) {
    return 0;
  }
  const now = Date.now();
  sweep(now);
  for (const [toolCallId, value] of values) {
    held.set(heldKey(userId, toolCallId), { value, expires: now + APPROVAL_VALUE_TTL_MS });
  }
  const count = values.size;
  values.clear();
  return count;
}

/** The value typed for this call, once: a second take, another user or an expired one get none. */
export function takeApprovalValue(
  userId: string | undefined,
  toolCallId: string | undefined,
): string | undefined {
  if (!userId || !toolCallId) {
    return undefined;
  }
  const key = heldKey(userId, toolCallId);
  const entry = held.get(key);
  held.delete(key);
  if (entry == null || entry.expires <= Date.now()) {
    return undefined;
  }
  return entry.value;
}

/** Drop every held value. Tests only. */
export function clearApprovalValues(): void {
  held.clear();
}
