import { isIos, isIosNeedsInstall, isStandalone, presenceFor, pushSupport } from '.';

const UA_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const UA_CHROME =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

function setUserAgent(value: string) {
  Object.defineProperty(window.navigator, 'userAgent', { value, configurable: true });
}

/** jsdom has no Web Push objects; the browser's are stubbed for the check that reads them. */
function withPushObjects(present: boolean) {
  const globals = {
    PushManager: function PushManager() {},
    Notification: function Notification() {},
  };
  for (const [name, value] of Object.entries(globals)) {
    if (present) {
      Object.defineProperty(window, name, { value, configurable: true, writable: true });
    } else {
      delete (window as unknown as Record<string, unknown>)[name];
    }
  }
  Object.defineProperty(window.navigator, 'serviceWorker', {
    value: present ? {} : undefined,
    configurable: true,
  });
}

describe('push support', () => {
  afterEach(() => {
    setUserAgent(UA_CHROME);
    delete (window.navigator as Navigator & { standalone?: boolean }).standalone;
  });

  it('is supported in a desktop browser with a service worker, PushManager and notifications', () => {
    setUserAgent(UA_CHROME);
    withPushObjects(true);

    expect(pushSupport()).toBe('supported');
  });

  it('tells an iPhone to install the app to the home screen first', () => {
    setUserAgent(UA_IPHONE);
    withPushObjects(true);

    expect(isIos()).toBe(true);
    expect(isStandalone()).toBe(false);
    expect(isIosNeedsInstall()).toBe(true);
    expect(pushSupport()).toBe('ios_needs_install');
  });

  it('counts an installed iPhone web app as standalone', () => {
    setUserAgent(UA_IPHONE);
    Object.defineProperty(window.navigator, 'standalone', { value: true, configurable: true });

    expect(isStandalone()).toBe(true);
    expect(isIosNeedsInstall()).toBe(false);
  });

  it('reports a browser without PushManager as unsupported', () => {
    setUserAgent(UA_CHROME);
    withPushObjects(false);

    expect(pushSupport()).toBe('unsupported');
  });
});

describe('presenceFor', () => {
  it('reports only a visible, focused tab on a conversation', () => {
    expect(presenceFor('convo-1', { visible: true, focused: true })).toEqual({
      conversationId: 'convo-1',
      focused: true,
    });
    expect(presenceFor('convo-1', { visible: false, focused: true })).toEqual({
      conversationId: null,
      focused: false,
    });
    expect(presenceFor('convo-1', { visible: true, focused: false })).toEqual({
      conversationId: null,
      focused: false,
    });
    expect(presenceFor(null, { visible: true, focused: true })).toEqual({
      conversationId: null,
      focused: false,
    });
    expect(presenceFor('new', { visible: true, focused: true })).toEqual({
      conversationId: null,
      focused: false,
    });
  });
});
