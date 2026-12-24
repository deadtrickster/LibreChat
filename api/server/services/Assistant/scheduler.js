/**
 * The wall-clock scheduler: fires reminders with no model in the loop. One api process holds a
 * Mongo lease and wakes every few seconds or at the earliest due reminder. A reminder is claimed
 * (`firing`) before it is sent, so a restart re-sends at most once and the notification tag
 * collapses the copy on the device. Runs only with `ASSISTANT_SCHEDULER=on`.
 */
const os = require('os');
const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');
const R = require('./reminders');
const family = require('./family');
const profiles = require('./profile');
const chat = require('./chat');
const { mintActionToken } = require('./actionToken');

const LEASE_ID = 'reminders';
const LEASE_MS = 30_000;
const RENEW_MS = 10_000;
const TICK_MS = 5_000;
const BATCH = 50;
/** A claim older than this was cut off by a restart and is sent again. */
const STALE_FIRING_MS = 60_000;

const leaseSchema = new mongoose.Schema(
  { _id: String, holder: String, until: Date },
  { collection: 'assistant_scheduler', versionKey: false },
);
const leaseModel = () =>
  mongoose.models.AssistantSchedulerLease ?? mongoose.model('AssistantSchedulerLease', leaseSchema);

/** Other ways to put a reminder in front of a person (the Android Clock mirror goes here). */
const mirrors = new Map();
function registerMirror(name, deliver) {
  mirrors.set(name, deliver);
  return () => mirrors.delete(name);
}

const SNOOZE_TITLE = { en: 'Snooze 10 min', ru: 'Отложить на 10 мин', de: '10 Min. später' };
const DONE_TITLE = { en: 'Done', ru: 'Готово', de: 'Erledigt' };
const FROM = { en: 'from', ru: 'от', de: 'von' };

