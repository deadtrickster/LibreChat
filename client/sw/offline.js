/* Runs inside the generated service worker via workbox `importScripts`.
 * The app shell is not precached (the server rewrites index.html per request), so a page
 * opened with no network would be the browser's own error. A navigation that cannot reach
 * the server gets a small page of ours instead, which reloads when the network returns. */
(function (root) {
  'use strict';

  var OFFLINE_CACHE = 'lc-offline-v1';

  function installOfflineHandlers(scope) {
    var offlineUrl = new URL('offline.html', scope.registration.scope).href;

    scope.addEventListener('install', function (event) {
      event.waitUntil(
        scope.caches
          .open(OFFLINE_CACHE)
          .then(function (cache) {
            return cache.add(new Request(offlineUrl, { cache: 'reload' }));
          })
          .catch(function () {
            return undefined;
          }),
      );
    });

    scope.addEventListener('fetch', function (event) {
      if (event.request.mode !== 'navigate') {
        return;
      }
      event.respondWith(
        scope.fetch(event.request).catch(function () {
          return scope.caches.match(offlineUrl, { cacheName: OFFLINE_CACHE }).then(function (page) {
            return page || Response.error();
          });
        }),
      );
    });
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      installOfflineHandlers: installOfflineHandlers,
      OFFLINE_CACHE: OFFLINE_CACHE,
    };
  } else if (root) {
    root.LCOffline = { installOfflineHandlers: installOfflineHandlers };
  }
  /* A worker has no `window`; the test environment has one and installs its own stand-in scope. */
  if (typeof self !== 'undefined' && typeof window === 'undefined' && self.addEventListener) {
    installOfflineHandlers(self);
  }
})(typeof self !== 'undefined' ? self : this);
