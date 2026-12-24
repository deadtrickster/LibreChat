const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const mockSaved = [];
jest.mock('~/models', () => ({
  saveMessage: async (_ctx, message) => {
    const saved = { createdAt: new Date(1e12 + mockSaved.length * 1000), ...message };
    mockSaved.push(saved);
    return saved;
  },
  getMessages: async (filter) =>
    mockSaved.filter((m) => m.conversationId === filter.conversationId),
  saveConvo: async () => ({}),
}));
jest.mock('~/server/services/Personas', () => ({ isEnabled: () => false }));
jest.mock('~/server/services/Social', () => ({ isEnabled: () => false }));

const R = require('../reminders');
const family = require('../family');
const profiles = require('../profile');
const { createReminderService } = require('../service');
const { createScheduler, registerMirror, enabled } = require('../scheduler');
const { readActionToken } = require('../actionToken');

let mongo;
let clock;
let pushes;
const now = () => clock;
const push = () => ({
  notifyUser: async (userId, input) => {
    pushes.push({ userId, ...input });
    return { sent: 1, removed: 0, failed: 0 };
  },
});

let ids;
async function makeUsers() {
  const User =
    mongoose.models.User ??
    mongoose.model('User', new mongoose.Schema({ name: String, username: String, role: String }));
  const mom = await User.create({ name: 'Alex', username: 'alex', role: 'ADULT' });
  const kid = await User.create({ name: 'Kid', username: 'kid', role: 'USER' });
  const admin = await User.create({ name: 'Admin', username: 'admin', role: 'ADMIN' });
  const other = await User.create({ name: 'Sam', username: 'sam', role: 'ADULT' });
  return {
    mom: String(mom._id),
    kid: String(kid._id),
    admin: { id: String(admin._id), role: 'ADMIN' },
    other: String(other._id),
  };
}

function setup() {
  const notices = [];
  let scheduler;
  const service = createReminderService({
    now,
    notify: async (reason, doc) => {
      notices.push(reason);
      await scheduler.tellGuardians(doc, reason);
    },
  });
  scheduler = createScheduler({ now, push, service, holder: 'test-a' });
  return { service, scheduler, notices };
}

beforeAll(async () => {
  process.env.ASSISTANT_ACTION_SECRET = 'test-secret';
  process.env.ASSISTANT_ENDPOINT = 'Mock';
  process.env.ASSISTANT_MODEL = 'mock-chat';
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await mongoose.connection.db.dropDatabase();
  mockSaved.length = 0;
  pushes = [];
  clock = Date.parse('2026-12-24T18:05:00Z');
  ids = await makeUsers();
  await profiles.ensureProfile(ids.mom, { tz: 'Europe/Berlin' });
  await profiles.ensureProfile(ids.kid, { tz: 'Europe/Berlin' });
  await family.setGuardianship(ids.admin, ids.kid, { guardians: [ids.mom], ageBand: 'child8' });
});

