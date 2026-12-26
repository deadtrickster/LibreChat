import { registerWelcomeBackdrop } from '~/components/Chat/Backdrop';
import LetichatBackdrop from './Backdrop';
import './decor.css';

/** The kid looks ask for the `dots` backdrop; this build paints their pictures for it. */
registerWelcomeBackdrop('dots', LetichatBackdrop);

export { default as ThemePicker } from './ThemePicker';
export { useLetichatTheme, clearCachedLook } from './useLetichatTheme';
export { useLetichatDecor } from './decor';
export { LETICHAT_THEMES, resolveLetichatTheme } from './registry';
export type { LetichatTheme, LetichatThemeChoice, LetichatThemeId } from './registry';
