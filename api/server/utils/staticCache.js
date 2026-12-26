const path = require('path');
const express = require('express');
const expressStaticGzip = require('express-static-gzip');

const oneDayInSeconds = 24 * 60 * 60;

const sMaxAge = process.env.STATIC_CACHE_S_MAX_AGE || oneDayInSeconds;
const maxAge = process.env.STATIC_CACHE_MAX_AGE || oneDayInSeconds * 2;
const isEnabled = (value) => value === true || String(value).toLowerCase() === 'true';

/**
 * Vite's content-hashed bundle names (`index.Bmaw_lrw.js`): the hash changes with the bytes, so
 * the file can be cached hard. Stable names in the same directory (`favicon-32x32.png`, the
 * icons) keep the plain max-age, since a rebrand replaces them under the same URL.
 */
const CONTENT_HASHED_ASSET =
  /\.[A-Za-z0-9_-]{8,}\.(?:js|mjs|css|woff2?|png|jpe?g|gif|svg|webp|avif|wasm)$/;

/** Files the browser must re-read on every load: a cached copy of any of them pins a client to a
 *  build the server no longer serves. */
const NEVER_CACHED = new Set([
  'index.html',
  'manifest.json',
  'sw.js',
  'sw-heal.js',
  'sw-offline.js',
  /** The worker caches it again at each install; a stale copy would keep an old page offline. */
  'offline.html',
  /** The script the shell loads to register the worker, and the one it reads its own build from. */
  'registerSW.js',
]);

/**
 * Creates an Express static middleware with optional precompressed asset serving and configurable caching
 *
 * @param {string} staticPath - The file system path to serve static files from
 * @param {Object} [options={}] - Configuration options
 * @param {boolean} [options.noCache=false] - If true, disables caching entirely for all files
 * @param {boolean} [options.skipGzipScan=false] - If true, skips expressStaticGzip middleware
 * @returns {ReturnType<expressStaticGzip>|ReturnType<express.static>} Express middleware function for serving static files
 */
function staticCache(staticPath, options = {}) {
  const { noCache = false, skipGzipScan = false } = options;
  const enableBrotli = isEnabled(process.env.ENABLE_STATIC_ASSET_BROTLI);

  const setHeaders = (res, filePath) => {
    if (res.locals?.privateImageCache) {
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Vary', 'Cookie');
      return;
    }
    if (process.env.NODE_ENV?.toLowerCase() !== 'production') {
      return;
    }
    if (noCache) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      return;
    }
    if (filePath && filePath.replace(/\\/g, '/').includes('/dist/images/')) {
      return;
    }
    const fileName = filePath ? path.basename(filePath) : '';

    if (NEVER_CACHED.has(fileName) || fileName.endsWith('.webmanifest')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    } else {
      const immutable = CONTENT_HASHED_ASSET.test(fileName) ? ', immutable' : '';
      res.setHeader('Cache-Control', `public, max-age=${maxAge}, s-maxage=${sMaxAge}${immutable}`);
    }
  };

  if (skipGzipScan) {
    return express.static(staticPath, {
      setHeaders,
      index: false,
    });
  } else {
    return expressStaticGzip(staticPath, {
      enableBrotli,
      orderPreference: enableBrotli ? ['br', 'gz'] : ['gz'],
      setHeaders,
      index: false,
    });
  }
}

module.exports = staticCache;
