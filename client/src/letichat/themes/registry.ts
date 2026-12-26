import type { ThemeDefinition } from 'librechat-data-provider';
import { banana, dino, flag, footprint, leaf, raceCar, strips } from './motifs';
import { raceCarsTheme } from './raceCars';
import { bananasTheme } from './bananas';
import { dinosTheme } from './dinos';

/** A look the picker offers. `default` is the stock LibreChat look and carries no definition. */
export type LetichatThemeId = 'default' | 'bananas' | 'dinos' | 'race-cars';
/** What a user stores: a look, or `auto` to follow the default for their role. */
export type LetichatThemeChoice = LetichatThemeId | 'auto';

export type LetichatTheme = {
  id: LetichatThemeId;
  label: string;
  kid: boolean;
  definition?: ThemeDefinition;
  /** Three swatches for the picker: page, accent, signature. */
  swatch: readonly [string, string, string];
  /** Pictures for the welcome screen, largest first. */
  motifs: readonly string[];
  /** The header's lower edge, repeated. */
  strip?: string;
};

export const LETICHAT_THEMES: readonly LetichatTheme[] = [
  {
    id: 'default',
    label: 'Standard',
    kid: false,
    swatch: ['#ffffff', '#047857', '#212121'],
    motifs: [],
  },
  {
    id: 'bananas',
    label: 'Bananas',
    kid: true,
    definition: bananasTheme,
    swatch: ['#fff1bf', '#3d7a26', '#ffd938'],
    motifs: [banana, leaf],
    strip: strips.bananas,
  },
  {
    id: 'dinos',
    label: 'Dinos',
    kid: true,
    definition: dinosTheme,
    swatch: ['#dcf2e2', '#0e6f68', '#f28c28'],
    motifs: [dino, footprint],
    strip: strips.dinos,
  },
  {
    id: 'race-cars',
    label: 'Race cars',
    kid: true,
    definition: raceCarsTheme,
    swatch: ['#fff0e0', '#c2410c', '#1d1d23'],
    motifs: [raceCar, flag],
    strip: strips.raceCars,
  },
];

/** Every value a user may store; the server keeps the same list in its `themeIds.json`. */
export const THEME_CHOICES: readonly LetichatThemeChoice[] = [
  'auto',
  ...LETICHAT_THEMES.map((theme) => theme.id),
];

const byId = new Map(LETICHAT_THEMES.map((theme) => [theme.id, theme]));
const byName = new Map(
  LETICHAT_THEMES.flatMap((theme) => (theme.definition ? [[theme.definition.name, theme]] : [])),
);

export const isThemeId = (value: unknown): value is LetichatThemeId =>
  typeof value === 'string' && byId.has(value as LetichatThemeId);

export const themeById = (id: LetichatThemeId): LetichatTheme =>
  byId.get(id) ?? (byId.get('default') as LetichatTheme);

/** The theme whose definition the document root names in `data-theme`, if it is ours. */
export const themeByDefinitionName = (
  name: string | null | undefined,
): LetichatTheme | undefined => (name ? byName.get(name) : undefined);

/**
 * The look in effect: the user's own pick, else the default for their role, else the stock look.
 * An id this build does not know (a newer server, an older client) reads as no pick.
 */
export function resolveLetichatTheme(
  choice: string | null | undefined,
  roleDefault: string | null | undefined,
): LetichatTheme {
  if (isThemeId(choice)) {
    return themeById(choice);
  }
  if (isThemeId(roleDefault)) {
    return themeById(roleDefault);
  }
  return themeById('default');
}
