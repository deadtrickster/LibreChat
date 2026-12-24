import { pick } from '../spatialNav';
import { plainParagraphs, recentTopics, sortReminders, nextReminder } from '../format';
import { absoluteUri, clock, pollToken } from '../deviceLogin';
import { fmt, pickLang, TABLES } from '../strings';
import { parseTalkEvent } from '../api';
import type { Reminder, TvMessage } from '../api';

const box = (left: number, top: number, w = 100, h = 50) => ({
  left,
  top,
  right: left + w,
  bottom: top + h,
});

describe('spatial navigation', () => {
  const from = box(100, 100);
  it('follows the row before a diagonal', () => {
    const boxes = [box(300, 400), box(260, 100), box(500, 100)];
    expect(pick(from, boxes, 'right')).toBe(1);
  });
  it('goes down to the control below, not the nearest corner', () => {
    const boxes = [box(400, 170), box(100, 300), box(140, 200)];
    expect(pick(from, boxes, 'down')).toBe(2);
  });
  it('returns -1 at an edge and never wraps', () => {
    expect(pick(from, [box(300, 100)], 'left')).toBe(-1);
    expect(pick(from, [box(100, 300)], 'up')).toBe(-1);
  });
});

describe('answers as plain text', () => {
  it('drops links, pictures and markup', () => {
    expect(
      plainParagraphs(
        '# Title\n\nSee [the map](https://x.test) ![a cat](https://x.test/c.png)\n\n- **one**\n- two',
      ),
    ).toEqual(['Title', 'See the map a cat', '• one\n• two']);
  });
});

describe('recent topics', () => {
  const msg = (
    id: string,
    user: boolean,
    at: string,
    text: string,
    ctx?: { id: string; label?: string; singleShot?: boolean },
  ): TvMessage => ({
    messageId: id,
    isCreatedByUser: user,
    createdAt: at,
    text,
    metadata: ctx ? { assistant: { context: ctx } } : { assistant: {} },
  });
  it('groups by context id, newest first, single shots left out', () => {
    const list = recentTopics([
      msg('1', true, '2026-12-24T10:00:00Z', 'why is the sky blue', {
        id: 'a',
        label: 'why is the sky blue',
      }),
      msg('2', false, '2026-12-24T10:00:05Z', 'Scattering.'),
      msg('3', true, '2026-12-24T11:00:00Z', 'remind me at 5', { id: 'x', singleShot: true }),
      msg('4', false, '2026-12-24T11:00:02Z', 'Set for 17:00.', { id: 'x', singleShot: true }),
      msg('5', true, '2026-12-24T12:00:00Z', 'dinner ideas', { id: 'b', label: 'dinner ideas' }),
      msg('6', false, '2026-12-24T12:00:04Z', 'Fried rice.'),
    ]);
    expect(list.map((t) => t.id)).toEqual(['b', 'a']);
    expect(list[0].turn).toEqual({
      transcript: 'dinner ideas',
      answer: 'Fried rice.',
      tier: null,
      actions: [],
    });
  });
});

describe('reminders', () => {
  const r = (id: string, state: string, at: string | null): Reminder => ({
    id,
    text: id,
    kind: 'reminder',
    recurring: false,
    nextFireAt: at,
    state,
  });
  it('puts ringing first, drops finished ones, picks the next upcoming', () => {
    const list = [
      r('late', 'scheduled', '2026-12-24T20:00:00Z'),
      r('done', 'done', '2026-12-24T09:00:00Z'),
      r('ring', 'firing', '2026-12-24T10:00:00Z'),
      r('soon', 'scheduled', '2026-12-24T18:00:00Z'),
    ];
    expect(sortReminders(list).map((x) => x.id)).toEqual(['ring', 'soon', 'late']);
    expect(nextReminder(list)?.id).toBe('soon');
  });
});

describe('device sign-in', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });
  const answer = (status: number, body: unknown) => {
    global.fetch = jest
      .fn()
      .mockResolvedValue({ status, json: () => Promise.resolve(body) }) as never;
  };
  it('maps the RFC 8628 errors', async () => {
    answer(400, { error: 'authorization_pending' });
    await expect(pollToken('d')).resolves.toEqual({ status: 'pending' });
    answer(400, { error: 'slow_down', interval: 10 });
    await expect(pollToken('d')).resolves.toEqual({ status: 'slow_down', interval: 10 });
    answer(400, { error: 'expired_token' });
    await expect(pollToken('d')).resolves.toEqual({ status: 'expired' });
    answer(400, { error: 'access_denied' });
    await expect(pollToken('d')).resolves.toEqual({ status: 'denied' });
  });
  it('returns the token and the account', async () => {
    answer(200, { token: 't', user: { _id: 'u1', name: 'TV', role: 'USER' } });
    await expect(pollToken('d')).resolves.toEqual({
      status: 'ok',
      token: 't',
      user: { id: 'u1', name: 'TV', role: 'USER' },
    });
  });
  it('makes the address absolute and counts down', () => {
    expect(absoluteUri('/activate', 'https://chat.example/')).toBe('https://chat.example/activate');
    expect(absoluteUri('https://a.example/x', 'https://chat.example')).toBe('https://a.example/x');
    expect(clock(545)).toBe('9:05');
  });
});

describe('strings and events', () => {
  it('has every key in every language', () => {
    const keys = Object.keys(TABLES.en).sort();
    expect(Object.keys(TABLES.ru).sort()).toEqual(keys);
    expect(Object.keys(TABLES.de).sort()).toEqual(keys);
    expect(pickLang('ru-RU')).toBe('ru');
    expect(pickLang('fr')).toBe('en');
    expect(fmt('{n} min', { n: 5 })).toBe('5 min');
  });
  it('parses a talk event block', () => {
    expect(parseTalkEvent('event: delta\ndata: {"text":"hi"}')).toEqual({
      type: 'delta',
      data: { text: 'hi' },
    });
    expect(parseTalkEvent(': ping')).toBeNull();
  });
});
