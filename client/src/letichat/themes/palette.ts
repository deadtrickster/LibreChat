import type { IThemeRGB } from 'librechat-data-provider';

/**
 * The few colours a letichat theme picks per mode. `paint` spreads them over every neutral,
 * surface, text, border and accent role of the stock palette, so a theme is a page of seeds
 * and upstream can add roles without a theme falling out of step.
 */
export type Seeds = {
  /** Text: primary, secondary, tertiary. Each clears 4.5:1 on every surface below. */
  ink: string;
  ink2: string;
  ink3: string;
  /** Chat column, composer, dialogs, menus. */
  page: string;
  /** Behind the chat column and the sidebar. */
  canvas: string;
  /** Cards, code chrome, the search pill. */
  panel: string;
  /** Selected tabs, active rows, inline code. */
  panel2: string;
  hover: string;
  /** The user's own message bubble. */
  bubble: string;
  border: string;
  border2: string;
  border3: string;
  /** Submit fills; always carry white text. */
  accent: string;
  accentHover: string;
  /** Primary buttons, checked boxes and switches, with `onInverted` on them. */
  inverted: string;
  invertedHover: string;
  onInverted: string;
  link: string;
  /** The theme's signature colour: rings, bullets, decoration. Never under text. */
  brand: string;
};

/** `#rrggbb` to the bare `R G B` triplet the token layer stores. */
export function rgb(hex: string): string {
  const value = hex.replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(value)) {
    throw new Error(`not a #rrggbb colour: ${hex}`);
  }
  return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16)).join(' ');
}

function luminance(triplet: string): number {
  const [r, g, b] = triplet
    .split(' ')
    .map(Number)
    .map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two `R G B` triplets. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export function paint(base: IThemeRGB, s: Seeds, extra: Partial<IThemeRGB> = {}): IThemeRGB {
  const c = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, rgb(v)])) as Seeds;
  const roles: Partial<IThemeRGB> = {
    'rgb-text-primary': c.ink,
    'rgb-text-secondary': c.ink2,
    'rgb-text-secondary-alt': c.ink2,
    'rgb-text-tertiary': c.ink3,
    'rgb-text-muted': c.ink3,
    'rgb-badge-label': c.ink,
    'rgb-shimmer-base': c.ink,
    'rgb-shimmer-dip': c.border3,
    'rgb-dialog-title': c.ink,
    'rgb-field-text': c.ink,
    'rgb-text-tooltip': c.ink,
    'rgb-avatar-text': c.ink,
    'rgb-table-header-text': c.ink2,
    'rgb-syntax-text': c.ink,

    'rgb-link': c.link,
    'rgb-link-hover': c.ink,
    'rgb-link-visited': c.link,
    'rgb-link-prose': c.link,
    'rgb-link-inline': c.link,
    'rgb-accent-primary': c.accent,
    'rgb-accent-primary-hover': c.accentHover,

    'rgb-ring-primary': c.brand,
    'rgb-focus-outline': c.ink,
    'rgb-focus-control': c.ink,
    'rgb-border-field-focus': c.ink,
    'rgb-focus-subtle': c.border3,

    'rgb-header-primary': c.page,
    'rgb-header-hover': c.hover,
    'rgb-header-button-hover': c.hover,

    'rgb-surface-active': c.panel2,
    'rgb-surface-active-alt': c.hover,
    'rgb-surface-hover': c.hover,
    'rgb-surface-hover-alt': c.border,
    'rgb-surface-pressed': c.hover,
    'rgb-surface-composer-hover': c.panel,
    'rgb-surface-primary': c.page,
    'rgb-chart-widget-surface': c.page,
    'rgb-chart-widget-stroke': c.border,
    'rgb-surface-primary-alt': c.canvas,
    'rgb-surface-primary-contrast': c.panel2,
    'rgb-surface-secondary': c.panel,
    'rgb-surface-secondary-alt': c.hover,
    'rgb-surface-tertiary': c.panel2,
    'rgb-surface-tertiary-alt': c.page,
    'rgb-surface-dialog': c.page,
    'rgb-surface-submit': c.accent,
    'rgb-surface-submit-hover': c.accentHover,
    'rgb-surface-chat': c.page,
    'rgb-surface-code': c.panel,
    'rgb-surface-code-body': c.page,
    'rgb-surface-code-inline': c.panel2,
    'rgb-prose-bullet': c.brand,
    'rgb-prose-quote-bar': c.border3,
    'rgb-surface-inverted': c.inverted,
    'rgb-surface-inverted-hover': c.invertedHover,
    'rgb-surface-inverted-pressed': c.invertedHover,
    'rgb-button-primary': c.inverted,
    'rgb-button-primary-hover': c.invertedHover,
    'rgb-text-inverted': c.onInverted,
    'rgb-text-on-status': rgb('#ffffff'),

    'rgb-border-light': c.border,
    'rgb-border-medium': c.border2,
    'rgb-border-medium-alt': c.border2,
    'rgb-border-heavy': c.border3,
    'rgb-border-xheavy': c.border3,
    'rgb-drawer-edge': c.canvas,
    'rgb-border-control': c.border2,
    'rgb-field-fill': c.page,
    'rgb-surface-tooltip': c.page,
    'rgb-surface-canvas': c.canvas,
    'rgb-surface-user-message': c.bubble,
    'rgb-surface-card': c.panel,
    'rgb-surface-card-hover': c.panel2,
    'rgb-surface-nav-hover': c.hover,
    'rgb-surface-nav-selected': c.panel2,
    'rgb-surface-tab-selected': c.panel2,
    'rgb-surface-menu': c.page,
    'rgb-surface-popover': c.page,
    'rgb-border-menu': c.border,
    'rgb-surface-composer': c.page,
    'rgb-surface-search': c.panel,
    'rgb-surface-sidebar': c.canvas,
    'rgb-surface-disabled': c.panel2,
    'rgb-border-disabled': c.border,

    'rgb-avatar-placeholder': c.panel,
    'rgb-page-canvas': c.canvas,
    'rgb-select-fill': c.page,
    'rgb-button-neutral-text': c.ink2,
    'rgb-button-neutral-hover': c.hover,
    'rgb-switch-thumb': c.page,
    'rgb-checkbox-fill': c.page,
    'rgb-table-header-fill': c.panel,
    'rgb-presentation': c.page,
  };
  return { ...base, ...roles, ...extra };
}

