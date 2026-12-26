const { wallToInstant, wallAt, parseWall } = require('../zoned');
const { parseRRule, nextOccurrence, occurrences, describeRule, RRuleError } = require('../rrule');
const { normalizeRule, nextOf, describe: say } = require('../reminders');
const { matchTier0 } = require('../grammar');
const { effectiveSafety, siteAllowed, cleanOverrides } = require('../safety');
const { mintActionToken, readActionToken } = require('../actionToken');

const BERLIN = 'Europe/Berlin';
const iso = (ms) => new Date(ms).toISOString();

describe('zoned wall time', () => {
  it('moves a time in the spring DST gap to the first valid minute', () => {
    const { at, shifted } = wallToInstant({ y: 2027, m: 3, d: 28, h: 2, mi: 30 }, BERLIN);
    expect(iso(at)).toBe('2027-03-28T01:00:00.000Z');
    expect(shifted).toBe(true);
  });

  it('takes the first instant of the repeated autumn hour', () => {
    const { at, shifted } = wallToInstant({ y: 2026, m: 10, d: 25, h: 2, mi: 30 }, BERLIN);
    expect(iso(at)).toBe('2026-10-25T00:30:00.000Z');
    expect(shifted).toBe(false);
  });

  it('round-trips an ordinary time', () => {
    const { at } = wallToInstant({ y: 2026, m: 12, d: 24, h: 16, mi: 30 }, BERLIN);
    expect(wallAt(at, BERLIN)).toMatchObject({ y: 2026, m: 12, d: 24, h: 16, mi: 30, dow: 4 });
  });

  it('parses local times and refuses zoned or broken ones', () => {
    expect(parseWall('2026-12-28T15:00')).toEqual({ y: 2026, m: 12, d: 28, h: 15, mi: 0 });
    expect(parseWall('2026-12-28T15:00Z')).toBeNull();
    expect(parseWall('2026-13-01T10:00')).toBeNull();
  });
});

