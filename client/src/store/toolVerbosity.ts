import { useCallback } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { DEFAULT_TOOL_VERBOSITY, isToolVerbosity } from '@librechat/chat';
import type { ToolVerbosity } from '@librechat/chat';
import { createStorageAtom } from './jotai-utils';

/** The viewer's default for every chat that has no level of its own. */
export const toolVerbosityDefaultAtom = createStorageAtom<ToolVerbosity>(
  'toolVerbosity',
  DEFAULT_TOOL_VERBOSITY,
);

/** Levels chosen for single chats, by conversation id. */
export const toolVerbosityByChatAtom = createStorageAtom<Record<string, ToolVerbosity>>(
  'toolVerbosityByChat',
  {},
);

/** A stored value from an older build or another tab may be anything: it reads as the default. */
function levelOf(value: unknown, fallback: ToolVerbosity): ToolVerbosity {
  return isToolVerbosity(value) ? value : fallback;
}

/** The level a chat shows: its own choice, else the viewer's default. */
export function useToolVerbosityOf(conversationId?: string | null): ToolVerbosity {
  const fallback = levelOf(useAtomValue(toolVerbosityDefaultAtom), DEFAULT_TOOL_VERBOSITY);
  const byChat = useAtomValue(toolVerbosityByChatAtom);
  return conversationId ? levelOf(byChat[conversationId], fallback) : fallback;
}

/**
 * The chat's level and its setter. A new chat has no id yet, so its choice moves the default;
 * choosing the default level for a saved chat drops its own entry.
 */
export function useToolVerbosityControl(conversationId?: string | null) {
  const level = useToolVerbosityOf(conversationId);
  const [fallback, setFallback] = useAtom(toolVerbosityDefaultAtom);
  const [, setByChat] = useAtom(toolVerbosityByChatAtom);
  const key =
    conversationId != null && conversationId !== '' && conversationId !== 'new'
      ? conversationId
      : '';
  const setLevel = useCallback(
    (next: ToolVerbosity) => {
      if (key === '') {
        setFallback(next);
        return;
      }
      setByChat((current) => {
        const rest = { ...current };
        delete rest[key];
        return next === levelOf(fallback, DEFAULT_TOOL_VERBOSITY) ? rest : { ...rest, [key]: next };
      });
    },
    [key, fallback, setFallback, setByChat],
  );
  return { level, setLevel };
}
