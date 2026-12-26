/** @jest-environment jsdom */
import { lowlight } from 'lowlight';
import openscad from 'highlight.js/lib/languages/openscad';
import { loadRehypeModules } from '../../../react/parts/rehype';
import { applyHighlightLanguages, registerHighlightLanguages } from '../highlightLanguages';

describe('registerHighlightLanguages', () => {
  const registrar = jest.fn((registry: typeof lowlight) => {
    registry.registerLanguage('openscad', openscad);
  });

  beforeAll(() => registerHighlightLanguages(registrar));

  it('adds the host grammar to the shared lowlight before the fence highlighter resolves', async () => {
    expect(lowlight.registered('openscad')).toBe(false);
    await loadRehypeModules();
    expect(lowlight.registered('openscad')).toBe(true);
    expect(lowlight.registered('scad')).toBe(true);
    const tree = lowlight.highlight('scad', 'cube([1, 2, 3]);');
    expect(JSON.stringify(tree)).toContain('hljs-');
  });

  it('runs each registrar once', async () => {
    await applyHighlightLanguages(lowlight);
    await applyHighlightLanguages(lowlight);
    expect(registrar).toHaveBeenCalledTimes(1);
  });
});
