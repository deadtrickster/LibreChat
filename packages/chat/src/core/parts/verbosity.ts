import { ContentTypes } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import { ASK_USER_QUESTION, isAskUserQuestionPart } from '../ask';
import { hasPendingApprovalInPart } from '../pending';

/**
 * How much of a chat reaches the screen: the letibot TUI's `/verbosity`, one concept in both heads.
 * A set of switches, each at a level; a profile is a name for one set. Verbosity only hides or folds
 * rows and never draws a second version of one. Warnings, cards and the user's own acts have no
 * switch: they are never hidden.
 */
export type VerbositySwitch = 'edits' | 'tools' | 'thinking' | 'system';

export type VerbosityLevel = 'hidden' | 'folded' | 'open';

export type Visibility = Readonly<Record<VerbositySwitch, VerbosityLevel>>;

/** Every switch letichat draws, in menu order. The TUI's `raw-calls` is left out: no letichat row
 *  carries the model's raw call markup. */
export const VERBOSITY_SWITCHES: readonly VerbositySwitch[] = [
  'edits',
  'tools',
  'thinking',
  'system',
];

/** `tools` and `thinking` have a body to fold; the others are drawn or not. */
export function switchLevels(s: VerbositySwitch): readonly VerbosityLevel[] {
  return s === 'tools' || s === 'thinking' ? ['hidden', 'folded', 'open'] : ['hidden', 'open'];
}

/** The level a toggle turns a switch on at: the level every profile that shows it uses. */
export function shownLevel(s: VerbositySwitch): VerbosityLevel {
  return s === 'tools' || s === 'thinking' ? 'folded' : 'open';
}

export type VerbosityProfileName = 'conversation' | 'read-edits' | 'terse' | 'normal' | 'loud';

export type VerbosityProfile = {
  name: VerbosityProfileName;
  /** The switches it shows; absence is `hidden`. */
  set: Partial<Record<VerbositySwitch, VerbosityLevel>>;
};

/** The TUI's profile table, in its card's order. A profile IS its set. */
export const VERBOSITY_PROFILES: readonly VerbosityProfile[] = [
  { name: 'conversation', set: {} },
  { name: 'read-edits', set: { edits: 'open' } },
  { name: 'terse', set: { edits: 'open', tools: 'folded' } },
  { name: 'normal', set: { edits: 'open', tools: 'folded', thinking: 'folded' } },
  { name: 'loud', set: { edits: 'open', tools: 'folded', thinking: 'folded', system: 'open' } },
];

export const DEFAULT_VERBOSITY: VerbosityProfileName = 'normal';

/** The four rungs of the ladder. `read-edits` is the bottom rung with `edits` up. */
export type VerbosityRung = 'conversation' | 'terse' | 'normal' | 'loud';

export function isVerbosityProfileName(value: unknown): value is VerbosityProfileName {
  return typeof value === 'string' && VERBOSITY_PROFILES.some((p) => p.name === value);
}

export function profileSet(name: VerbosityProfileName): Visibility {
  const profile =
    VERBOSITY_PROFILES.find((p) => p.name === name) ??
    VERBOSITY_PROFILES.find((p) => p.name === DEFAULT_VERBOSITY);
  const set = profile?.set ?? {};
  return {
    edits: set.edits ?? 'hidden',
    tools: set.tools ?? 'hidden',
    thinking: set.thinking ?? 'hidden',
    system: set.system ?? 'hidden',
  };
}

export function shows(vis: Visibility, s: VerbositySwitch): boolean {
  return vis[s] !== 'hidden';
}

export function withSwitch(vis: Visibility, s: VerbositySwitch, level: VerbosityLevel): Visibility {
  return { ...vis, [s]: level };
}

/** The profile this set is exactly, if any; `null` is a custom set. */
export function profileOf(vis: Visibility): VerbosityProfileName | null {
  const match = VERBOSITY_PROFILES.find((p) => {
    const set = profileSet(p.name);
    return VERBOSITY_SWITCHES.every((s) => set[s] === vis[s]);
  });
  return match?.name ?? null;
}

/** The rung the ladder's own rows are drawn at, read off the three ladder switches. */
export function rungOf(vis: Visibility): VerbosityRung {
  if (shows(vis, 'system')) {
    return 'loud';
  }
  if (shows(vis, 'thinking')) {
    return 'normal';
  }
  if (shows(vis, 'tools')) {
    return 'terse';
  }
  return 'conversation';
}

/** The switch no rung can draw this set at: the ladder turns tools, thinking, system on in order. */
export function undrawable(vis: Visibility): VerbositySwitch | null {
  if (shows(vis, 'tools') || !shows(vis, 'thinking')) {
    if (shows(vis, 'thinking') || !shows(vis, 'system')) {
      return null;
    }
    return 'system';
  }
  return 'thinking';
}

/** The TUI's name for a set: the profile's, else `custom` with the switches that differ from the
 *  starting set. Round-trips through `parseVisibility`. */
