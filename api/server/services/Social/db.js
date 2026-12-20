/**
 * ArangoDB connection for the social graph. Off unless ARANGO_URL is set.
 * Other services (personas) share it through getDb() and ensureCollection().
 */
const fs = require('fs');
const { Database } = require('arangojs');

const ERR_DUPLICATE_NAME = 1207;
const ERR_DATABASE_NOT_FOUND = 1228;

let dbPromise = null;
const collectionPromises = new Map();

function isEnabled() {
  return Boolean(process.env.ARANGO_URL?.trim());
}

function connectionOptions() {
  const url = process.env.ARANGO_URL.trim();
  const username = process.env.ARANGO_USER?.trim();
  let password = process.env.ARANGO_PASSWORD;
  if (password == null && process.env.ARANGO_PASSWORD_FILE) {
    password = fs.readFileSync(process.env.ARANGO_PASSWORD_FILE, 'utf8').trim();
  }
  const auth = username ? { username, password: password ?? '' } : undefined;
  return { url, auth };
}

function databaseName() {
  return process.env.ARANGO_DB?.trim() || 'librechat_social';
}

async function openDatabase() {
  const { url, auth } = connectionOptions();
  const name = databaseName();
  const db = new Database({ url, databaseName: name, auth });
  try {
    await db.get();
  } catch (error) {
    if (error?.errorNum !== ERR_DATABASE_NOT_FOUND) {
      throw error;
    }
    const system = new Database({ url, auth });
    try {
      await system.createDatabase(name);
    } catch (createError) {
      if (createError?.errorNum !== ERR_DUPLICATE_NAME) {
        throw createError;
      }
    } finally {
      system.close();
    }
  }
  return db;
}

/** The social database, created on first use. Throws when the feature is off. */
function getDb() {
  if (!isEnabled()) {
    return Promise.reject(new Error('ARANGO_URL is not set'));
  }
  if (!dbPromise) {
    dbPromise = openDatabase().catch((error) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

async function createCollection(name, { edge = false, indexes = [] }) {
  const db = await getDb();
  const collection = db.collection(name);
  if (!(await collection.exists())) {
    try {
      if (edge) {
        await db.createEdgeCollection(name);
      } else {
        await db.createCollection(name);
      }
    } catch (error) {
      if (error?.errorNum !== ERR_DUPLICATE_NAME) {
        throw error;
      }
    }
  }
  for (const index of indexes) {
    await collection.ensureIndex({ type: 'persistent', ...index });
  }
  return collection;
}

/**
 * Creates a collection and its persistent indexes if missing; safe to call repeatedly.
 * `indexes` are ensureIndex specs, e.g. `{ fields: ['owner'], unique: false }`.
 */
function ensureCollection(name, options = {}) {
  if (!collectionPromises.has(name)) {
    const promise = createCollection(name, options).catch((error) => {
      collectionPromises.delete(name);
      throw error;
    });
    collectionPromises.set(name, promise);
  }
  return collectionPromises.get(name);
}

/** Forget the cached connection and collections; tests switch databases with it. */
function resetConnection() {
  dbPromise?.then((db) => db.close()).catch(() => {});
  dbPromise = null;
  collectionPromises.clear();
}

module.exports = { isEnabled, getDb, ensureCollection, resetConnection, databaseName };
