import { darkTheme, defaultTheme } from 'librechat-data-provider';
import type { ThemeDefinition } from 'librechat-data-provider';
import { kidAppearance } from './appearance';
import { paint, rgb } from './palette';

/** Toy race cars: track orange, racing blue, chequered black and white. */
export const TRACK_ORANGE = '#ff6a13';
export const RACE_ORANGE = '#c2410c';

export const raceCarsTheme: ThemeDefinition = {
  version: 1,
  name: 'letichat-race-cars',
  modes: {
    light: {
      colors: paint(defaultTheme, {
        ink: '#1d1d23',
        ink2: '#34343d',
        ink3: '#4b4b55',
        page: '#ffffff',
        canvas: '#fff0e0',
        panel: '#fff6ec',
        panel2: '#ffe6cc',
        hover: '#ffdcb8',
        bubble: '#dbe8ff',
        border: '#f3d2b0',
        border2: '#e5b88c',
        border3: '#93735a',
        accent: RACE_ORANGE,
        accentHover: '#9a330a',
        inverted: '#1d1d23',
        invertedHover: '#34343d',
        onInverted: '#ffffff',
        link: '#1d4ed8',
        brand: TRACK_ORANGE,
      }),
      appearance: kidAppearance(rgb('#1d1d23')),
    },
    dark: {
      colors: paint(darkTheme, {
        ink: '#f5f5f7',
        ink2: '#d6d6dc',
        ink3: '#b4b4be',
        page: '#1d1e23',
        canvas: '#141519',
        panel: '#25262c',
        panel2: '#2e2f36',
        hover: '#383943',
        bubble: '#3a2a1f',
        border: '#3a3b44',
        border2: '#4a4b56',
        border3: '#7c7e8e',
        accent: RACE_ORANGE,
        accentHover: '#9a330a',
        inverted: '#ff8a3d',
        invertedHover: '#ffa466',
        onInverted: '#1d1206',
        link: '#8ec2ff',
        brand: '#ff8a3d',
      }),
      appearance: kidAppearance(rgb('#000000')),
    },
  },
};