export function formatVisibility(vis: Visibility): string {
  const profile = profileOf(vis);
  if (profile != null) {
    return profile;
  }
  const base = profileSet(DEFAULT_VERBOSITY);
  const words = ['custom'];
  for (const s of VERBOSITY_SWITCHES) {
    if (vis[s] !== base[s]) {
      words.push(`${s}=${vis[s]}`);
    }
  }
  return words.join(' ');
}

/** A stored name back to its set; `null` for anything this build cannot read or draw. */
export function parseVisibility(text: unknown): Visibility | null {
  if (typeof text !== 'string') {
    return null;
  }
  const t = text.trim().toLowerCase();
  if (isVerbosityProfileName(t)) {
    return profileSet(t);
  }
  const words = t.split(/\s+/);
  if (words[0] !== 'custom' || words.length < 2) {
    return null;
  }
  let vis = profileSet(DEFAULT_VERBOSITY);
  for (const word of words.slice(1)) {
    const [name, level] = word.split('=');
    const s = VERBOSITY_SWITCHES.find((sw) => sw === name);
    if (s == null || !switchLevels(s).includes(level as VerbosityLevel)) {
      return null;
    }
    vis = withSwitch(vis, s, level as VerbosityLevel);
  }
  return undrawable(vis) == null ? vis : null;
}

type ToolCallLike = { name?: string; edits?: unknown };

function toolCallOf(part: TMessageContentParts): ToolCallLike | undefined {
  return (part as unknown as Record<string, unknown>)[ContentTypes.TOOL_CALL] as
    | ToolCallLike
    | undefined;
}

/** A call that changed files: the TUI's edit card. */
export function isEditCall(part: TMessageContentParts): boolean {
  if (part.type !== ContentTypes.TOOL_CALL) {
    return false;
  }
  const edits = toolCallOf(part)?.edits;
  if (Array.isArray(edits)) {
    return edits.length > 0;
  }
  if (typeof edits !== 'string') {
    return false;
  }
  const text = edits.trim();
  return text.startsWith('[') && text.replace(/\s/g, '') !== '[]';
}

/**
 * Is this part of a reply drawn. The one place it is decided. A question to the user or a call
 * waiting on approval is a card and always drawn; an edit call follows `edits` at every rung; any
 * other call, its media and its activity label follow `tools`; reasoning follows `thinking`; the
 * list of files a turn changed is drawn from `terse` up while edits are, since each row jumps to a
 * diff. Text, notices, errors, steers and cards have no switch.
 */
export function keepsPart(part: TMessageContentParts | undefined, vis: Visibility): boolean {
  if (part == null) {
    return false;
  }
  switch (part.type) {
    case ContentTypes.TOOL_CALL: {
      if (isAskUserQuestionPart(part) || toolCallOf(part)?.name === ASK_USER_QUESTION) {
        return true;
      }
      if (hasPendingApprovalInPart(part)) {
        return true;
      }
      if (isEditCall(part)) {
        return shows(vis, 'edits');
      }
      return shows(vis, 'tools');
    }
    case ContentTypes.MEDIA:
    case ContentTypes.ACTIVITY_LABEL:
      return shows(vis, 'tools');
    case ContentTypes.THINK:
      return shows(vis, 'thinking');
    case ContentTypes.CHANGED_FILES:
      return rungOf(vis) !== 'conversation' && shows(vis, 'edits');
    default:
      return true;
  }
}

/**
 * The reply's parts with the hidden ones left as holes, so every index still names the part it
 * named. The same array comes back when nothing is hidden.
 */
export function visibleParts(
  content: ReadonlyArray<TMessageContentParts | undefined> | undefined,
  vis: Visibility,
): Array<TMessageContentParts | undefined> | undefined {
  if (content == null) {
    return undefined;
  }
  let hidden = false;
  const out: Array<TMessageContentParts | undefined> = [];
  content.forEach((part, index) => {
    if (part == null) {
      return;
    }
    if (keepsPart(part, vis)) {
      out[index] = part;
    } else {
      hidden = true;
    }
  });
  if (!hidden) {
    return content as Array<TMessageContentParts | undefined>;
  }
  out.length = content.length;
  return out;
}

/** A run of calls is drawn one row per call while tools show; otherwise as one folded line. */
export function toolGroupOpens(vis: Visibility): boolean {
  return shows(vis, 'tools');
}

/** A call's own panel (arguments, output) opens only at `tools=open`. */
export function toolRowOpens(vis: Visibility): boolean {
  return vis.tools === 'open';
}

/** Reasoning opens unasked only at `thinking=open`; folded, the user's own setting decides. */
export function thinkingOpens(vis: Visibility): boolean {
  return vis.thinking === 'open';
}

/** `loud` draws every background note as it is; below it a run of them is one line. */
export function backgroundUnfolded(vis: Visibility): boolean {
  return shows(vis, 'system');
}
