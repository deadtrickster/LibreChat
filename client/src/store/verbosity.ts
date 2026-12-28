import { useCallback, useMemo } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { DEFAULT_VERBOSITY, formatVisibility, parseVisibility, profileSet } from '@librechat/chat';
import type { Visibility } from '@librechat/chat';
import { createStorageAtom } from './jotai-utils';

/** The set every chat without its own starts at, stored as the TUI names it (`normal`,
 *  `custom tools=open`). Kept in this browser, as the TUI keeps it in the head's own file. */
export const verbosityDefaultAtom = createStorageAtom<string>('verbosity', DEFAULT_VERBOSITY);

/** Sets chosen for single chats, by conversation id. */
export const verbosityByChatAtom = createStorageAtom<Record<string, string>>('verbosityByChat', {});

const STARTING = profileSet(DEFAULT_VERBOSITY);

/** A stored value from an older build or another tab may be anything: it reads as the fallback. */
function setOf(value: unknown, fallback: Visibility): Visibility {
  return parseVisibility(value) ?? fallback;
}

function chatKey(conversationId?: string | null): string {
  return conversationId != null && conversationId !== '' && conversationId !== 'new'
    ? conversationId
    : '';
}

/** The set a chat shows: its own choice, else the viewer's default. The same object while the
 *  stored names do not move, so a reader may memoize on it. */
export function useVerbosityOf(conversationId?: string | null): Visibility {
  const stored = useAtomValue(verbosityDefaultAtom);
  const byChat = useAtomValue(verbosityByChatAtom);
  const key = chatKey(conversationId);
  const own = key === '' ? undefined : byChat[key];
  return useMemo(() => {
    const fallback = setOf(stored, STARTING);
    return own === undefined ? fallback : setOf(own, fallback);
  }, [stored, own]);
}

/**
 * The chat's set and its setter. A new chat has no id yet, so its choice moves the default;
 * choosing the default's set for a saved chat drops its own entry.
 */
export function useVerbosityControl(conversationId?: string | null) {
  const visibility = useVerbosityOf(conversationId);
  const [fallback, setFallback] = useAtom(verbosityDefaultAtom);
  const [, setByChat] = useAtom(verbosityByChatAtom);
  const key = chatKey(conversationId);
  const setVisibility = useCallback(
    (next: Visibility) => {
      const name = formatVisibility(next);
      if (key === '') {
        setFallback(name);
        return;
      }
      const base = formatVisibility(setOf(fallback, STARTING));
      setByChat((current) => {
        const rest = { ...current };
        delete rest[key];
        return name === base ? rest : { ...rest, [key]: name };
      });
    },
    [key, fallback, setFallback, setByChat],
  );
  return { visibility, setVisibility };
}
