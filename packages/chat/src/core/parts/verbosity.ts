/**
 * How much of a turn's tool work a chat shows. `native` folds a run of calls into one sentence
 * and keeps thoughts shut; `detailed` opens the run's rows; `raw` opens every row's payload too.
 */
export type ToolVerbosity = 'native' | 'detailed' | 'raw';

export const TOOL_VERBOSITIES: readonly ToolVerbosity[] = ['native', 'detailed', 'raw'];

export const DEFAULT_TOOL_VERBOSITY: ToolVerbosity = 'native';

export function isToolVerbosity(value: unknown): value is ToolVerbosity {
  return typeof value === 'string' && (TOOL_VERBOSITIES as readonly string[]).includes(value);
}

/** A group of calls opens past `native`. */
export function groupOpensAt(level: ToolVerbosity): boolean {
  return level !== 'native';
}

/** A call's own panel (arguments, output) opens only at `raw`. */
export function rowOpensAt(level: ToolVerbosity): boolean {
  return level === 'raw';
}
