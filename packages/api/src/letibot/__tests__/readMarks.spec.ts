/**
 * The read marks head-api keeps: the URL and body the fork sends
 * to head-api, the user's own key in the header alone, and head-api's own refusals passed through.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps } from '../head';
import { cleanMarks, fetchLetibotReadMarks, postLetibotReadMarks } from '../readMarks';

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

describe('the kept read marks', () => {
  it('reads and acks marks, cleaned of keys that are not marks', async () => {
    head(200, { marks: { host: 4, 'dm:a@b': 2, bad: -1 } });
    expect(await fetchLetibotReadMarks(deps(), request)).toEqual({
      ok: true,
      marks: { host: 4, 'dm:a@b': 2 },
    });
    expect(calledUrl()).toBe(`${HEAD}/rooms/read`);

    fetchImpl.mockReset();
    head(200, { marks: { host: 9 } });
    await postLetibotReadMarks(deps(), { ...request, marks: { host: 9, '': 3, 'x\ny': 1 } });
    expect(JSON.parse(calledInit().body as string)).toEqual({ marks: { host: 9 } });
  });

  it('says an older head keeps none', async () => {
    head(404, {});
    expect(await fetchLetibotReadMarks(deps(), request)).toMatchObject({ code: 'no_read_marks' });
    expect(await postLetibotReadMarks(deps(), { ...request, marks: { host: 1 } })).toMatchObject({
      code: 'no_read_marks',
    });
  });

  it('refuses marks that are not an object', async () => {
    expect(cleanMarks(['host'])).toBeNull();
    expect(await postLetibotReadMarks(deps(), { ...request, marks: 'host:1' })).toMatchObject({
      code: 'marks_required',
    });
  });
});