describe('rrule subset', () => {
  it('skips occurrences already past: weekdays at 16:30 asked at 19:05', () => {
    const rule = parseRRule('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
    const asked = wallToInstant({ y: 2026, m: 12, d: 24, h: 19, mi: 5 }, BERLIN).at;
    const next = nextOccurrence(rule, { y: 2026, m: 12, d: 24, h: 16, mi: 30 }, BERLIN, asked);
    expect(iso(next.at)).toBe('2026-12-25T15:30:00.000Z');
  });

  it('keeps the wall time across a DST change', () => {
    const rule = parseRRule('FREQ=DAILY;COUNT=2');
    const all = [...occurrences(rule, { y: 2027, m: 3, d: 27, h: 8, mi: 0 }, BERLIN)];
    expect(all.map((o) => iso(o.at))).toEqual([
      '2027-03-27T07:00:00.000Z',
      '2027-03-28T06:00:00.000Z',
    ]);
  });

  it('handles the last Friday of the month and UNTIL', () => {
    const rule = parseRRule('RRULE:FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20270215T000000Z');
    const all = [...occurrences(rule, { y: 2026, m: 12, d: 1, h: 9, mi: 0 }, BERLIN)];
    expect(all.map((o) => iso(o.at))).toEqual([
      '2026-12-25T08:00:00.000Z',
      '2027-01-29T08:00:00.000Z',
    ]);
  });

  it('refuses what it does not support', () => {
    expect(() => parseRRule('FREQ=YEARLY')).toThrow(RRuleError);
    expect(() => parseRRule('FREQ=DAILY;BYSETPOS=1')).toThrow(RRuleError);
  });

  it('describes a rule in three languages', () => {
    const rule = parseRRule('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
    const start = { y: 2026, m: 12, d: 28, h: 16, mi: 30, dow: 1 };
    expect(describeRule(rule, start, 'en')).toBe('weekdays at 16:30');
    expect(describeRule(rule, start, 'ru')).toBe('по будням в 16:30');
    expect(describeRule(rule, start, 'de')).toBe('werktags um 16:30');
  });
});

describe('reminder rules', () => {
  const now = Date.parse('2026-12-24T18:05:00Z');

  it('fixes a one-shot local time in the creator zone', () => {
    const { rule } = normalizeRule({ at: '2026-12-28T15:00' }, { now, tz: BERLIN });
    expect(rule.tzMode).toBe('fixed');
    expect(iso(rule.at)).toBe('2026-12-28T14:00:00.000Z');
  });

  it('makes a relative time absolute', () => {
    const { rule } = normalizeRule({ inMinutes: 20 }, { now, tz: BERLIN });
    expect(rule.tzMode).toBe('absolute');
    expect(rule.at.getTime()).toBe(now + 20 * 60_000);
  });

  it('floats a recurring rule with its owner', () => {
    const { rule } = normalizeRule(
      { rrule: 'FREQ=DAILY', dtstart: '2026-12-25T08:00' },
      { now, tz: BERLIN },
    );
    expect(rule.tzMode).toBe('floating');
    expect(iso(nextOf(rule, now, BERLIN).at)).toBe('2026-12-25T07:00:00.000Z');
    expect(iso(nextOf(rule, now, 'America/New_York').at)).toBe('2026-12-25T13:00:00.000Z');
  });

  it('says what it understood', () => {
    const { rule } = normalizeRule(
      { rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', dtstart: '2026-12-24T16:30' },
      { now, tz: BERLIN },
    );
    const next = nextOf(rule, now, BERLIN);
    const words = say(
      { rule, nextFireAt: new Date(next.at) },
      { lang: 'en', tz: BERLIN, ownerTz: BERLIN, now },
    );
    expect(words).toBe('weekdays at 16:30, first tomorrow 16:30');
  });

  it('names the zone when it differs from the viewer', () => {
    const { rule } = normalizeRule({ at: '2026-12-28T15:00' }, { now, tz: BERLIN });
    const words = say(
      { rule, nextFireAt: rule.at },
      { lang: 'en', tz: 'Europe/London', ownerTz: BERLIN, now },
    );
    expect(words).toMatch(/15:00 \(Europe\/Berlin\)$/);
  });
});

describe('tier 0 grammar', () => {
  it.each([
    ['Set a timer for 10 minutes', 'timer_set', { seconds: 600 }],
    ['поставь таймер на полчаса', 'timer_set', { seconds: 1800 }],
    ['Stell einen Timer auf fünf Minuten', 'timer_set', { seconds: 300 }],
    ['отмени таймер', 'timer_cancel', {}],
    ['what are my reminders', 'reminder_list', {}],
    ['отложи', 'snooze', { seconds: null }],
    ['erledigt', 'done', {}],
    ['который час', 'time', {}],
    ['10 km in miles', 'convert', { value: 10, from: 'km', to: 'mi', result: 6.21 }],
  ])('%s', (text, intent, args) => {
    expect(matchTier0(text)).toMatchObject({ intent, args });
  });

  it.each([
    'remind me to call mom at 5',
    'set a timer for 10 minutes and remind me to call grandma',
    'what is the capital of France',
  ])('leaves %s to tier 1', (text) => {
    expect(matchTier0(text)).toBeNull();
  });
});

describe('safety levels', () => {
  it('maps each level to its settings', () => {
    expect(effectiveSafety({ level: 'strict' })).toMatchObject({
      safeSearch: 'strict',
      fetchFilter: 'allowlist',
      imageSearch: false,
      notify: 'every_search',
    });
    expect(effectiveSafety({})).toMatchObject({
      level: 'standard',
      safeSearch: 'moderate',
      fetchFilter: 'check',
      notify: 'none',
    });
    expect(effectiveSafety({ level: 'relaxed' })).toMatchObject({
      fetchFilter: 'off',
      safeSearch: 'off',
    });
    expect(effectiveSafety({ level: 'nonsense' }).level).toBe('standard');
  });

  it('applies overrides and checks them', () => {
    const s = effectiveSafety({
      level: 'standard',
      overrides: cleanOverrides({
        notify: 'every_search',
        allowSites: ['example.org'],
        disableTools: ['web_fetch'],
      }),
    });
    expect(s.notify).toBe('every_search');
    expect(s.tools).not.toContain('web_fetch');
    expect(siteAllowed('https://docs.example.org/a', s.allowSites)).toBe(true);
    expect(() => cleanOverrides({ fetchFilter: 'none' })).toThrow();
  });

  it.each(['strict', 'standard', 'relaxed'])('keeps a kid at %s on strict safe search', (level) => {
    const stored = { level, overrides: { safeSearch: 'off' } };
    expect(effectiveSafety(stored, { kid: true }).safeSearch).toBe('strict');
    expect(cleanOverrides({ safeSearch: 'off' })).toEqual({});
  });

  it('matches hosts, not substrings', () => {
    expect(siteAllowed('https://simple.wikipedia.org/wiki/Cat', ['simple.wikipedia.org'])).toBe(
      true,
    );
    expect(siteAllowed('https://simple.wikipedia.org.evil.test/', ['simple.wikipedia.org'])).toBe(
      false,
    );
    expect(siteAllowed('not a url', ['a.b'])).toBe(false);
  });
});

describe('action tokens', () => {
  beforeAll(() => {
    process.env.ASSISTANT_ACTION_SECRET = 'test-secret';
  });

  it('names one occurrence until it expires', () => {
    const token = mintActionToken({ reminderId: 'abc', occurrence: 3, expiresAt: 2000 });
    expect(readActionToken(token, 1000)).toEqual({
      reminderId: 'abc',
      occurrence: 3,
      expiresAt: 2000,
    });
    expect(readActionToken(token, 2001)).toBeNull();
  });

  it('refuses a token with another body', () => {
    const token = mintActionToken({ reminderId: 'abc', occurrence: 3, expiresAt: 2000 });
    const forged = Buffer.from(JSON.stringify({ r: 'xyz', o: 3, e: 2000 })).toString('base64url');
    expect(readActionToken(`${forged}.${token.split('.')[1]}`, 1000)).toBeNull();
  });
});
