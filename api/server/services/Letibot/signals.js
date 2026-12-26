/**
 * The letibot signal watcher: for every account that opened its "waiting on me" list, read the
 * head once a minute, push what is realtime now, keep the rest for the morning digest, and write
 * the digest when it is due. The rules are `signalTick` in `@librechat/api`; this file is storage,
 * scheduling and delivery.
 *
 * Each account's head is reached with that account's own stored key, as every letibot route does.
 */
const mongoose = require('mongoose');
const { logger, runAsSystem } = require('@librechat/data-schemas');
const {
  signalTick,
  digestPushBody,
  fetchLetibotAttention,
  fetchLetibotSessions,
  fetchLetibotRooms,
  readLetibotRoomMessages,
  normalizeSignalPrefs,
  getAppConfigOptionsFromUser,
  EMPTY_SIGNAL_STATE,
} = require('@librechat/api');

const DEFAULT_POLL_MS = 60_000;
/** One account's pass may not hold the next one up: a head that hangs costs its own account. */
const PASS_TIMEOUT_MS = 45_000;
const PHRASE_TIMEOUT_MS = 20_000;
/** The tap target of every letibot push: the app, with the list open. */
const ATTENTION_URL = '/c/new?panel=letibot-attention';

const watchSchema = new mongoose.Schema(
  {
    user: { type: String, required: true },
    endpoint: { type: String, required: true },
    prefs: { type: mongoose.Schema.Types.Mixed, default: null },
    state: { type: mongoose.Schema.Types.Mixed, default: null },
    seenAt: { type: Date, default: Date.now },
  },
  { collection: 'letibot_signal_watches', timestamps: true },
);
watchSchema.index({ user: 1, endpoint: 1 }, { unique: true });

const digestSchema = new mongoose.Schema(
  {
    user: { type: String, required: true, index: true },
    endpoint: { type: String, required: true },
    title: { type: String, default: '' },
    text: { type: String, default: '' },
    plain: { type: String, default: '' },
    counts: { type: mongoose.Schema.Types.Mixed, default: {} },
    /** Waiting, failed, finished, decisions, the rest and room counts, for the card to draw. */
    sections: { type: mongoose.Schema.Types.Mixed, default: null },
    dismissed: { type: Boolean, default: false },
  },
  { collection: 'letibot_digests', timestamps: true },
);

const watchModel = () =>
  mongoose.models.LetibotSignalWatch ?? mongoose.model('LetibotSignalWatch', watchSchema);
const digestModel = () =>
  mongoose.models.LetibotDigest ?? mongoose.model('LetibotDigest', digestSchema);

/** Follow this account's head from now on; the first pass only learns where things stand. */
async function follow(userId, endpoint) {
  await watchModel().updateOne(
    { user: String(userId), endpoint },
    { $set: { seenAt: new Date() }, $setOnInsert: { prefs: null, state: null } },
    { upsert: true },
  );
}

async function getPrefs(userId, endpoint) {
  const row = await watchModel()
    .findOne({ user: String(userId), endpoint }, 'prefs')
    .lean();
  return normalizeSignalPrefs(row?.prefs ?? null);
}

async function setPrefs(userId, endpoint, patch) {
  const current = await getPrefs(userId, endpoint);
  const next = normalizeSignalPrefs(patch, current);
  await watchModel().updateOne(
    { user: String(userId), endpoint },
    { $set: { prefs: next, seenAt: new Date() }, $setOnInsert: { state: null } },
    { upsert: true },
  );
  return next;
}

function digestRow(row) {
  if (!row) {
    return null;
  }
  return {
    id: String(row._id),
    title: row.title,
    text: row.text,
    counts: row.counts ?? {},
    sections: row.sections ?? null,
    created: new Date(row.createdAt ?? Date.now()).getTime(),
  };
}

/** The newest digest not dismissed: what the list pins at its top. */
async function latestDigest(userId, endpoint) {
  const row = await digestModel()
    .findOne({ user: String(userId), endpoint, dismissed: false })
    .sort({ createdAt: -1 })
    .lean();
  return digestRow(row);
}

async function dismissDigest(userId, endpoint, id) {
  if (!mongoose.isValidObjectId(id)) {
    return false;
  }
  const row = await digestModel()
    .findOne({ _id: id, user: String(userId), endpoint })
    .lean();
  if (!row) {
    return false;
  }
  /* Unpinning a digest unpins the older ones under it too: they say less and are older. */
  await digestModel().updateMany(
    { user: String(userId), endpoint, createdAt: { $lte: row.createdAt } },
    { $set: { dismissed: true } },
  );
  return true;
}

/**
 * One optional model call that turns the digest's markdown into a short note. Off unless
 * `LETIBOT_DIGEST_PHRASE_URL` names an OpenAI-compatible base; any failure keeps the plain digest.
 */
