import serverIds from '../../../../../api/server/routes/letichat/themeIds.json';
import {
  LETICHAT_THEMES,
  THEME_CHOICES,
  isThemeId,
  resolveLetichatTheme,
  themeByDefinitionName,
} from '../registry';
import * as motifs from '../motifs';

describe('letichat theme registry', () => {
  it('offers the stock look first and the three kid looks', () => {
    expect(LETICHAT_THEMES.map((look) => look.id)).toEqual([
      'default',
      'bananas',
      'dinos',
      'race-cars',
    ]);
    expect(LETICHAT_THEMES[0].definition).toBeUndefined();
    expect(LETICHAT_THEMES.filter((look) => look.kid).map((look) => look.label)).toEqual([
      'Bananas',
      'Dinos',
      'Race cars',
    ]);
  });

  it('keeps the same choices as the server', () => {
    expect([...THEME_CHOICES]).toEqual(serverIds.choices);
    expect(isThemeId(serverIds.kidDefault)).toBe(true);
  });

  it('resolves the user pick first, then the role default, then the stock look', () => {
    expect(resolveLetichatTheme('dinos', 'bananas').id).toBe('dinos');
    expect(resolveLetichatTheme('default', 'bananas').id).toBe('default');
    expect(resolveLetichatTheme('auto', 'bananas').id).toBe('bananas');
    expect(resolveLetichatTheme(null, 'race-cars').id).toBe('race-cars');
    expect(resolveLetichatTheme('auto', null).id).toBe('default');
    expect(resolveLetichatTheme(undefined, undefined).id).toBe('default');
  });

  it('reads an id it does not know as no pick', () => {
    expect(resolveLetichatTheme('unicorns', 'dinos').id).toBe('dinos');
    expect(resolveLetichatTheme('unicorns', 'ponies').id).toBe('default');
    expect(isThemeId('__proto__')).toBe(false);
  });

  it('finds a look by the name the document root carries', () => {
    expect(themeByDefinitionName('letichat-race-cars')?.id).toBe('race-cars');
    expect(themeByDefinitionName('clickhouse')).toBeUndefined();
    expect(themeByDefinitionName(null)).toBeUndefined();
  });

  it('draws every picture in-house: shapes only, no external reference, no lettering', () => {
    const pictures = [
      ...Object.values(motifs).filter((value): value is string => typeof value === 'string'),
      ...Object.values(motifs.strips),
    ].filter((value) => value.startsWith('<svg'));
    expect(pictures.length).toBeGreaterThanOrEqual(9);
    for (const picture of pictures) {
      expect(picture).not.toMatch(/href|<image|<script|url\(|@import|on[a-z]+=/i);
      expect(picture).not.toMatch(/<text|<font/i);
    }
  });
});