describe('family', () => {
  it('resolves roles and guardianship', async () => {
    expect(await family.familyRole({ id: ids.kid, role: 'USER' })).toBe('kid');
    expect(await family.familyRole({ id: ids.mom, role: 'ADULT' })).toBe('adult');
    expect(await family.familyRole({ id: ids.admin.id, role: 'ADMIN' })).toBe('admin');
    expect(await family.isGuardianOf(ids.mom, ids.kid)).toBe(true);
    expect(await family.isGuardianOf(ids.other, ids.kid)).toBe(false);
  });

  it('lets only an admin set guardians, and only a guardian set the safety level', async () => {
    await expect(
      family.setGuardianship({ id: ids.mom, role: 'ADULT' }, ids.kid, { guardians: [ids.mom] }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      family.setKidSettings({ id: ids.other }, ids.kid, { level: 'strict' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      family.setKidSettings({ id: ids.kid }, ids.kid, { level: 'relaxed' }),
    ).rejects.toMatchObject({ status: 403 });
    await family.setKidSettings({ id: ids.mom }, ids.kid, { level: 'strict' });
    expect((await family.safetyFor(ids.kid)).level).toBe('strict');
  });

  it('shows a kid their level read-only and a guardian their kids', async () => {
    const kidView = await family.familyView({ id: ids.kid, role: 'USER' });
    expect(kidView).toMatchObject({ role: 'kid', supervised: true, safety: { level: 'standard' } });
    const momView = await family.familyView({ id: ids.mom, role: 'ADULT' });
    expect(momView.kids).toEqual([
      expect.objectContaining({ userId: ids.kid, name: 'Kid', ageBand: 'child8' }),
    ]);
  });

  it('checks allowed hours in the kid zone', () => {
    const hours = [{ days: [1, 2, 3, 4, 5], from: '07:00', to: '20:00' }];
    expect(family.withinHours(hours, Date.parse('2026-12-24T18:05:00Z'), 'Europe/Berlin')).toBe(
      true,
    );
    expect(family.withinHours(hours, Date.parse('2026-12-24T19:30:00Z'), 'Europe/Berlin')).toBe(
      false,
    );
    expect(family.withinHours(hours, Date.parse('2026-12-26T10:00:00Z'), 'Europe/Berlin')).toBe(
      false,
    );
  });
});

describe('reminders', () => {
  it('refuses a one-shot time already past', async () => {
    const { service } = setup();
    await expect(
      service.create(
        { id: ids.mom },
        { text: 'x', at: '2026-12-24T10:00' },
        { tz: 'Europe/Berlin' },
      ),
    ).rejects.toMatchObject({ code: 'past' });
  });

  it('lets only a guardian set a reminder for a kid, with the kid limits', async () => {
    const { service } = setup();
    await expect(
      service.create({ id: ids.other }, { text: 'x', inMinutes: 5, forUserId: ids.kid }),
    ).rejects.toMatchObject({ code: 'not_guardian' });
    const r = await service.create(
      { id: ids.mom },
      { text: 'Piano', inMinutes: 5, forUserId: ids.kid },
    );
    expect(r).toMatchObject({
      owner: ids.kid,
      createdBy: ids.mom,
      policy: { ownerMayCancel: false, maxSnoozes: 2 },
    });
    expect(r.notify.escalateToGuardianAfterMin).toBe(15);
    await expect(service.cancel({ id: ids.kid }, r.id)).rejects.toMatchObject({
      code: 'no_cancel',
    });
    const kidList = await service.list({ id: ids.kid });
    expect(kidList.reminders.map((x) => x.text)).toEqual(['Piano']);
    const momList = await service.list({ id: ids.mom });
    expect(momList.setForOthers.map((x) => x.text)).toEqual(['Piano']);
    await expect(service.list({ id: ids.other }, { owner: ids.kid })).rejects.toMatchObject({
      status: 403,
    });
  });

  it('fires within one pass of due, pushes with TTL and actions, and pins it in the chat', async () => {
    const { service, scheduler } = setup();
    const r = await service.create(
      { id: ids.mom },
      { text: 'Tea', kind: 'timer', inMinutes: 10 },
      { tz: 'Europe/Berlin' },
    );
    clock += 9 * 60_000;
    expect(await scheduler.tick()).toEqual({});
    clock += 60_000 + 2_000;
    expect(await scheduler.tick()).toEqual({ delivered: 1 });
    expect(pushes).toHaveLength(1);
    const p = pushes[0];
    expect(p).toMatchObject({
      userId: ids.mom,
      kind: 'reminder',
      body: 'Tea',
      tag: `rem:${r.id}:0`,
      ring: true,
    });
    expect(p.ttlSeconds).toBe(15 * 60 - 2);
    expect(p.actions.map((a) => a.action)).toEqual(['snooze', 'done']);
    expect(readActionToken(p.actionData.token, clock)).toMatchObject({
      reminderId: r.id,
      occurrence: 0,
    });
    const pinned = mockSaved.find((m) => m.metadata?.assistant?.reminder?.id === r.id);
    expect(pinned).toMatchObject({ isCreatedByUser: false, text: 'Tea' });
    expect((await service.list({ id: ids.mom })).reminders[0].state).toBe('delivered');
  });

  it('fires exactly once when two processes race and a restart re-runs the pass', async () => {
    const a = setup();
    const b = createScheduler({ now, push, service: a.service, holder: 'test-b' });
    const r = await a.service.create({ id: ids.mom }, { text: 'Once', inMinutes: 1 });
    clock += 61_000;
    const results = await Promise.all([a.scheduler.tick(), b.tick()]);
    expect(results.map((x) => x.delivered ?? 0).reduce((s, n) => s + n, 0)).toBe(1);
    const restarted = createScheduler({ now, push, service: a.service, holder: 'test-c' });
    await restarted.tick();
    expect(pushes.filter((p) => p.tag === `rem:${r.id}:0`)).toHaveLength(1);
  });

  it('re-sends a claim cut off by a restart once, under the same tag', async () => {
    const { service, scheduler } = setup();
    const r = await service.create({ id: ids.mom }, { text: 'Cut', inMinutes: 1 });
    clock += 61_000;
    await R.model().updateOne(
      { _id: r.id },
      {
        $set: {
          state: 'firing',
          wakeAt: new Date(clock + 60_000),
          graceUntil: new Date(clock + 3600_000),
        },
      },
    );
    clock += 61_000;
    await scheduler.tick();
    expect(pushes.map((p) => p.tag)).toEqual([`rem:${r.id}:0`]);
  });

  it('delivers late inside the grace after two hours offline, and marks missed after it', async () => {
    const { service, scheduler } = setup();
    const late = await service.create({ id: ids.mom }, { text: 'Dentist', inMinutes: 5 });
    const timer = await service.create(
      { id: ids.mom },
      { text: 'Oven', kind: 'timer', inMinutes: 5 },
    );
    clock += 2 * 3600_000;
    await scheduler.tick();
    expect(pushes.map((p) => p.body)).toEqual(['Dentist']);
    expect(pushes[0].ttlSeconds).toBeGreaterThan(20 * 3600);
    const rows = Object.fromEntries((await R.model().find().lean()).map((d) => [String(d._id), d]));
    expect(rows[late.id]).toMatchObject({ state: 'delivered', late: true });
    expect(rows[timer.id].state).toBe('missed');
  });

  it('lets a kid snooze twice, then tells the guardian and refuses more', async () => {
    const { service, scheduler, notices } = setup();
    const r = await service.create(
      { id: ids.mom },
      { text: 'Homework', inMinutes: 1, forUserId: ids.kid },
    );
    clock += 61_000;
    await scheduler.tick();
    await service.snooze({ id: ids.kid }, r.id);
    clock += 10 * 60_000 + 1000;
    await scheduler.tick();
    await service.snooze({ id: ids.kid }, r.id);
    expect(notices).toEqual(['snooze_limit']);
    expect(pushes.filter((p) => p.userId === ids.mom).map((p) => p.title)).toEqual([
      'Kid snoozed a reminder 2 times',
    ]);
    clock += 10 * 60_000 + 1000;
    await scheduler.tick();
    await expect(service.snooze({ id: ids.kid }, r.id)).rejects.toMatchObject({
      code: 'snooze_limit',
    });
    const done = await service.done({ id: ids.kid }, r.id);
    expect(done.state).toBe('done');
    expect(done.history.map((h) => h.state)).toEqual([
      'delivered',
      'snoozed',
      'delivered',
      'snoozed',
      'delivered',
      'acked',
    ]);
  });

  it('pushes the guardian when a kid leaves a parent-set reminder unanswered', async () => {
    const { service, scheduler } = setup();
    await service.create(
      { id: ids.mom },
      { text: 'Feed the cat', inMinutes: 1, forUserId: ids.kid },
    );
    clock += 61_000;
    await scheduler.tick();
    clock += 15 * 60_000;
    expect(await scheduler.tick()).toEqual({ escalated: 1 });
    expect(pushes.filter((p) => p.userId === ids.mom).map((p) => p.title)).toEqual([
      'Kid has not answered a reminder',
    ]);
    clock += 60_000;
    await scheduler.tick();
    expect(pushes.filter((p) => p.userId === ids.mom)).toHaveLength(1);
  });

  it('moves a recurring reminder on after done and after a miss, never piling up', async () => {
    const { service, scheduler } = setup();
    const r = await service.create(
      { id: ids.mom },
      { text: 'Pills', rrule: 'FREQ=DAILY', dtstart: '2026-12-25T08:00' },
      { tz: 'Europe/Berlin' },
    );
    expect(r.nextFireAt.toISOString()).toBe('2026-12-25T07:00:00.000Z');
    clock = Date.parse('2026-12-25T07:00:01Z');
    await scheduler.tick();
    const after = await service.done({ id: ids.mom }, r.id);
    expect(after).toMatchObject({ state: 'scheduled', occurrence: 1 });
    expect(after.nextFireAt.toISOString()).toBe('2026-12-26T07:00:00.000Z');
    clock = Date.parse('2026-12-29T09:00:00Z');
    await scheduler.tick();
    const row = await R.model().findById(r.id).lean();
    expect(row.state).toBe('scheduled');
    expect(row.nextFireAt.toISOString()).toBe('2026-12-30T07:00:00.000Z');
    expect(pushes).toHaveLength(1);
  });

  it('follows its owner into a new zone when floating', async () => {
    const { service } = setup();
    const r = await service.create(
      { id: ids.mom },
      { text: 'Walk', rrule: 'FREQ=DAILY', dtstart: '2026-12-25T08:00' },
      { tz: 'Europe/Berlin' },
    );
    const fixed = await service.create(
      { id: ids.mom },
      { text: 'Call', at: '2026-12-26T15:00' },
      { tz: 'Europe/Berlin' },
    );
    await profiles.ensureProfile(ids.mom, { tz: 'America/New_York' });
    await service.replanFloating(ids.mom);
    const rows = Object.fromEntries((await R.model().find().lean()).map((d) => [String(d._id), d]));
    expect(rows[r.id].nextFireAt.toISOString()).toBe('2026-12-25T13:00:00.000Z');
    expect(rows[fixed.id].nextFireAt.toISOString()).toBe('2026-12-26T14:00:00.000Z');
  });

  it('skips one occurrence or ends a recurring reminder on cancel', async () => {
    const { service } = setup();
    const r = await service.create(
      { id: ids.mom },
      { text: 'Gym', rrule: 'FREQ=WEEKLY;BYDAY=MO,TH', dtstart: '2026-12-28T18:00' },
      { tz: 'Europe/Berlin' },
    );
    const skipped = await service.cancel({ id: ids.mom }, r.id, { all: false });
    expect(skipped).toMatchObject({ state: 'scheduled', occurrence: 1 });
    const ended = await service.cancel({ id: ids.mom }, r.id);
    expect(ended.state).toBe('cancelled');
  });

  it('feeds a registered mirror, the seam the Android Clock mirror uses', async () => {
    const { service, scheduler } = setup();
    const seen = [];
    const off = registerMirror('clock', async (doc) => {
      seen.push(doc.text);
      return 'mirrored';
    });
    await service.create({ id: ids.mom }, { text: 'Mirror me', inMinutes: 1 });
    clock += 61_000;
    await scheduler.tick();
    off();
    expect(seen).toEqual(['Mirror me']);
    const row = await R.model().findOne({ text: 'Mirror me' }).lean();
    expect(row.deliveries.map((d) => d.channel)).toEqual(['push', 'chat', 'clock']);
  });

  it('holds one lease across processes', async () => {
    const { scheduler } = setup();
    const other = createScheduler({ now, push, service: setup().service, holder: 'test-z' });
    expect(await scheduler.holdLease()).toBe(true);
    expect(await other.holdLease()).toBe(false);
    clock += 31_000;
    expect(await other.holdLease()).toBe(true);
  });

  it('stays off unless ASSISTANT_SCHEDULER=on, as on staging stacks', () => {
    delete process.env.ASSISTANT_SCHEDULER;
    expect(enabled()).toBe(false);
    process.env.ASSISTANT_SCHEDULER = 'on';
    expect(enabled()).toBe(true);
    delete process.env.ASSISTANT_SCHEDULER;
  });
});
