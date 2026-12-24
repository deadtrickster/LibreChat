import hljs from 'highlight.js';
import { registerExtraLanguages } from '../highlightLanguages';

describe('registerExtraLanguages', () => {
  it('adds OpenSCAD under its name and the scad alias', async () => {
    const instance = hljs.newInstance();
    const registry = {
      registered: (name: string) => instance.getLanguage(name) != null,
      registerLanguage: jest.fn(
        (name: string, language: Parameters<typeof hljs.registerLanguage>[1]) =>
          instance.registerLanguage(name, language),
      ),
    };
    expect(registry.registered('scad')).toBe(false);

    await registerExtraLanguages(registry);

    expect(registry.registered('openscad')).toBe(true);
    expect(registry.registered('scad')).toBe(true);
    const html = instance.highlight('module box() { cube([10, 20, 5]); }', {
      language: 'scad',
    }).value;
    expect(html).toContain('hljs-');

    await registerExtraLanguages(registry);
    expect(registry.registerLanguage).toHaveBeenCalledTimes(1);
  });
});
