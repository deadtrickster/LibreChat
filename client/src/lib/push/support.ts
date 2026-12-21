/** Whether this browser can receive Web Push, and the one platform where it needs an install. */

export type PushSupport = 'supported' | 'insecure' | 'unsupported' | 'ios_needs_install';

/** The app running from the home screen: an installed PWA. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const navigatorWithStandalone = window.navigator as Navigator & { standalone?: boolean };
  if (navigatorWithStandalone.standalone === true) {
    return true;
  }
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches
  );
}

export function isIos(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const userAgent = navigator.userAgent ?? '';
  if (/iPad|iPhone|iPod/.test(userAgent)) {
    return true;
  }
  /** iPadOS reports a Mac user agent; the touch screen is what tells it apart. */
  return /Macintosh/.test(userAgent) && (navigator.maxTouchPoints ?? 0) > 1;
}

/**
 * iOS 16.4 and later have Web Push for a web app, but only once it is added to the home screen:
 * a Safari tab has no `pushManager` to subscribe with.
 */
export function isIosNeedsInstall(): boolean {
  return isIos() && !isStandalone();
}

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'unsupported';
  }
  if (isIosNeedsInstall()) {
    return 'ios_needs_install';
  }
  if (
    !('serviceWorker' in navigator) ||
    !('PushManager' in window) ||
    !('Notification' in window)
  ) {
    return 'unsupported';
  }
  if (window.isSecureContext === false) {
    return 'insecure';
  }
  return 'supported';
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}
