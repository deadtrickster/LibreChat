import { darkTheme, defaultTheme } from 'librechat-data-provider';
import type { ThemeDefinition } from 'librechat-data-provider';
import { kidAppearance } from './appearance';
import { paint, rgb } from './palette';

/** Needle-felt bananas: lemon peel (sRGB 1.00/0.85/0.22, never olive), leaf green, warm cream. */
export const LEMON_PEEL = '#ffd938';
export const LEAF = '#3d7a26';

export const bananasTheme: ThemeDefinition = {
  version: 1,
  name: 'letichat-bananas',
  modes: {
    light: {
      colors: paint(defaultTheme, {
        ink: '#3a2a10',
        ink2: '#574018',
        ink3: '#6b5223',
        page: '#fffaea',
        canvas: '#fff1bf',
        panel: '#fff5d1',
        panel2: '#ffeeb0',
        hover: '#ffe795',
        bubble: '#ffe58a',
        border: '#f0dc96',
        border2: '#e2c66e',
        border3: '#957526',
        accent: LEAF,
        accentHover: '#2f6220',
        inverted: '#4a3412',
        invertedHover: '#5e4419',
        onInverted: '#fffaea',
        link: '#2f6a1c',
        brand: LEMON_PEEL,
      }),
      appearance: kidAppearance(rgb('#7a5a16')),
    },
    dark: {
      colors: paint(darkTheme, {
        ink: '#fff3d1',
        ink2: '#ecdcae',
        ink3: '#d6c38e',
        page: '#2b2214',
        canvas: '#221a0e',
        panel: '#33281a',
        panel2: '#3d301e',
        hover: '#4a3a22',
        bubble: '#4d3d17',
        border: '#4f3f27',
        border2: '#65522f',
        border3: '#a48a52',
        accent: LEAF,
        accentHover: '#2f6220',
        inverted: LEMON_PEEL,
        invertedHover: '#ffe36b',
        onInverted: '#2b2008',
        link: '#ffdc5c',
        brand: LEMON_PEEL,
      }),
      appearance: kidAppearance(rgb('#000000')),
    },
  },
};
