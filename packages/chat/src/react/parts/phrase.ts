import { createContext, useContext, useEffect, useState } from 'react';
import type { Context } from 'react';

/** A sentence a model wrote for one call, in both tenses. */
export type ToolModelPhrase = { done: string; running: string };

/** What a call is asked about: the tool, its argument keys (never their values), its target. */
export type ToolPhraseAsk = { name: string; argKeys: string[]; target: string };

/** Asks the host's small model for a call's phrase; null when it has none to give. */
export type ToolPhraseLoader = (ask: ToolPhraseAsk) => Promise<ToolModelPhrase | null>;

/** `null` where the host has no model to ask: the row keeps the table's fallback. */
export const ToolPhraseLoaderContext: Context<ToolPhraseLoader | null> =
  createContext<ToolPhraseLoader | null>(null);

/** The argument keys of a call, sorted, from the object or the JSON text it arrived as. */
export function phraseArgKeys(args: unknown): string[] {
  let value = args;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return [];
  }
  return Object.keys(value)
    .filter((key) => key.trim() !== '')
    .sort();
}

/**
 * The model's phrase for a call the table has no sentence for, once the host answers. Asked once
 * per shape; `ask` null asks nothing. A failed or empty answer leaves the fallback in place.
 */
export function useToolModelPhrase(ask: ToolPhraseAsk | null): ToolModelPhrase | undefined {
  const loader = useContext(ToolPhraseLoaderContext);
  const [answer, setAnswer] = useState<{ key: string; phrase: ToolModelPhrase } | null>(null);
  const key = ask ? `${ask.name}|${ask.argKeys.join(',')}|${ask.target}` : '';
  useEffect(() => {
    if (loader == null || ask == null || key === '') {
      return;
    }
    let live = true;
    loader(ask)
      .then((phrase) => {
        if (live && phrase != null) {
          setAnswer({ key, phrase });
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // The key is the ask: a new object for the same shape asks nothing again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loader, key]);
  return answer != null && answer.key === key ? answer.phrase : undefined;
}