async function phrase(text, { fetchImpl = fetch, env = process.env } = {}) {
  const base = String(env.LETIBOT_DIGEST_PHRASE_URL ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) {
    return null;
  }
  try {
    const response = await fetchImpl(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(env.LETIBOT_DIGEST_PHRASE_KEY
          ? { authorization: `Bearer ${env.LETIBOT_DIGEST_PHRASE_KEY}` }
          : {}),
      },
      body: JSON.stringify({
        model: env.LETIBOT_DIGEST_PHRASE_MODEL || 'qwen4',
        temperature: 0.2,
        max_tokens: 600,
        messages: [
          {
            role: 'system',
            content:
              'Rewrite this morning digest as a short note for its reader. Keep every item and every number. Add nothing that is not in it. Markdown, no preamble.',
          },
          { role: 'user', content: text },
        ],
      }),
      signal: AbortSignal.timeout(PHRASE_TIMEOUT_MS),
    });
    if (!response.ok) {
      return null;
    }
    const data = await response.json();
    const said = data?.choices?.[0]?.message?.content;
    return typeof said === 'string' && said.trim() !== '' ? said.trim() : null;
  } catch (error) {
    logger.warn('[letibot] digest phrasing failed, keeping the plain digest', error?.message);
    return null;
  }
}

/** The head as the pass reads it, through this account's own key. */
function headFor({ appConfig, userId, endpoint, deps }) {
  const request = { appConfig, userId, endpoint };
  return {
    attention: () => fetchLetibotAttention(deps, request),
    sessions: async () => {
      const result = await fetchLetibotSessions(deps, request);
      return result.ok ? result.sessions : null;
    },
    rooms: async () => {
      const result = await fetchLetibotRooms(deps, request);
      return result.ok ? result.rooms : null;
    },
    read: async (room, since) => {
      const result = await readLetibotRoomMessages(deps, {
        ...request,
        room,
        since,
        last: 200,
      });
      return result.ok ? result.messages : null;
    },
  };
}

/**
 * One pass for one account. Returns the digest written, if one was due (or forced), so the
 * "send one now" route can answer with it.
 */
async function runWatch(
  row,
  { deps, push, loadAppConfig, getUser, forceDigest = false, now = Date.now() },
) {
  const user = await getUser(row.user);
  if (!user) {
    return null;
  }
  const appConfig = await loadAppConfig(getAppConfigOptionsFromUser(user));
  const prefs = normalizeSignalPrefs(row.prefs ?? null);
  const userId = String(row.user);
  const result = await signalTick({
    state: { ...EMPTY_SIGNAL_STATE, ...(row.state ?? {}) },
    prefs,
    nowMs: now,
    forceDigest,
    head: headFor({ appConfig, userId, endpoint: row.endpoint, deps }),
    push: (notice) =>
      push(userId, {
        kind: 'signal',
        title: notice.title,
        body: notice.body,
        tag: notice.tag,
        url: ATTENTION_URL,
      }).then(() => undefined),
  });
  await watchModel().updateOne(
    { user: userId, endpoint: row.endpoint },
    { $set: { state: result.state } },
  );
  if (result.digest == null) {
    return null;
  }
  const phrased = await phrase(result.digest.text);
  const saved = await digestModel().create({
    user: userId,
    endpoint: row.endpoint,
    title: result.digest.title,
    text: phrased ?? result.digest.text,
    plain: result.digest.text,
    counts: result.digest.counts,
    sections: {
      waiting: result.digest.waiting,
      failed: result.digest.failed,
      done: result.digest.done,
      decisions: result.digest.decisions,
      also: result.digest.also,
      messages: result.digest.messages,
    },
  });
  await push(userId, {
    kind: 'digest',
    title: result.digest.title,
    body: digestPushBody(result.digest),
    tag: `digest:${row.endpoint}`,
    url: ATTENTION_URL,
  });
  return digestRow(saved.toObject());
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('the pass took too long')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

let timer = null;
let running = false;

/** Every watched account, one after another; one failing account never stops the others. */
async function runAll(options) {
  if (running) {
    return;
  }
  running = true;
  try {
    const rows = await watchModel().find({}).lean();
    for (const row of rows) {
      try {
        await withTimeout(runWatch(row, options), PASS_TIMEOUT_MS);
      } catch (error) {
        logger.warn('[letibot] signal pass failed', {
          endpoint: row.endpoint,
          why: error?.message,
        });
      }
    }
  } finally {
    running = false;
  }
}

/** Start the watcher once per process. `LETIBOT_SIGNALS=off` keeps it stopped. */
function startLetibotSignals({ deps, push, loadAppConfig, getUser, env = process.env } = {}) {
  if (timer != null || String(env.LETIBOT_SIGNALS ?? '').toLowerCase() === 'off') {
    return null;
  }
  const every =
    Number(env.LETIBOT_SIGNALS_POLL_MS) > 0 ? Number(env.LETIBOT_SIGNALS_POLL_MS) : DEFAULT_POLL_MS;
  const options = { deps, push, loadAppConfig, getUser };
  timer = setInterval(() => {
    runAsSystem(() => runAll(options)).catch((error) =>
      logger.warn('[letibot] signal watcher failed', error?.message),
    );
  }, every);
  timer.unref?.();
  return timer;
}

function stopLetibotSignals() {
  if (timer != null) {
    clearInterval(timer);
    timer = null;
  }
}

module.exports = {
  ATTENTION_URL,
  follow,
  getPrefs,
  setPrefs,
  latestDigest,
  dismissDigest,
  phrase,
  runWatch,
  runAll,
  startLetibotSignals,
  stopLetibotSignals,
  watchModel,
  digestModel,
};
