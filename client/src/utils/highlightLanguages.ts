import type { LanguageFn } from 'highlight.js';

type Registry = {
  registered: (name: string) => boolean;
  registerLanguage?: (name: string, language: LanguageFn) => void;
};

/**
 * Grammars past lowlight's common set that chats name in fences and file names. Registered on the
 * shared lowlight instance, which rehype-highlight and the tool rows both highlight with. A
 * grammar's own aliases come with it (`scad` for OpenSCAD).
 */
export async function registerExtraLanguages(lowlight: Registry): Promise<void> {
  if (typeof lowlight.registerLanguage !== 'function' || lowlight.registered('openscad')) {
    return;
  }
  try {
    const { default: openscad } = await import('highlight.js/lib/languages/openscad');
    lowlight.registerLanguage('openscad', openscad);
  } catch {
    /* A grammar that fails to load leaves its fences plain; the common set still highlights. */
  }
}
