/**
 * The room read marks head-api keeps for a key, so every device of one account counts unread from
 * the same place: read them, and move them forward with the ack a view sends for what is on screen.
 * A head that predates them answers 404, and the client keeps its own.
 */
import type { LetibotHeadDeps } from './target';
import { letibotHeadCall as headCall, resolveLetibotTarget as resolveTarget } from './target';
import type { LetibotRoomsFailure, LetibotRoomsRequest } from './rooms';
import { roomsHeadFailure, roomsTargetFailure } from './rooms';

export type LetibotReadMarks = Record<string, number>;

export type LetibotReadMarksResult = { ok: true; marks: LetibotReadMarks } | LetibotRoomsFailure;

export interface LetibotReadMarksRequest extends LetibotRoomsRequest {
  marks: unknown;
}

/** The longest mark key passed on, and the most marks in one ack. */
export const MAX_MARK_KEY = 300;
export const MAX_MARKS_PER_ACK = 500;

function failure(status: number, code: string, message: string): LetibotRoomsFailure {
  return { ok: false, status, code, message };
}

const wholeNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

/** A mark set as head-api takes it: keys that are short and one line, seqs that are whole numbers. */
export function cleanMarks(value: unknown): LetibotReadMarks | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const marks: LetibotReadMarks = {};
  let kept = 0;
  for (const [key, seq] of Object.entries(value as Record<string, unknown>)) {
    if (kept >= MAX_MARKS_PER_ACK) {
      break;
    }
    const clean = key.trim();
    const dirty = Array.from(clean).some((char) => (char.codePointAt(0) ?? 0) <= 0x1f);
    if (clean === '' || clean.length > MAX_MARK_KEY || dirty || wholeNumber(seq) === null) {
      continue;
    }
    marks[clean] = seq as number;
    kept += 1;
  }
  return marks;
}

function parseMarks(data: unknown): LetibotReadMarks {
  return cleanMarks((data as { marks?: unknown } | null)?.marks) ?? {};
}

/** The marks head-api keeps for this user's key. A head without them answers 404, passed on. */
export async function fetchLetibotReadMarks(
  deps: LetibotHeadDeps,
  request: LetibotRoomsRequest,
): Promise<LetibotReadMarksResult> {
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  const answer = await headCall(deps, target.apiKey, `${target.baseURL}/rooms/read`, {
    method: 'GET',
  });
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status === 404) {
    return failure(404, 'no_read_marks', 'this letibot head keeps no read marks');
  }
  if (answer.status !== 200) {
    return roomsHeadFailure(answer.status, answer.data);
  }
  return { ok: true, marks: parseMarks(answer.data) };
}

/** Move marks forward on the head (never back) and answer all of them: the ack on view. */
export async function postLetibotReadMarks(
  deps: LetibotHeadDeps,
  request: LetibotReadMarksRequest,
): Promise<LetibotReadMarksResult> {
  const marks = cleanMarks(request.marks);
  if (marks === null) {
    return failure(400, 'marks_required', 'marks is an object of room to seq');
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return roomsTargetFailure(target);
  }
  const answer = await headCall(deps, target.apiKey, `${target.baseURL}/rooms/read`, {
    method: 'POST',
    body: { marks },
  });
  if (answer === null) {
    return failure(502, 'head_unreachable', 'letibot head-api is unreachable');
  }
  if (answer.status === 404) {
    return failure(404, 'no_read_marks', 'this letibot head keeps no read marks');
  }
  if (answer.status !== 200) {
    return roomsHeadFailure(answer.status, answer.data);
  }
  return { ok: true, marks: parseMarks(answer.data) };
}