function createScheduler({
  now = () => Date.now(),
  push = () => require('~/server/services/Push'),
  service,
  holder = `${os.hostname()}:${process.pid}`,
} = {}) {
  let timer = null;
  let stopped = true;
  let leaseUntil = 0;
  let running = false;

  async function holdLease() {
    const t = now();
    if (leaseUntil - t > LEASE_MS - RENEW_MS) {
      return true;
    }
    try {
      const row = await leaseModel()
        .findOneAndUpdate(
          { _id: LEASE_ID, $or: [{ until: { $lt: new Date(t) } }, { holder }] },
          { $set: { holder, until: new Date(t + LEASE_MS) } },
          { upsert: true, new: true },
        )
        .lean();
      leaseUntil = row?.holder === holder ? t + LEASE_MS : 0;
    } catch (error) {
      /* Another process holds it: the upsert hit the unique _id. */
      if (error?.code !== 11000) {
        logger.warn('[assistant] scheduler lease failed', error?.message);
      }
      leaseUntil = 0;
    }
    return leaseUntil > t;
  }

  async function userName(userId) {
    const user = await family.findUser(userId);
    return user?.name || user?.username || '';
  }

  async function deliver(doc, { fireAt, graceUntil }) {
    const profile = (await profiles.ensureProfile(doc.owner)).profile;
    const lang = ['ru', 'de'].includes(profile.lang) ? profile.lang : 'en';
    const from = doc.createdBy !== doc.owner ? await userName(doc.createdBy) : '';
    const body = from ? `${doc.text} (${FROM[lang]} ${from})` : doc.text;
    const results = [];
    const t = now();
    const token = mintActionToken({
      reminderId: doc._id,
      occurrence: doc.occurrence,
      expiresAt: graceUntil,
    });
    if (doc.notify?.push !== false) {
      try {
        const result = await push().notifyUser(doc.owner, {
          kind: 'reminder',
          title: profile.name || (doc.kind === 'timer' ? 'Timer' : 'Reminder'),
          body,
          url: `/c/${profile.conversationId}`,
          tag: `rem:${doc._id}:${doc.occurrence}`,
          conversationId: profile.conversationId,
          ttlSeconds: Math.max(60, Math.round((graceUntil - t) / 1000)),
          actions: [
            { action: 'snooze', title: SNOOZE_TITLE[lang] },
            { action: 'done', title: DONE_TITLE[lang] },
          ],
          actionData: { token, url: '/api/assistant/reminders/action' },
          requireInteraction: true,
          ring: true,
        });
        results.push({ channel: 'push', result: result?.skipped ?? `sent:${result?.sent ?? 0}` });
      } catch (error) {
        results.push({ channel: 'push', result: `error:${error?.message ?? 'unknown'}` });
      }
    }
    try {
      await chat.saveAnswer(profile, {
        text: body,
        extra: {
          via: 'reminder',
          reminder: {
            id: String(doc._id),
            occurrence: doc.occurrence,
            kind: doc.kind,
            text: doc.text,
            from: from || null,
            firedAt: new Date(fireAt).toISOString(),
          },
        },
      });
      results.push({ channel: 'chat', result: 'saved' });
    } catch (error) {
      results.push({ channel: 'chat', result: `error:${error?.message ?? 'unknown'}` });
    }
    for (const [name, mirror] of mirrors) {
      try {
        results.push({ channel: name, result: String((await mirror(doc)) ?? 'ok') });
      } catch (error) {
        results.push({ channel: name, result: `error:${error?.message ?? 'unknown'}` });
      }
    }
    return results.map((r) => ({ ...r, occurrence: doc.occurrence, at: new Date(t) }));
  }

  async function fire(doc) {
    const t = now();
    const fireAt = new Date(doc.state === 'snoozed' ? doc.snoozeUntil : doc.nextFireAt).getTime();
    const tz = await profiles.userTz(doc.owner);
    /* A snooze starts a fresh grace from the time it rings again. */
    const base =
      doc.state === 'snoozed' ? fireAt : new Date(doc.firedAt ?? doc.nextFireAt).getTime();
    const graceUntil =
      doc.state === 'firing' && doc.graceUntil
        ? new Date(doc.graceUntil).getTime()
        : base + R.graceFor(doc, base, tz);
    if (t > graceUntil) {
      await service.advance(doc, { state: 'missed', by: 'scheduler', at: t });
      return 'missed';
    }
    const claimed = await R.model()
      .findOneAndUpdate(
        { _id: doc._id, state: doc.state, occurrence: doc.occurrence, wakeAt: doc.wakeAt },
        {
          $set: {
            state: 'firing',
            wakeAt: new Date(t + STALE_FIRING_MS),
            firedAt: doc.firedAt ?? new Date(t),
            rungAt: new Date(t),
            graceUntil: new Date(graceUntil),
            late: doc.late || t - fireAt > 60_000,
          },
        },
        { new: true },
      )
      .lean();
    if (!claimed) {
      return 'raced';
    }
    const deliveries = await deliver(claimed, { fireAt, graceUntil });
    const escalateMin = claimed.notify?.escalateToGuardianAfterMin;
    const escalateAt =
      escalateMin != null && !claimed.escalatedAt ? t + escalateMin * 60_000 : null;
    await R.model().updateOne(
      { _id: claimed._id, state: 'firing', occurrence: claimed.occurrence },
      {
        $set: {
          state: 'delivered',
          wakeAt: new Date(Math.min(graceUntil, escalateAt ?? Infinity)),
          deliveries: [...(claimed.deliveries ?? []), ...deliveries].slice(-50),
          history: R.pushLog(claimed.history, {
            occurrence: claimed.occurrence,
            state: 'delivered',
            at: new Date(t),
            late: claimed.late,
          }),
        },
      },
    );
    return 'delivered';
  }

  async function tellGuardians(doc, reason) {
    const guardians = await family.guardiansOf(doc.owner);
    const kid = await userName(doc.owner);
    const title =
      reason === 'snooze_limit'
        ? `${kid} snoozed a reminder ${doc.snoozes} times`
        : `${kid} has not answered a reminder`;
    for (const guardian of guardians) {
      await push()
        .notifyUser(guardian, {
          kind: 'reminder',
          title,
          body: doc.text,
          url: '/',
          tag: `rem-guardian:${doc._id}:${doc.occurrence}`,
          ttlSeconds: 3600,
          ring: true,
        })
        .catch((error) => logger.warn('[assistant] guardian push failed', error?.message));
    }
  }

  /** A delivered reminder whose wake time came: tell a guardian, or give it up as missed. */
  async function settle(doc) {
    const t = now();
    const graceUntil = doc.graceUntil ? new Date(doc.graceUntil).getTime() : t;
    const escalateMin = doc.notify?.escalateToGuardianAfterMin;
    const firedAt = doc.firedAt ? new Date(doc.firedAt).getTime() : t;
    if (escalateMin != null && !doc.escalatedAt && t >= firedAt + escalateMin * 60_000) {
      const claimed = await R.model().findOneAndUpdate(
        { _id: doc._id, state: 'delivered', escalatedAt: null, occurrence: doc.occurrence },
        { $set: { escalatedAt: new Date(t), wakeAt: new Date(graceUntil) } },
        { new: true },
      );
      if (claimed) {
        await tellGuardians(doc, 'unanswered');
      }
      return 'escalated';
    }
    if (t >= graceUntil) {
      await service.advance(doc, { state: 'missed', by: 'scheduler', at: t });
      return 'missed';
    }
    await R.model().updateOne(
      { _id: doc._id, state: 'delivered' },
      { $set: { wakeAt: new Date(graceUntil) } },
    );
    return 'waiting';
  }

  /** One pass: everything due now. Returns counts by outcome. */
  async function tick() {
    const t = new Date(now());
    const due = await R.model()
      .find({
        state: { $in: ['scheduled', 'snoozed', 'firing', 'delivered'] },
        wakeAt: { $lte: t },
      })
      .sort({ wakeAt: 1 })
      .limit(BATCH)
      .lean();
    const counts = {};
    for (const doc of due) {
      let outcome;
      try {
        outcome = doc.state === 'delivered' ? await settle(doc) : await fire(doc);
      } catch (error) {
        logger.warn('[assistant] reminder pass failed', error?.message);
        outcome = 'error';
      }
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    }
    return counts;
  }

  async function nextWake() {
    const row = await R.model()
      .findOne({ state: { $in: R.LIVE }, wakeAt: { $ne: null } }, 'wakeAt')
      .sort({ wakeAt: 1 })
      .lean();
    return row?.wakeAt ? new Date(row.wakeAt).getTime() : null;
  }

  async function loop() {
    if (stopped || running) {
      return;
    }
    running = true;
    let delay = TICK_MS;
    try {
      if (await holdLease()) {
        await tick();
        const wake = await nextWake();
        if (wake != null) {
          delay = Math.max(250, Math.min(TICK_MS, wake - now()));
        }
      }
    } catch (error) {
      logger.warn('[assistant] scheduler pass failed', error?.message);
    } finally {
      running = false;
      if (!stopped) {
        timer = setTimeout(loop, delay);
        timer.unref?.();
      }
    }
  }

  function start() {
    if (!stopped) {
      return;
    }
    stopped = false;
    loop();
  }

  async function stop() {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (leaseUntil > now()) {
      await leaseModel()
        .updateOne({ _id: LEASE_ID, holder }, { $set: { until: new Date(0) } })
        .catch(() => {});
      leaseUntil = 0;
    }
  }

  return { start, stop, tick, fire, settle, holdLease, tellGuardians, deliver };
}

const enabled = () => String(process.env.ASSISTANT_SCHEDULER ?? '').toLowerCase() === 'on';

module.exports = { createScheduler, registerMirror, enabled, LEASE_MS, TICK_MS };
