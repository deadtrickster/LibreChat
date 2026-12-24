/* Web Push in the service worker. Loaded by workbox `importScripts` beside heal.js, so this is
 * plain script, not a module: a `push` shows the notification the server encrypted, and a click
 * focuses the tab already on that conversation (telling it which card) or opens one.
 *
 * The server already stays quiet while a reader is looking at the conversation; this second check
 * covers the seconds between sending and delivery, when the tab came back to the front. */
(function (root) {
  var DEFAULT_TITLE = 'LibreChat';

  function payloadOf(event) {
    if (!event || !event.data) {
      return null;
    }
    var text = '';
    try {
      text = typeof event.data.text === 'function' ? event.data.text() : String(event.data || '');
    } catch {
      return null;
    }
    if (!text) {
      return null;
    }
    try {
      var parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    } catch {
      /* A plain string payload is still shown, as its own text. */
    }
    return { title: DEFAULT_TITLE, body: text };
  }

  function pathOf(url) {
    try {
      return new URL(url, 'http://x').pathname;
    } catch {
      return '';
    }
  }

  function scopeBase(scope) {
    return (
      (scope.registration && scope.registration.scope) ||
      (scope.location && scope.location.origin) ||
      '/'
    );
  }

  function absolute(scope, url) {
    try {
      return new URL(url || '/', scopeBase(scope)).href;
    } catch {
      return scopeBase(scope);
    }
  }

  function windowClients(scope) {
    if (!scope.clients || typeof scope.clients.matchAll !== 'function') {
      return Promise.resolve([]);
    }
    return scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
  }

  function focusedOnSameConversation(scope, url) {
    if (!url) {
      return Promise.resolve(false);
    }
    var wanted = pathOf(url);
    return windowClients(scope).then(function (clients) {
      return (clients || []).some(function (client) {
        return client.focused === true && pathOf(client.url) === wanted;
      });
    });
  }

  /* The card a tap opens rides along, so a tab already on its chat can focus it in place. */
  function cardData(payload) {
    var data = { url: payload.url || '/' };
    if (typeof payload.card === 'string' && payload.card) {
      data.card = payload.card;
    }
    if (payload.target && typeof payload.target === 'object') {
      data.target = payload.target;
    }
    return data;
  }

  /* A tab already on the chat is told the whole url, query included: its router applies `?card=`
   * without a reload, which would flash the chat before the card. */
  function tellOpen(client, url) {
    if (client && typeof client.postMessage === 'function') {
      try {
        client.postMessage({ type: 'letichat-open', url: url });
      } catch {
        /* A tab that cannot hear it is still focused. */
      }
    }
  }

  function installPushHandlers(scope) {
    scope.addEventListener('push', function (event) {
      var payload = payloadOf(event);
      if (!payload) {
        return;
      }
      var title = payload.title || DEFAULT_TITLE;
      var shown = focusedOnSameConversation(scope, payload.url)
        .then(function (focused) {
          if (focused) {
            return undefined;
          }
          return scope.registration.showNotification(title, {
            body: payload.body || '',
            tag: payload.tag || undefined,
            data: cardData(payload),
            icon: absolute(scope, 'assets/letichat-192.png'),
            badge: absolute(scope, 'assets/letichat-badge-96.png'),
          });
        })
        .catch(function () {
          return undefined;
        });
      if (event.waitUntil) {
        event.waitUntil(shown);
      }
    });

    scope.addEventListener('notificationclick', function (event) {
      var notification = event.notification;
      var url = (notification && notification.data && notification.data.url) || '/';
      if (notification && typeof notification.close === 'function') {
        notification.close();
      }
      var wanted = pathOf(url);
      var opened = windowClients(scope)
        .then(function (clients) {
          var match = (clients || []).find(function (client) {
            return pathOf(client.url) === wanted;
          });
          if (match) {
            tellOpen(match, url);
            return match.focus();
          }
          return scope.clients.openWindow(absolute(scope, url));
        })
        .catch(function () {
          return undefined;
        });
      if (event.waitUntil) {
        event.waitUntil(opened);
      }
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { installPushHandlers: installPushHandlers };
  } else if (root) {
    root.LCPush = { installPushHandlers: installPushHandlers };
  }
  /* A worker has no `window`; the test environment has one and installs its own stand-in scope. */
  if (typeof self !== 'undefined' && typeof window === 'undefined' && self.addEventListener) {
    installPushHandlers(self);
  }
})(typeof self !== 'undefined' ? self : this);
