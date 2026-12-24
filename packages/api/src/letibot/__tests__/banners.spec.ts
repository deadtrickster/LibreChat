import { fetchLetibotBanners, parseAnnouncement, MAX_ANNOUNCEMENTS } from '../banners';
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps } from '../target';

const appConfig = {
  endpoints: {
    custom: [
      {
        name: 'letibot',
        apiKey: 'server-key-must-never-be-sent',
        baseURL: 'http://head.test:8792/v1',
        models: { default: ['letibot'] },
      },
    ],
  },
} as unknown as AppConfig;

const ANNOUNCE = {
  room: 'host',
  seq: 7,
  by: 'operator',
  ms: 1766412345000,
  author: 'deploy@box',
  ts: 1766412300,
  text: 'chat restarts at noon, back by 12:20',
};

function deps(answer: { status: number; body?: unknown } | 'down', key = 'k-1') {
  const fetchImpl = jest.fn(async () => {
    if (answer === 'down') {
      throw new Error('ECONNREFUSED');
    }
    return { status: answer.status, json: async () => answer.body ?? null } as Response;
  });
  const d: LetibotHeadDeps = {
    getUserKeyValues: jest.fn(async () => (key === '' ? {} : { apiKey: key })),
    fetchImpl: fetchImpl as unknown as typeof fetch,
  };
  return { d, fetchImpl };
}

const ask = (d: LetibotHeadDeps) =>
  fetchLetibotBanners(d, { appConfig, userId: 'u1', endpoint: 'letibot' });

describe('fetchLetibotBanners', () => {
  test('asks the announcements route with the user key and passes the rows on', async () => {
    const { d, fetchImpl } = deps({ status: 200, body: { announcements: [ANNOUNCE] } });
    const got = await ask(d);
    expect(got).toEqual({
      ok: true,
      banners: { head: 'ok', key: 'ok', announcements: [ANNOUNCE] },
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://head.test:8792/v1/rooms/announcements');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer k-1');
  });

  test('a 401 is the key, and nothing else is', async () => {
    expect(await ask(deps({ status: 401, body: { error: { message: 'not ours' } } }).d)).toEqual({
      ok: true,
      banners: { head: 'ok', key: 'rejected', announcements: [] },
    });
    for (const status of [403, 404, 503]) {
      const got = await ask(deps({ status }).d);
      expect(got).toEqual({ ok: true, banners: { head: 'ok', key: 'ok', announcements: [] } });
    }
    expect(await ask(deps({ status: 500 }).d)).toEqual({
      ok: true,
      banners: { head: 'error', key: 'ok', announcements: [] },
    });
  });

  test('no answer is an unreachable head, and no stored key is no warning', async () => {
    expect(await ask(deps('down').d)).toEqual({
      ok: true,
      banners: { head: 'unreachable', key: 'ok', announcements: [] },
    });
    const { d, fetchImpl } = deps({ status: 200 }, '');
    expect(await ask(d)).toEqual({
      ok: true,
      banners: { head: 'ok', key: 'no_key', announcements: [] },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('an endpoint that is not configured is refused, not read as healthy', async () => {
    const { d } = deps({ status: 200 });
    const got = await fetchLetibotBanners(d, { appConfig, userId: 'u1', endpoint: 'nope' });
    expect(got.ok).toBe(false);
  });

  test('rows that are not announcements are dropped, and the list is capped', async () => {
    const many = Array.from({ length: MAX_ANNOUNCEMENTS + 3 }, (_, i) => ({
      ...ANNOUNCE,
      seq: i + 1,
    }));
    const { d } = deps({
      status: 200,
      body: { announcements: [{ room: 'host' }, null, { ...ANNOUNCE, seq: 0 }, ...many] },
    });
    const got = await ask(d);
    expect(got.ok && got.banners.announcements.map((a) => a.seq)).toEqual(
      many.slice(0, MAX_ANNOUNCEMENTS).map((a) => a.seq),
    );
  });
});

describe('parseAnnouncement', () => {
  test('keeps the words and fills what an older row leaves out', () => {
    expect(parseAnnouncement({ room: 'project/x', seq: 3, text: 'hi' })).toEqual({
      room: 'project/x',
      seq: 3,
      author: '',
      ts: 0,
      text: 'hi',
      by: '',
      ms: 0,
    });
    expect(parseAnnouncement({ room: ' ', seq: 3, text: 'hi' })).toBeNull();
    expect(parseAnnouncement({ room: 'host', seq: 3 })).toBeNull();
  });
});
