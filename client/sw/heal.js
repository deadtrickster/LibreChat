/* Runs inside the generated service worker via workbox `importScripts`.
 * When a new build's worker activates, pages served from a previous build
 * can no longer load their hashed chunks (the old precache is purged) and
 * carry no recovery code of their own — the worker is the only code path
 * stale clients fetch fresh. Ping every window client; reload the ones
 * that cannot answer. */
(function () {
  var PING_TYPE = 'LC_SW_PING';
  var PONG_TYPE = 'LC_SW_PONG';
  var PONG_TIMEOUT_MS = 1500;

  function installHealHandlers(scope) {
    var pendingPongs = new Map();
    /* Only a worker that replaces an older one can leave pages on a purged build. A first
     * install has no stale page, and a page busy loading would miss the ping and be reloaded. */
    var replacesWorker = false;

    scope.addEventListener('install', function () {
      replacesWorker = scope.registration.active != null;
    });

    scope.addEventListener('message', function (event) {
      if (!event.data || event.data.type !== PONG_TYPE || !event.source) {
        return;
      }
      var resolvePong = pendingPongs.get(event.source.id);
      if (resolvePong) {
        pendingPongs.delete(event.source.id);
        resolvePong(true);
      }
    });

    function pingClient(client) {
      return new Promise(function (resolve) {
        pendingPongs.set(client.id, resolve);
        setTimeout(function () {
          if (pendingPongs.delete(client.id)) {
            resolve(false);
          }
        }, PONG_TIMEOUT_MS);
        client.postMessage({ type: PING_TYPE });
      });
    }

    function reloadUnresponsiveClients() {
      return scope.clients
        .claim()
        .then(function () {
          if (!replacesWorker) {
            return [];
          }
          return scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
        })
        .then(function (windowClients) {
          var topLevelClients = windowClients.filter(function (client) {
            return client.frameType !== 'nested';
          });
          return Promise.all(
            topLevelClients.map(function (client) {
              return pingClient(client).then(function (responsive) {
                if (responsive) {
                  return;
                }
                /* Not awaited: the reload's request goes to this worker, whose fetch events
                 * wait for the activation that would be waiting on the reload. */
                Promise.resolve()
                  .then(function () {
                    return client.navigate(client.url);
                  })
                  .catch(function () {
                    /* client closed or no longer controllable */
                  });
              });
            }),
          );
        });
    }

    scope.addEventListener('activate', function (event) {
      event.waitUntil(reloadUnresponsiveClients());
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { installHealHandlers: installHealHandlers };
  }
  /* A worker has no `window`; the test environment has one and installs its own stand-in scope. */
  if (typeof self !== 'undefined' && typeof window === 'undefined' && self.addEventListener) {
    installHealHandlers(self);
  }
})();
