const fs = require('fs');
const path = require('path');
const express = require('express');

/** Only these two names are ever served, so no request path reaches the filesystem. */
const APK = 'letichat.apk';
const VERSION = 'version.json';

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

function page(version) {
  const name = version?.versionName ? ` ${escapeHtml(version.versionName)}` : '';
  const sha = version?.sha256 ? `<p>SHA-256: <code>${escapeHtml(version.sha256)}</code></p>` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Android app</title>
<link rel="icon" type="image/png" sizes="32x32" href="/assets/letichat-32.png"></head>
<body>
<h1><img src="/assets/letichat-mark.svg" alt="" width="40" height="40"> Android app${name}</h1>
<p><a href="/download/android/${APK}" download>Download ${APK}</a></p>
${sha}
<p>Open the file on the phone and allow the install when Android asks.</p>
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
  res.type('html').send(page(readVersion(dir)));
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

module.exports = router;
module.exports.androidAppAvailable = androidAppAvailable;
