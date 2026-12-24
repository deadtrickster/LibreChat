const fs = require('fs');
const path = require('path');
const express = require('express');

/** Only these names are ever served, so no request path reaches the filesystem. */
const APK = 'letichat.apk';
const VERSION = 'version.json';
const LINKS = 'assetlinks.json';

function apkDir() {
  const dir = process.env.ANDROID_APK_DIR?.trim();
  return dir ? path.resolve(dir) : null;
}

/** The Settings link is shown only when there is a file behind it. */
function androidAppAvailable() {
  const dir = apkDir();
  if (!dir) {
    return false;
  }
  try {
    return fs.statSync(path.join(dir, APK)).isFile();
  } catch {
    return false;
  }
}

function readVersion(dir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, VERSION), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

/**
 * A QR code of this page as inline SVG, so a phone can open it from a computer's screen. The
 * encoder comes with the client's dependencies; an image without them shows no code.
 */
function qrSvg(url) {
  try {
    const React = require('react');
    const { renderToStaticMarkup } = require('react-dom/server');
    const { QRCodeSVG } = require('qrcode.react');
    return renderToStaticMarkup(
      React.createElement(QRCodeSVG, {
        value: url,
        size: 168,
        marginSize: 2,
        title: 'QR code of this page',
        bgColor: '#ffffff',
        fgColor: '#111111',
      }),
    );
  } catch {
    return '';
  }
}

/** Where a phone finds this page: the configured client address, else the request's own. */
function pageUrl(req) {
  const base = process.env.DOMAIN_CLIENT?.trim() || `${req.protocol}://${req.get('host')}`;
  return `${base.replace(/\/+$/, '')}/download/android`;
}

const STYLE = `
:root { color-scheme: light dark; --bg: #ffffff; --fg: #212121; --muted: #5d5d5d;
  --line: #e3e3e3; --card: #f7f7f8; --brand: #4f46e5; --brand-fg: #ffffff; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #0d0d0d; --fg: #ececec; --muted: #b4b4b4; --line: #2f2f2f; --card: #171717; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 16px/1.5 Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 32rem; margin: 0 auto; padding: 1.5rem 1.25rem 3rem; }
.back { display: inline-flex; align-items: center; min-height: 2.5rem; color: var(--muted);
  text-decoration: none; font-size: .875rem; }
.back:hover { color: var(--fg); }
h1 { display: flex; align-items: center; gap: .75rem; font-size: 1.5rem; margin: 1rem 0 .5rem; }
h1 img { width: 2.5rem; height: 2.5rem; flex: none; }
p { margin: .5rem 0; }
.muted { color: var(--muted); font-size: .875rem; }
.get { display: flex; align-items: center; justify-content: center; min-height: 3rem;
  margin: 1.25rem 0; padding: .75rem 1rem; border-radius: .75rem; background: var(--brand);
  color: var(--brand-fg); font-weight: 600; text-decoration: none; }
.card { margin-top: 1.25rem; padding: 1rem; border: 1px solid var(--line); border-radius: .75rem;
  background: var(--card); }
code { font: .8125rem/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere;
  word-break: break-all; }
.qr { display: flex; gap: 1rem; align-items: center; }
.qr svg { flex: none; border-radius: .5rem; }
@media (max-width: 30rem) { .qr { flex-direction: column; align-items: flex-start; } }
`;

function page(version, url) {
  const name = version?.versionName ? ` ${escapeHtml(version.versionName)}` : '';
  const sha = version?.sha256
    ? `<div class="card"><p class="muted">SHA-256 of the file</p><code>${escapeHtml(version.sha256)}</code></div>`
    : '';
  const qr = qrSvg(url);
  const scan = qr
    ? `<div class="card qr">${qr}<p class="muted">On a computer? Scan this with the phone's camera to open this page there.</p></div>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#171717">
<title>Android app</title>
<link rel="icon" type="image/png" sizes="32x32" href="/assets/letichat-32.png">
<style>${STYLE}</style></head>
<body>
<main>
<a class="back" href="/c/new">&larr; Back to the chats</a>
<h1><img src="/assets/letichat-mark.svg" alt=""> Android app${name}</h1>
<p class="muted">For Android phones and tablets.</p>
<a class="get" href="/download/android/${APK}" download>Download ${APK}</a>
<p>Open the file on the phone and allow the install when Android asks. Later updates arrive in the app by themselves.</p>
${sha}
${scan}
</main>
</body>
</html>
`;
}

const router = express.Router();

router.use((req, res, next) => {
  if (!apkDir()) {
    return res.status(404).end();
  }
  next();
});

router.get('/', (req, res) => {
  const dir = apkDir();
  if (!androidAppAvailable()) {
    return res.status(404).end();
  }
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(page(readVersion(dir), pageUrl(req)));
});

router.get(`/${APK}`, (req, res, next) => {
  res.set('Cache-Control', 'no-cache');
  res.attachment(APK);
  res.set('Content-Type', 'application/vnd.android.package-archive');
  res.sendFile(APK, { root: apkDir(), dotfiles: 'deny' }, (err) => {
    if (err && !res.headersSent) {
      res.status(404).end();
    } else if (err) {
      next(err);
    }
  });
});

router.get(`/${VERSION}`, (req, res, next) => {
  res.set('Cache-Control', 'no-cache');
  res.type('json');
  res.sendFile(VERSION, { root: apkDir(), dotfiles: 'deny' }, (err) => {
    if (err && !res.headersSent) {
      res.status(404).end();
    } else if (err) {
      next(err);
    }
  });
});

router.use((req, res) => res.status(404).end());

/**
 * `/.well-known/assetlinks.json` from beside the APK, so Android verifies the app's chat links
 * and opens them in the app. The release script writes it from the signing certificate.
 */
function assetLinks(req, res) {
  const dir = apkDir();
  if (!dir) {
    return res.status(404).end();
  }
  res.set('Cache-Control', 'no-cache');
  res.type('json');
  res.sendFile(LINKS, { root: dir, dotfiles: 'deny' }, (err) => {
    if (err && !res.headersSent) {
      res.status(404).end();
    }
  });
}

module.exports = router;
module.exports.androidAppAvailable = androidAppAvailable;
module.exports.assetLinks = assetLinks;