/** Pairs the readability test holds to WCAG AA: [text role, surface role, minimum]. */
export const READABLE_PAIRS: ReadonlyArray<readonly [keyof IThemeRGB, keyof IThemeRGB, number]> =
  (() => {
    const texts: (keyof IThemeRGB)[] = [
      'rgb-text-primary',
      'rgb-text-secondary',
      'rgb-text-tertiary',
      'rgb-link',
    ];
    const surfaces: (keyof IThemeRGB)[] = [
      'rgb-surface-primary',
      'rgb-surface-primary-alt',
      'rgb-surface-secondary',
      'rgb-surface-tertiary',
      'rgb-surface-hover',
      'rgb-surface-chat',
      'rgb-surface-composer',
      'rgb-surface-dialog',
      'rgb-surface-sidebar',
      'rgb-surface-canvas',
      'rgb-surface-user-message',
      'rgb-surface-card',
      'rgb-surface-nav-selected',
      'rgb-surface-code',
      'rgb-surface-menu',
    ];
    const pairs: [keyof IThemeRGB, keyof IThemeRGB, number][] = texts.flatMap((t) =>
      surfaces.map((bg) => [t, bg, 4.5] as [keyof IThemeRGB, keyof IThemeRGB, number]),
    );
    pairs.push(
      ['rgb-text-on-status', 'rgb-surface-submit', 4.5],
      ['rgb-text-on-status', 'rgb-surface-submit-hover', 4.5],
      ['rgb-text-inverted', 'rgb-button-primary', 4.5],
      ['rgb-text-inverted', 'rgb-button-primary-hover', 4.5],
      ['rgb-text-inverted', 'rgb-surface-inverted', 4.5],
      ['rgb-text-primary', 'rgb-surface-code-inline', 4.5],
      ['rgb-status-error', 'rgb-surface-primary', 4.5],
      ['rgb-status-success', 'rgb-surface-primary', 4.5],
      ['rgb-status-warning', 'rgb-surface-primary', 4.5],
      ['rgb-text-destructive', 'rgb-surface-primary', 4.5],
      ['rgb-text-warning', 'rgb-surface-primary', 4.5],
      ['rgb-border-heavy', 'rgb-surface-primary', 3],
      ['rgb-focus-outline', 'rgb-surface-primary', 3],
    );
    return pairs;
  })();
