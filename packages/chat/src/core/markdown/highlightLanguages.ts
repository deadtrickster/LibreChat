import type { lowlight } from 'lowlight';

/** Adds grammars to the shared lowlight instance that code blocks, tool rows and diffs use. */
export type HighlightLanguageRegistrar = (registry: typeof lowlight) => void | Promise<void>;

const registrars: HighlightLanguageRegistrar[] = [];
const runs = new Map<HighlightLanguageRegistrar, Promise<void>>();

/**
 * Lets the host highlight languages past lowlight's common set. Call it before the first render;
 * each registrar runs once, the first time any highlighter loads lowlight.
 */
export function registerHighlightLanguages(registrar: HighlightLanguageRegistrar): void {
  if (!registrars.includes(registrar)) {
    registrars.push(registrar);
  }
}

/** Runs the host's registrars on `registry`; a registrar that fails leaves its fences plain. */
export function applyHighlightLanguages(registry: typeof lowlight): Promise<void> {
  if (registrars.length === 0) {
    return Promise.resolve();
  }
  return Promise.all(
    registrars.map((registrar) => {
      let run = runs.get(registrar);
      if (run == null) {
        run = Promise.resolve()
          .then(() => registrar(registry))
          .catch(() => undefined);
        runs.set(registrar, run);
      }
      return run;
    }),
  ).then(() => undefined);
}
