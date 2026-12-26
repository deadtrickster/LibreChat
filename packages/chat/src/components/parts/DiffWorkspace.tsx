import { createContext, useContext } from 'react';
import type { Context } from 'react';

/** The worktree a chat's diff card paths are shown relative to; the host provides it. */
export const DiffWorkspaceContext: Context<string | undefined> = createContext<string | undefined>(
  undefined,
);

/** Undefined shows paths whole. */
export const useDiffWorkspace = (): string | undefined => useContext(DiffWorkspaceContext);
