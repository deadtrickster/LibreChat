import { defaultTheme, resolveTheme, validateThemeDefinition } from 'librechat-data-provider';
import type { IThemeRGB, ThemeMode } from 'librechat-data-provider';
import { LETICHAT_THEMES } from '../registry';
import { READABLE_PAIRS, contrast, rgb } from '../palette';

const looks = LETICHAT_THEMES.filter((look) => look.definition);
const modes: ThemeMode[] = ['light', 'dark'];

describe('palette helpers', () => {
  it('converts hex to a bare triplet and refuses anything else', () => {
    expect(rgb('#ffd938')).toBe('255 217 56');
    expect(() => rgb('ffd93')).toThrow();
    expect(() => rgb('rgb(1,2,3)')).toThrow();
  });

  it('measures WCAG contrast', () => {
    expect(contrast('0 0 0', '255 255 255')).toBeCloseTo(21, 5);
    expect(contrast('255 255 255', '255 255 255')).toBeCloseTo(1, 5);
  });
});

describe.each(looks.map((look) => [look.id, look] as const))('%s', (_id, look) => {
  it('is a valid versioned definition named for letichat', () => {
    expect(validateThemeDefinition(look.definition!)).toEqual([]);
    expect(look.definition!.name).toBe(`letichat-${look.id}`);
  });

  it.each(modes)('paints every stock colour role in %s', (mode) => {
    const colors = look.definition!.modes[mode]!.colors!;
    for (const key of Object.keys(defaultTheme) as (keyof IThemeRGB)[]) {
      expect(colors[key]).toMatch(/^\d{1,3} \d{1,3} \d{1,3}$/);
    }
  });

  it.each(modes)('keeps every text pair at WCAG AA in %s', (mode) => {
    const { colors } = resolveTheme(look.definition!, mode);
    const failures = READABLE_PAIRS.flatMap(([text, surface, min]) => {
      const ratio = contrast(colors[text] as string, colors[surface] as string);
      return ratio < min ? [`${text} on ${surface}: ${ratio.toFixed(2)} < ${min}`] : [];
    });
    expect(failures).toEqual([]);
  });

  it.each(modes)('rounds its controls and asks for its welcome pictures in %s', (mode) => {
    const { appearance } = resolveTheme(look.definition!, mode);
    expect(appearance.welcomeBackdrop).toBe('dots');
    expect(parseFloat(appearance.controlRadius)).toBeGreaterThanOrEqual(0.75);
  });
});

describe('bananas', () => {
  it('uses lemon peel, not olive, for its signature yellow', () => {
    const bananas = LETICHAT_THEMES.find((look) => look.id === 'bananas')!;
    const [r, g, b] = rgb(bananas.swatch[2])
      .split(' ')
      .map((v) => Number(v) / 255);
    expect(r).toBeCloseTo(1, 1);
    expect(g).toBeCloseTo(0.85, 1);
    expect(b).toBeCloseTo(0.22, 1);
    expect(bananas.definition!.modes.light!.colors!['rgb-ring-primary']).toBe('255 217 56');
  });
});
