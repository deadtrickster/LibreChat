import type { IThemeAppearance } from 'librechat-data-provider';

/** Round, soft and a little bigger: the shared shape of the kid themes. */
export function kidAppearance(shadowInk: string): Partial<IThemeAppearance> {
  const soft = (y: number, blur: number, alpha: number) =>
    `0 ${y}px ${blur}px 0 rgb(${shadowInk} / ${alpha})`;
  return {
    controlRadius: '0.875rem',
    roundControlRadius: '9999px',
    surfaceRadius: '1rem',
    largeSurfaceRadius: '1.5rem',
    menuRadius: '1rem',
    popoverRadius: '1.25rem',
    menuPanelRadius: '1rem',
    compactPanelRadius: '0.875rem',
    tooltipRadius: '0.75rem',
    tabRadius: '0.75rem',
    checkboxRadius: '0.375rem',
    radiusSm: '0.375rem',
    radiusMd: '0.625rem',
    radiusLg: '0.875rem',
    radiusXl: '1.125rem',
    radius2xl: '1.5rem',
    radius3xl: '2rem',
    authControlRadius: '1.25rem',
    authActionRadius: '1rem',
    controlFontWeight: '600',
    fontFamily: "ui-rounded, 'SF Pro Rounded', Inter, sans-serif",
    displayFontFamily: "ui-rounded, 'SF Pro Rounded', Inter, sans-serif",
    dialogTitleFontFamily: "ui-rounded, 'SF Pro Rounded', Inter, sans-serif",
    shadowXs: soft(1, 2, 0.12),
    shadowSm: `${soft(2, 0, 0.12)}, ${soft(2, 6, 0.1)}`,
    shadowMd: `${soft(3, 0, 0.12)}, ${soft(4, 10, 0.12)}`,
    shadowLg: `${soft(4, 0, 0.12)}, ${soft(10, 20, 0.14)}`,
    menuShadow: `${soft(4, 0, 0.12)}, ${soft(10, 20, 0.16)}`,
    elevationSurface: `${soft(4, 0, 0.12)}, ${soft(10, 20, 0.14)}`,
    welcomeBackdrop: 'dots',
  };
}
