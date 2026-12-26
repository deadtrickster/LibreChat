import { darkTheme, defaultTheme } from 'librechat-data-provider';
import type { ThemeDefinition } from 'librechat-data-provider';
import { kidAppearance } from './appearance';
import { paint, rgb } from './palette';

/** Friendly dinosaurs: fern greens, lagoon teal, sunset orange. */
export const DINO_ORANGE = '#f28c28';
export const DINO_TEAL = '#0e6f68';

export const dinosTheme: ThemeDefinition = {
  version: 1,
  name: 'letichat-dinos',
  modes: {
    light: {
      colors: paint(defaultTheme, {
        ink: '#163a2a',
        ink2: '#284d3d',
        ink3: '#3b5f4f',
        page: '#f4fbf5',
        canvas: '#dcf2e2',
        panel: '#e8f7ec',
        panel2: '#d3eedb',
        hover: '#c5e8cf',
        bubble: '#ffe1c2',
        border: '#bfe0c8',
        border2: '#9ccbac',
        border3: '#5f8a71',
        accent: DINO_TEAL,
        accentHover: '#0a5a54',
        inverted: '#163a2a',
        invertedHover: '#235141',
        onInverted: '#f4fbf5',
        link: '#0b6660',
        brand: DINO_ORANGE,
      }),
      appearance: kidAppearance(rgb('#163a2a')),
    },
    dark: {
      colors: paint(darkTheme, {
        ink: '#e6f7ee',
        ink2: '#c3ddd0',
        ink3: '#a5c6b6',
        page: '#11261e',
        canvas: '#0b1c16',
        panel: '#173028',
        panel2: '#1d3a30',
        hover: '#24463a',
        bubble: '#4a2f17',
        border: '#2a4a3e',
        border2: '#3a6253',
        border3: '#6b9a85',
        accent: DINO_TEAL,
        accentHover: '#0a5a54',
        inverted: '#3dd6c4',
        invertedHover: '#6fe3d5',
        onInverted: '#08221d',
        link: '#6fe3d5',
        brand: '#fb9a3c',
      }),
      appearance: kidAppearance(rgb('#000000')),
    },
  },
};
