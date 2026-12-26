/**
 * Family roles and guardianship. Mongo `assistant_family` holds one record per person whose
 * family settings were set: guardians, age band, safety level, allowed hours, daily budget.
 * An ADMIN sets guardians and age bands; a guardian sets the kid's safety and hours.
 * With the social graph on, each guardianship is mirrored as a `guardian_of` edge for AQL.
 */
const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');
const { LEVELS, DEFAULT_LEVEL, cleanOverrides, effectiveSafety } = require('./safety');

const COLLECTION = 'assistant_family';
const AGE_BANDS = ['child5', 'child8', 'teen', 'adult'];
const KID_BANDS = new Set(['child5', 'child8', 'teen']);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

class FamilyError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const schema = new mongoose.Schema(
  {
    user: { type: String, required: true, unique: true },
    guardians: { type: [String], default: [] },
    ageBand: { type: String, default: null },
    safety: {
      level: { type: String, default: DEFAULT_LEVEL },
      overrides: { type: mongoose.Schema.Types.Mixed, default: {} },
      setBy: { type: String, default: null },
    },
    allowedHours: { type: mongoose.Schema.Types.Mixed, default: null },
    dailyBudget: { type: Number, default: null },
  },
  { collection: COLLECTION, timestamps: true, minimize: false },
);
schema.index({ guardians: 1 });

const model = () => mongoose.models.AssistantFamily ?? mongoose.model('AssistantFamily', schema);

const kidRoles = () =>
  String(process.env.ASSISTANT_KID_ROLES ?? 'USER')
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);

const idOf = (user) => String(user?.id ?? user?._id ?? user ?? '');

async function recordOf(userId) {
  return model()
    .findOne({ user: String(userId) })
    .lean();
}

async function findUser(userId) {
  const User = mongoose.models.User;
  if (!User || !mongoose.isValidObjectId(String(userId))) {
    return null;
  }
  return User.findById(String(userId), 'name username role').lean();
}

/**
 * 'admin', 'adult' or 'kid'. An age band set by an ADMIN wins over the role, so a USER account
 * can be marked adult and an ADULT account cannot hide a child band.
 */
function roleFrom(user, record) {
  if (record?.ageBand && KID_BANDS.has(record.ageBand)) {
    return 'kid';
  }
  if (user?.role === 'ADMIN') {
    return 'admin';
  }
  if (record?.ageBand === 'adult') {
    return 'adult';
  }
  return kidRoles().includes(user?.role) ? 'kid' : 'adult';
}

async function familyRole(user) {
  const record = await recordOf(idOf(user));
  return roleFrom(user, record);
}

async function isKid(user) {
  return (await familyRole(user)) === 'kid';
}

async function isGuardianOf(guardianId, kidId) {
  if (!guardianId || !kidId) {
    return false;
  }
  const record = await recordOf(kidId);
  return Boolean(record?.guardians?.includes(String(guardianId)));
}

async function assertGuardian(guardianId, kidId) {
  if (!(await isGuardianOf(guardianId, kidId))) {
    throw new FamilyError(403, 'Only a guardian may do this');
  }
}

async function kidsOf(guardianId) {
  const rows = await model()
    .find({ guardians: String(guardianId) })
    .lean();
  return rows.map((row) => row.user);
}

async function guardiansOf(kidId) {
  return (await recordOf(kidId))?.guardians ?? [];
}

async function mirrorEdges(kidId, guardians) {
  let Social;
  try {
    Social = require('~/server/services/Social');
  } catch {
    return;
  }
  if (!Social.isEnabled?.()) {
    return;
  }
  try {
    await Social.ensureSchema();
    await Social.ensureCollection('guardian_of', {
      edge: true,
      indexes: [{ fields: ['_from', '_to'], unique: true }],
    });
    const db = await Social.getDb();
    await db.query({
      query: `FOR e IN guardian_of FILTER e._to == @to REMOVE e IN guardian_of`,
      bindVars: { to: `users/${kidId}` },
    });
    for (const g of guardians) {
      await db.query({
        query: `UPSERT { _key: @k } INSERT { _key: @k } UPDATE {} IN users`,
        bindVars: { k: g },
      });
      await db.query({
        query: `UPSERT { _key: @k } INSERT { _key: @k } UPDATE {} IN users`,
        bindVars: { k: kidId },
      });
      await db.collection('guardian_of').save({
        _from: `users/${g}`,
        _to: `users/${kidId}`,
        at: new Date().toISOString(),
      });
    }
  } catch (error) {
    logger.warn('[assistant] guardian_of mirror failed', error?.message);
  }
}

