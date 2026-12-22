/**
 * The head-api helpers under the names the verb routes were written against. One definition lives
 * in `./head` and every route (cards, sessions, models, verbs) resolves and calls through it: the
 * endpoint's configured base URL (or the user's own) and the requesting user's own stored key.
 */
import { headCall, isLetibotEndpoint, present, resolveHeadTarget } from './head';
import type {
  HeadAnswer,
  LetibotHeadDeps,
  LetibotHeadFailure,
  LetibotHeadTarget as HeadTarget,
} from './head';

/** A session model is head-api's `name@box`; nothing longer is a model id. */
export { MAX_MODEL_LENGTH } from './head';

/** A refusal the route answers as `{ error }` under `status`. */
export type LetibotRefusal = LetibotHeadFailure;
export type { LetibotHeadDeps };
/** The target once resolved: a refusal never reaches the caller as a target. */
export type LetibotHeadTarget = Extract<HeadTarget, { ok: true }>;
/** head-api's answer, or null when the request never got one. */
export type LetibotHeadAnswer = HeadAnswer;
export const isPresent: typeof present = present;
export {
  isLetibotEndpoint,
  resolveHeadTarget as resolveLetibotTarget,
  headCall as letibotHeadCall,
};
