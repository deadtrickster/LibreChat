const fs = require('fs');

/** Test or integration override; otherwise the Social graph's connection when present. */
let override = null;
let own = null;

function socialDb() {
  try {
    return require('../Social/db');
  } catch (err) {
    if (err?.code !== 'MODULE_NOT_FOUND') {
      throw err;
    }
    return null;
  }
}

function isEnabled() {
  return override != null || Boolean(process.env.ARANGO_URL?.trim());
}

/** Same env contract as Social (ARANGO_URL, ARANGO_DB, ARANGO_USER, ARANGO_PASSWORD[_FILE]). */
function openOwn() {
  const { Database } = require('arangojs');
  const user = process.env.ARANGO_USER?.trim();
  let password = process.env.ARANGO_PASSWORD;
  if (password == null && process.env.ARANGO_PASSWORD_FILE) {
    password = fs.readFileSync(process.env.ARANGO_PASSWORD_FILE, 'utf8').trim();
  }
  return new Database({
    url: process.env.ARANGO_URL.trim(),
    databaseName: process.env.ARANGO_DB?.trim() || 'librechat_social',
    ...(user ? { auth: { username: user, password: password ?? '' } } : {}),
  });
}

async function getDb() {
  if (override) {
    return override;
  }
  if (!process.env.ARANGO_URL?.trim()) {
    throw new Error('ARANGO_URL is not set');
  }
  const social = socialDb();
  if (social) {
    return social.getDb();
  }
  own = own ?? openOwn();
  return own;
}

function setDb(next) {
  override = next;
}

module.exports = { getDb, setDb, isEnabled };