/** ADMIN only: who guards a kid, and the kid's age band. */
async function setGuardianship(actor, kidId, { guardians, ageBand } = {}) {
  if (actor?.role !== 'ADMIN') {
    throw new FamilyError(403, 'Only an admin sets guardians');
  }
  const kid = await findUser(kidId);
  if (!kid) {
    throw new FamilyError(404, 'User not found');
  }
  const patch = {};
  if (guardians !== undefined) {
    if (!Array.isArray(guardians) || guardians.length > 10) {
      throw new FamilyError(400, 'guardians must be a list of user ids');
    }
    const ids = [...new Set(guardians.map(String))];
    for (const id of ids) {
      if (id === String(kidId) || !(await findUser(id))) {
        throw new FamilyError(400, `guardian ${id} is not another user`);
      }
    }
    patch.guardians = ids;
  }
  if (ageBand !== undefined) {
    if (ageBand !== null && !AGE_BANDS.includes(ageBand)) {
      throw new FamilyError(400, `ageBand must be one of ${AGE_BANDS.join(', ')}`);
    }
    patch.ageBand = ageBand;
  }
  const row = await model()
    .findOneAndUpdate({ user: String(kidId) }, { $set: patch }, { upsert: true, new: true })
    .lean();
  if (patch.guardians) {
    await mirrorEdges(String(kidId), patch.guardians);
  }
  return row;
}

function cleanHours(hours) {
  if (hours === null) {
    return null;
  }
  if (!Array.isArray(hours) || hours.length > 14) {
    throw new FamilyError(400, 'allowedHours must be a list of {days, from, to}');
  }
  return hours.map((h) => {
    const days = Array.isArray(h?.days)
      ? h.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      : [];
    if (!days.length || !HHMM.test(h?.from ?? '') || !HHMM.test(h?.to ?? '')) {
      throw new FamilyError(400, 'allowedHours entries need days (0-6), from and to as HH:MM');
    }
    return { days, from: h.from, to: h.to };
  });
}

/** A guardian sets a kid's safety level, overrides, allowed hours and daily budget. */
async function setKidSettings(actor, kidId, { level, overrides, allowedHours, dailyBudget } = {}) {
  await assertGuardian(idOf(actor), kidId);
  const set = {};
  if (level !== undefined) {
    if (!LEVELS.includes(level)) {
      throw new FamilyError(400, `level must be one of ${LEVELS.join(', ')}`);
    }
    set['safety.level'] = level;
  }
  if (overrides !== undefined) {
    try {
      set['safety.overrides'] = cleanOverrides(overrides);
    } catch (error) {
      throw new FamilyError(error.status ?? 400, error.message);
    }
  }
  if (allowedHours !== undefined) {
    set.allowedHours = cleanHours(allowedHours);
  }
  if (dailyBudget !== undefined) {
    if (
      dailyBudget !== null &&
      (!Number.isInteger(dailyBudget) || dailyBudget < 0 || dailyBudget > 10000)
    ) {
      throw new FamilyError(400, 'dailyBudget must be a whole number of requests');
    }
    set.dailyBudget = dailyBudget;
  }
  set['safety.setBy'] = idOf(actor);
  return model()
    .findOneAndUpdate({ user: String(kidId) }, { $set: set }, { new: true })
    .lean();
}

/** What a kid's assistant may do right now: the effective safety table row. */
async function safetyFor(userId) {
  const record = await recordOf(userId);
  return effectiveSafety(record?.safety, { kid: true });
}

/** Whether a kid is inside the allowed hours at an instant, in the kid's zone. */
function withinHours(allowedHours, ms, tz) {
  if (!Array.isArray(allowedHours) || allowedHours.length === 0) {
    return true;
  }
  const { wallAt } = require('./zoned');
  const w = wallAt(ms, tz);
  const now = w.h * 60 + w.mi;
  const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
  return allowedHours.some(
    (h) => h.days.includes(w.dow) && now >= minutes(h.from) && now < minutes(h.to),
  );
}

/** The family view one person may see: own role, own level (kid), and the kids they guard. */
async function familyView(user) {
  const userId = idOf(user);
  const record = await recordOf(userId);
  const role = roleFrom(user, record);
  const view = { role, userId, guardians: record?.guardians ?? [], kids: [] };
  if (role === 'kid') {
    view.safety = {
      ...effectiveSafety(record?.safety, { kid: true }),
      setBy: record?.safety?.setBy ?? null,
    };
    view.allowedHours = record?.allowedHours ?? null;
    view.supervised = (record?.guardians ?? []).length > 0;
  }
  for (const kidId of await kidsOf(userId)) {
    const kid = await findUser(kidId);
    const kidRecord = await recordOf(kidId);
    const kidProfile = await mongoose.models.AssistantProfile?.findOne(
      { user: kidId },
      'name',
    ).lean();
    view.kids.push({
      userId: kidId,
      name: kid?.name ?? kid?.username ?? kidId,
      assistantName: kidProfile?.name ?? null,
      ageBand: kidRecord?.ageBand ?? null,
      safety: {
        level: effectiveSafety(kidRecord?.safety).level,
        overrides: kidRecord?.safety?.overrides ?? {},
      },
      effective: effectiveSafety(kidRecord?.safety, { kid: true }),
      allowedHours: kidRecord?.allowedHours ?? null,
      dailyBudget: kidRecord?.dailyBudget ?? null,
    });
  }
  return view;
}

module.exports = {
  COLLECTION,
  AGE_BANDS,
  FamilyError,
  model,
  recordOf,
  findUser,
  roleFrom,
  familyRole,
  isKid,
  isGuardianOf,
  assertGuardian,
  kidsOf,
  guardiansOf,
  setGuardianship,
  setKidSettings,
  safetyFor,
  withinHours,
  familyView,
};
