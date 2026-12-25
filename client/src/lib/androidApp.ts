/** What the Android app reports when asked for an update. */
export type AndroidUpdateCheck = { available: boolean; versionName?: string };

type AndroidBridge = {
  version?: string;
  checkUpdate?: () => Promise<AndroidUpdateCheck>;
};

const USER_AGENT_TAG = /\bletichat-android\/([\w.+-]+)/;

/**
 * The Android app around this page, or null in a browser. The app's document-start script sets
 * `window.__letichat`; its user agent ends in `letichat-android/<version>` either way.
 */
export function androidApp(): {
  version: string | null;
  checkUpdate?: AndroidBridge['checkUpdate'];
} | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const bridge = (window as unknown as { __letichat?: AndroidBridge }).__letichat;
  const tagged = USER_AGENT_TAG.exec(navigator.userAgent)?.[1] ?? null;
  if (bridge == null && tagged == null) {
    return null;
  }
  const version = typeof bridge?.version === 'string' ? bridge.version : tagged;
  const checkUpdate = typeof bridge?.checkUpdate === 'function' ? bridge.checkUpdate : undefined;
  return { version, checkUpdate };
}
