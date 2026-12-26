import { useEffect, useMemo } from 'react';
import type { ThemeDefinition } from 'librechat-data-provider';
import { resolveLetichatTheme, isThemeId, themeById } from './registry';
import type { LetichatTheme } from './registry';
import { useThemeQuery } from './api';

/** Last look painted for an owner, so a reload paints it before the server answers. */
export const LOOK_CACHE_KEY = 'letichat-look';
/** Set by `DeploymentTheme` for the signed-in owner of this tab. */
const TAB_OWNER_KEY = 'deployment-theme-owner';

type CachedLook = { owner: string; id: string };

export function readCachedLook(owner: string | undefined): LetichatTheme | undefined {
  try {
    const who = owner ?? sessionStorage.getItem(TAB_OWNER_KEY) ?? undefined;
    const cached = JSON.parse(localStorage.getItem(LOOK_CACHE_KEY) ?? 'null') as CachedLook | null;
    if (!who || !cached || cached.owner !== who || !isThemeId(cached.id)) {
      return undefined;
    }
    return themeById(cached.id);
  } catch {
    return undefined;
  }
}

function writeCachedLook(owner: string, id: string) {
  try {
    localStorage.setItem(LOOK_CACHE_KEY, JSON.stringify({ owner, id }));
  } catch {
    /* storage refused: the next reload waits for the server */
  }
}

export function clearCachedLook() {
  try {
    localStorage.removeItem(LOOK_CACHE_KEY);
  } catch {
    /* nothing to clear */
  }
}

/**
 * The letichat look for the signed-in user: their pick, else their role's default. Until the
 * server answers, the look this tab last painted for the same owner. Signed out, none.
 */
export function useLetichatTheme(owner: string | undefined): LetichatTheme | undefined {
  const { data } = useThemeQuery(Boolean(owner));
  const look = useMemo(() => {
    if (data) {
      return resolveLetichatTheme(data.choice, data.roleDefault);
    }
    return readCachedLook(owner);
  }, [data, owner]);

  useEffect(() => {
    if (owner && data && look) {
      writeCachedLook(owner, look.id);
    }
  }, [owner, data, look]);

  return look;
}

/** The definition `ThemeProvider` should apply, or none for the stock look. */
export function useLetichatThemeDefinition(owner: string | undefined): ThemeDefinition | undefined {
  return useLetichatTheme(owner)?.definition;
}
