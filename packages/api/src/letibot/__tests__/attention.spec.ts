/**
 * The "waiting on me" list: the URL the fork sends
 * to head-api, the user's own key in the header alone, and head-api's own refusals passed through.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps } from '../head';
import { fetchLetibotAttention, parseAttentionItem } from '../attention';

const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';

const appConfig = {
  endpoints: {
    custom: [{ name: ENDPOINT, apiKey: 'server-key', baseURL: HEAD, models: { default: ['x'] } }],
  },
} as unknown as AppConfig;

const fetchImpl = jest.fn();
const getUserKeyValues = jest.fn();
const deps = (): LetibotHeadDeps => ({
  getUserKeyValues,
  fetchImpl: fetchImpl as unknown as typeof fetch,
});
const request = { appConfig, userId: 'u1', endpoint: ENDPOINT };

function head(status: number, body: unknown) {
  fetchImpl.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}
const calledUrl = () => fetchImpl.mock.calls[0][0] as string;
const calledInit = () => fetchImpl.mock.calls[0][1] as RequestInit;

beforeEach(() => {
  fetchImpl.mockReset();
  getUserKeyValues.mockReset();
  getUserKeyValues.mockResolvedValue({ apiKey: USER_TOKEN });
});

describe('GET /v1/attention', () => {
  it('lists the items oldest first with the user key, and keeps a card row whole', async () => {
    head(200, {
      items: [
        {
          kind: 'blocker',
          id: 'blocker:host:9',
          since_ms: 20,
          title: 'a is blocked',
          body: 'q',
          answer: 'room',
          seq: 9,
          room: 'host',
          author: 'a@box',
        },
        {
          kind: 'card',
          id: 'card:q-1',
          since_ms: 10,
          title: 't',
          body: 'b',
          answer: 'card',
          model: 's@box',
          card: { req_id: 'q-1', kind: 'question' },
        },
        { kind: 'nonsense' },
      ],
      errors: [{ source: 'cards', session: 'x@box', why: 'slow' }],
      box: 'box',
      as_of_ms: 99,
    });
    const result = await fetchLetibotAttention(deps(), request);
    expect(calledUrl()).toBe(`${HEAD}/attention`);
    expect((calledInit().headers as Record<string, string>).authorization).toBe(
      `Bearer ${USER_TOKEN}`,
    );
    if (!result.ok) {
      throw new Error('expected ok');
    }
    expect(result.items.map((i) => i.id)).toEqual(['card:q-1', 'blocker:host:9']);
    expect(result.items[0].card).toEqual({ req_id: 'q-1', kind: 'question' });
    expect(result.items[1]).toMatchObject({ seq: 9, room: 'host', author: 'a@box' });
    expect(result.errors).toEqual([{ source: 'cards', session: 'x@box', why: 'slow' }]);
    expect(result.asOfMs).toBe(99);
    expect(JSON.stringify(result)).not.toContain(USER_TOKEN);
  });

  it('names an older head that has no list, and passes the owner refusal through', async () => {
    head(404, { error: { message: 'no route /v1/attention' } });
    expect(await fetchLetibotAttention(deps(), request)).toMatchObject({
      ok: false,
      status: 404,
      code: 'no_attention',
    });
    head(403, { error: { code: 'not_owner', message: 'owner only' } });
    expect(await fetchLetibotAttention(deps(), request)).toMatchObject({
      ok: false,
      status: 403,
      code: 'not_owner',
      message: 'owner only',
    });
  });

  it('drops a row with no kind or id', () => {
    expect(parseAttentionItem({ id: 'x' })).toBeNull();
    expect(parseAttentionItem({ kind: 'board' })).toBeNull();
    expect(parseAttentionItem({ kind: 'board', id: 'a' })).toMatchObject({
      answer: 'none',
      since_ms: 0,
    });
  });
});
