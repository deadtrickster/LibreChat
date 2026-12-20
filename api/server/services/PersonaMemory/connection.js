const fs = require('fs');

/**
 * ArangoDB handle from the shared Social env contract (ARANGO_URL, ARANGO_DB, ARANGO_USER,
 * ARANGO_PASSWORD or ARANGO_PASSWORD_FILE). Swappable via setDb for tests and integration.
 */
let db = null;

function isEnabled() {
  return Boolean(process.env.ARANGO_URL) || db != null;
}

function password() {
  if (process.env.ARANGO_PASSWORD_FILE) {
    return fs.readFileSync(process.env.ARANGO_PASSWORD_FILE, 'utf8').trim();
  }
  return process.env.ARANGO_PASSWORD;
}

function getDb() {
  if (db) {
    return db;
  }
  if (!process.env.ARANGO_URL) {
    return null;
  }
  const { Database } = require('arangojs');
  const user = process.env.ARANGO_USER;
  db = new Database({
    url: process.env.ARANGO_URL,
    databaseName: process.env.ARANGO_DB || 'librechat_social',
    ...(user ? { auth: { username: user, password: password() ?? '' } } : {}),
  });
  return db;
}

function setDb(next) {
  db = next;
}

module.exports = { getDb, setDb, isEnabled };
