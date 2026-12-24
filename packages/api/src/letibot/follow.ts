/**
 * The server half of a follow-on turn. Answering a session's own card can unblock a turn that is
 * still running; the chat then starts a turn with no prompt whose only content is the marker
 * `letibot: { follow: true }`, and the endpoint answers it by streaming that turn from now on.
 *
 * The marker reaches the completion request through the agent's model kwargs, which the OpenAI
 * client spreads into its body. A run carries it; a stored agent never does.
 */
import { LETIBOT_FOLLOW_TURN } from 'librechat-data-provider';

/** The payload a follow turn carries the marker in, as `createPayload` sends it. */
export type LetibotFollowRequestBody = { letibot?: { follow?: unknown } } | null | undefined;

/** Whether this request asks for the rest of the session's running turn rather than an answer. */
export function isLetibotFollowRequest(body: unknown): boolean {
  return (body as LetibotFollowRequestBody | undefined)?.letibot?.follow === true;
}

/**
 * Returns copies of `agents` whose model kwargs carry the follow marker, so the completion body
 * says `letibot: { follow: true }`. Copies, because a follow belongs to one turn: writing the
 * marker into a cached agent config would make every later turn of that agent a follow. What the
 * turn already carries under `letibot` — the fences the fork reads — stays beside the marker.
 */
export function withLetibotFollowKwargs<T extends { model_parameters?: unknown }>(
  agents: T[],
): T[] {
  return agents.map((agent) => {
    const params = (agent.model_parameters ?? {}) as Record<string, unknown>;
    const kwargs = (params.modelKwargs ?? {}) as Record<string, unknown>;
    const carried = kwargs.letibot;
    const turn =
      carried != null && typeof carried === 'object' && !Array.isArray(carried)
        ? (carried as Record<string, unknown>)
        : {};
    return {
      ...agent,
      model_parameters: {
        ...params,
        modelKwargs: { ...kwargs, letibot: { ...turn, ...LETIBOT_FOLLOW_TURN } },
      },
    } as T;
  });
}
