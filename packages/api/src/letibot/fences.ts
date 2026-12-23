/**
 * The fences this fork reads out of a head-api completion. head-api writes a fence only when the
 * completion request lists it, so the list travels on every letibot completion body — the plain
 * turn and the follow-on turn alike. A fence the fork learns to read is added here.
 */
export const LETIBOT_FENCES: readonly string[] = ['letibot-media'];
