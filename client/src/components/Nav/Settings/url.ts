/** `?settings=<tab>` keeps the open settings section in the address, so a reload reopens it. */
export const SETTINGS_PARAM = 'settings';

export function readSettingsTab(): string | null {
  return new URLSearchParams(window.location.search).get(SETTINGS_PARAM);
}

/**
 * Through the history API rather than the router: the dialog is not a route, and a router
 * navigation would re-run every query-param effect of the chat under it.
 */
export function writeSettingsTab(tab: string | null) {
  const url = new URL(window.location.href);
  if (tab == null) {
    url.searchParams.delete(SETTINGS_PARAM);
  } else {
    url.searchParams.set(SETTINGS_PARAM, tab);
  }
  if (url.href !== window.location.href) {
    window.history.replaceState(window.history.state, '', url);
  }
}
