/**
 * What people do with reminders: create, list, snooze, finish, cancel. Who may do what is
 * checked here, so the routes, the tier 0 grammar and the tier 1 tools share one set of rules.
 */
const family = require('./family');
const profiles = require('./profile');
const R = require('./reminders');

const idOf = (user) => String(user?.id ?? user?._id ?? user ?? '');
const notFound = () => new R.ReminderError(404, 'Reminder not found', 'not_found');
const forbidden = (message, code = 'forbidden') => new R.ReminderError(403, message, code);

function createReminderService({ now = () => Date.now(), notify = null } = {}) {
  const tell = (...args) => (notify ? notify(...args) : null);

  async function ownerTz(owner) {
    return profiles.userTz(owner);
  }

  async function viewOf(doc, viewer) {
    if (!doc) {
      return null;
    }
    const viewerProfile = viewer ? await profiles.getProfile(viewer) : null;
    return R.view(doc, {
      lang: viewerProfile?.lang ?? 'en',
      tz: viewerProfile?.tz,
      ownerTz: await ownerTz(doc.owner),
      now: now(),
    });
  }

  /**
   * `input`: text, kind, a time (see `normalizeRule`), and `forUserId` for someone else's
   * reminder, which only that person's guardian may set. `ctx`: tz, via, conversationId,
   * messageId, utterance.
   */
  async function create(actor, input = {}, ctx = {}) {
    const actorId = idOf(actor);
    const owner = input.forUserId ? String(input.forUserId) : actorId;
    const forOther = owner !== actorId;
    if (forOther && !(await family.isGuardianOf(actorId, owner))) {
      throw forbidden('Only a guardian may set a reminder for someone else', 'not_guardian');
    }
    const text = R.cleanText(input.text);
    if (!text) {
      throw new R.ReminderError(400, 'A reminder needs text', 'no_text');
    }
    if (forOther) {
      await profiles.ensureProfile(owner);
    }
    const t = now();
    const { rule, shifted } = R.normalizeRule(input, { now: t, tz: ctx.tz });
    const tzOfOwner = await ownerTz(owner);
    if (!rule.rrule && rule.at.getTime() <= t) {
      throw new R.ReminderError(400, 'That time has already passed', 'past');
    }
    const next = R.nextOf(rule, t, tzOfOwner);
    if (!next) {
      throw new R.ReminderError(400, 'That rule has no time left to fire', 'ended');
    }
    const kind = input.kind === 'timer' ? 'timer' : 'reminder';
    let maxSnoozes = null;
    if (forOther) {
      maxSnoozes = Number.isInteger(input.maxSnoozes) ? input.maxSnoozes : R.DEFAULT_MAX_SNOOZES;
    }
    const doc = await R.model().create({
      owner,
      createdBy: actorId,
      text,
      kind,
      rule,
      nextFireAt: new Date(next.at),
      wakeAt: new Date(next.at),
      occurrence: next.n,
      state: 'scheduled',
      notify: {
        push: true,
        speak: input.speak === true,
        escalateToGuardianAfterMin: forOther
          ? (input.escalateAfterMin ?? R.DEFAULT_ESCALATE_MIN)
          : null,
      },
      policy: {
        ownerMayCancel: forOther ? input.ownerMayCancel === true : true,
        ownerMaySnooze: forOther ? input.ownerMaySnooze !== false : true,
        maxSnoozes,
      },
      source: {
        conversationId: ctx.conversationId ?? null,
        messageId: ctx.messageId ?? null,
        via: ctx.via ?? 'chat',
        utterance: ctx.utterance ? String(ctx.utterance).slice(0, 200) : null,
      },
    });
    const out = await viewOf(doc.toObject(), actorId);
    return { ...out, shifted };
  }

  /** May `actorId` see this owner's reminders: the owner, or one of the owner's guardians. */
  async function canSee(actorId, owner) {
    return actorId === owner || (await family.isGuardianOf(actorId, owner));
  }

  async function list(actor, { owner, include = 'live' } = {}) {
    const actorId = idOf(actor);
    const whose = owner ? String(owner) : actorId;
    if (!(await canSee(actorId, whose))) {
      throw forbidden('Not your reminders');
    }
    const states = include === 'all' ? R.STATES : [...R.LIVE, 'missed'];
    const rows = await R.model()
      .find({ owner: whose, state: { $in: states } })
      .sort({ nextFireAt: 1 })
      .limit(200)
      .lean();
    const mine =
      whose === actorId
        ? await R.model()
            .find({ createdBy: actorId, owner: { $ne: actorId }, state: { $in: states } })
            .sort({ nextFireAt: 1 })
            .limit(100)
            .lean()
        : [];
    const views = async (docs) => Promise.all(docs.map((d) => viewOf(d, actorId)));
    return { reminders: await views(rows), setForOthers: await views(mine) };
  }

  async function load(id) {
    if (!require('mongoose').isValidObjectId(String(id))) {
      throw notFound();
    }
    const doc = await R.model().findById(String(id)).lean();
    if (!doc) {
      throw notFound();
    }
    return doc;
  }

  async function roleOn(actorId, doc) {
    if (actorId === doc.owner) {
      return 'owner';
    }
    if (actorId === doc.createdBy || (await family.isGuardianOf(actorId, doc.owner))) {
      return 'guardian';
    }
    return null;
  }

  /** Moves a reminder past its current occurrence: the next one, or finished. */
  async function advance(doc, { state, by, at = now() }) {
    const history = R.pushLog(doc.history, {
      occurrence: doc.occurrence,
      state,
      at: new Date(at),
      by,
    });
    const fromTime = Math.max(at, doc.nextFireAt ? new Date(doc.nextFireAt).getTime() : 0);
    const next = doc.rule.rrule ? R.nextOf(doc.rule, fromTime, await ownerTz(doc.owner)) : null;
    const set = next
      ? {
          state: 'scheduled',
          nextFireAt: new Date(next.at),
          wakeAt: new Date(next.at),
          occurrence: next.n,
          snoozes: 0,
          snoozeUntil: null,
          firedAt: null,
          rungAt: null,
          graceUntil: null,
          escalatedAt: null,
          late: false,
          history,
        }
      : {
          state: ['cancelled', 'missed'].includes(state) ? state : 'done',
          wakeAt: null,
          snoozeUntil: null,
          history,
        };
    return R.model()
      .findOneAndUpdate(
        { _id: doc._id, occurrence: doc.occurrence, state: doc.state },
        { $set: set },
        { new: true },
      )
      .lean();
  }

  const FIRED = ['firing', 'delivered', 'snoozed'];

  async function snooze(actor, id, { minutes, occurrence } = {}) {
    const actorId = idOf(actor);
    const doc = await load(id);
    const role = await roleOn(actorId, doc);
    if (!role) {
      throw notFound();
    }
    if (!FIRED.includes(doc.state) || (occurrence != null && occurrence !== doc.occurrence)) {
      throw new R.ReminderError(409, 'Nothing to snooze: the reminder has not rung', 'not_ringing');
    }
    if (role === 'owner') {
      if (doc.policy?.ownerMaySnooze === false) {
        throw forbidden('This reminder cannot be snoozed', 'no_snooze');
      }
      const max = doc.policy?.maxSnoozes;
      if (max != null && doc.snoozes >= max) {
        throw forbidden(`Snoozed ${max} times already`, 'snooze_limit');
      }
    }
    const span = Math.min(24 * 60, Math.max(1, Number(minutes) || R.SNOOZE_MS / 60_000)) * 60_000;
    const until = new Date(now() + span);
    const snoozes = doc.snoozes + (role === 'owner' ? 1 : 0);
    const updated = await R.model()
      .findOneAndUpdate(
        { _id: doc._id, state: doc.state, occurrence: doc.occurrence },
        {
          $set: {
            state: 'snoozed',
            snoozeUntil: until,
            wakeAt: until,
            snoozes,
            history: R.pushLog(doc.history, {
              occurrence: doc.occurrence,
              state: 'snoozed',
              at: new Date(now()),
              by: actorId,
            }),
          },
        },
        { new: true },
      )
      .lean();
    if (!updated) {
      throw new R.ReminderError(409, 'The reminder changed meanwhile', 'conflict');
    }
    const max = doc.policy?.maxSnoozes;
    if (role === 'owner' && doc.createdBy !== doc.owner && max != null && snoozes >= max) {
      await tell('snooze_limit', updated);
    }
    return viewOf(updated, actorId);
  }

  async function done(actor, id, { occurrence } = {}) {
    const actorId = idOf(actor);
    const doc = await load(id);
    if (!(await roleOn(actorId, doc))) {
      throw notFound();
    }
    if (!FIRED.includes(doc.state) || (occurrence != null && occurrence !== doc.occurrence)) {
      throw new R.ReminderError(409, 'Nothing to finish: the reminder has not rung', 'not_ringing');
    }
    const updated = await advance(doc, { state: 'acked', by: actorId });
    if (!updated) {
      throw new R.ReminderError(409, 'The reminder changed meanwhile', 'conflict');
    }
    return viewOf(updated, actorId);
  }

  /** `all` ends a recurring reminder; without it only the coming occurrence is skipped. */
  async function cancel(actor, id, { all = true } = {}) {
    const actorId = idOf(actor);
    const doc = await load(id);
    const role = await roleOn(actorId, doc);
    if (!role) {
      throw notFound();
    }
    if (role === 'owner' && doc.createdBy !== doc.owner && doc.policy?.ownerMayCancel !== true) {
      throw forbidden('Only the person who set it can cancel this reminder', 'no_cancel');
    }
    if (!R.LIVE.includes(doc.state)) {
      throw new R.ReminderError(409, 'The reminder is already over', 'over');
    }
    const updated =
      doc.rule.rrule && !all
        ? await advance(doc, { state: 'cancelled', by: actorId })
        : await R.model()
            .findOneAndUpdate(
              { _id: doc._id, state: doc.state },
              {
                $set: {
                  state: 'cancelled',
                  wakeAt: null,
                  history: R.pushLog(doc.history, {
                    occurrence: doc.occurrence,
                    state: 'cancelled',
                    at: new Date(now()),
                    by: actorId,
                  }),
                },
              },
              { new: true },
            )
            .lean();
    if (!updated) {
      throw new R.ReminderError(409, 'The reminder changed meanwhile', 'conflict');
    }
    return viewOf(updated, actorId);
  }

  /** The reminder that rang last for this person within `withinMs`: what "snooze" means. */
  async function lastRung(ownerId, withinMs = 30 * 60_000) {
    return R.model()
      .findOne({
        owner: String(ownerId),
        state: { $in: FIRED },
        rungAt: { $gte: new Date(now() - withinMs) },
      })
      .sort({ rungAt: -1 })
      .lean();
  }

  /** Live reminders whose text matches, for "cancel the piano one". */
  async function findByText(ownerId, query) {
    const words = String(query ?? '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2);
    const rows = await R.model()
      .find({ owner: String(ownerId), state: { $in: R.LIVE } })
      .lean();
    if (!words.length) {
      return rows;
    }
    return rows.filter((r) => words.some((w) => r.text.toLowerCase().includes(w)));
  }

  /** A floating reminder follows its owner into a new zone. */
  async function replanFloating(ownerId) {
    const rows = await R.model()
      .find({
        owner: String(ownerId),
        state: 'scheduled',
        'rule.tzMode': 'floating',
        'rule.rrule': { $ne: null },
      })
      .lean();
    const tz = await ownerTz(ownerId);
    for (const doc of rows) {
      const next = R.nextOf(doc.rule, now(), tz);
      if (next) {
        await R.model().updateOne(
          { _id: doc._id, state: 'scheduled', occurrence: doc.occurrence },
          {
            $set: { nextFireAt: new Date(next.at), wakeAt: new Date(next.at), occurrence: next.n },
          },
        );
      }
    }
    return rows.length;
  }

  return {
    create,
    list,
    load,
    snooze,
    done,
    cancel,
    advance,
    lastRung,
    findByText,
    replanFloating,
    viewOf,
    roleOn,
  };
}

module.exports = { createReminderService };
