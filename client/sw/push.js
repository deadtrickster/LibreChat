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

  /* A reminder's Snooze or Done button: posts the signed token, no tab and no session needed. */
  function postAction(scope, actionData, action) {
    if (!actionData || !actionData.token || !actionData.url || typeof scope.fetch !== 'function') {
      return Promise.resolve(false);
    }
    return scope
      .fetch(absolute(scope, actionData.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: actionData.token, action: action }),
        credentials: 'omit',
      })
      .then(function (response) {
        return response.ok;
      })
      .catch(function () {
        return false;
      });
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
    if (payload.actionData) {
      data.actionData = payload.actionData;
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
          var actions = Array.isArray(payload.actions) ? payload.actions.slice(0, 2) : [];
          return scope.registration.showNotification(title, {
            body: payload.body || '',
            tag: payload.tag || undefined,
            data: cardData(payload),
            actions: actions,
            requireInteraction: payload.requireInteraction === true,
            renotify: payload.kind === 'reminder' && !!payload.tag,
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
      if (event.action === 'snooze' || event.action === 'done') {
        var acted = postAction(
          scope,
          notification && notification.data && notification.data.actionData,
          event.action,
        );
        if (event.waitUntil) {
          event.waitUntil(acted);
        }
        return;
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
    module.exports = { installPushHandlers: installPushHandlers, postAction: postAction };
  } else if (root) {
    root.LCPush = { installPushHandlers: installPushHandlers };
  }
  /* A worker has no `window`; the test environment has one and installs its own stand-in scope. */
  if (typeof self !== 'undefined' && typeof window === 'undefined' && self.addEventListener) {
    installPushHandlers(self);
  }
})(typeof self !== 'undefined' ? self : this);
