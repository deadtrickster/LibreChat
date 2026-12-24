const mockShareUrl = jest.fn();
const mockShareFile = jest.fn();
const mockShareJob = jest.fn();
jest.mock('../api', () => ({
  shareUrl: (...a: unknown[]) => mockShareUrl(...a),
  shareFile: (...a: unknown[]) => mockShareFile(...a),
  shareJob: (...a: unknown[]) => mockShareJob(...a),
}));

import { __resetShareQueue, enqueueShare, flushShares, pendingShares } from '../shareQueue';

beforeEach(() => {
  __resetShareQueue();
  jest.clearAllMocks();
});

test('a share made while the library is away stays queued and goes out later as the same job', async () => {
  mockShareUrl.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const id = await enqueueShare({ url: 'https://example.org/a' });
  expect(pendingShares()).toBe(1);

  mockShareUrl.mockResolvedValueOnce({
    job: 'j0123456789abcde',
    status: 'queued',
    summary: 'queued...',
  });
  await flushShares();
  expect(mockShareUrl).toHaveBeenCalledTimes(2);
  expect(mockShareUrl.mock.calls[0]).toEqual(['https://example.org/a', id]);
  expect(mockShareUrl.mock.calls[1]).toEqual(['https://example.org/a', id]);

  mockShareJob.mockResolvedValueOnce({
    job: 'j0123456789abcde',
    status: 'searchable',
    summary: 'parsed, 32 chunks, searchable',
    chunks: 32,
  });
  await flushShares();
  expect(mockShareJob).toHaveBeenCalledWith('j0123456789abcde');
  expect(pendingShares()).toBe(0);
  await flushShares();
  expect(mockShareJob).toHaveBeenCalledTimes(1);
});

test('a 503 keeps it queued, a 400 fails it', async () => {
  mockShareUrl.mockRejectedValueOnce({ response: { status: 503 } });
  await enqueueShare({ url: 'https://example.org/b' });
  expect(pendingShares()).toBe(1);
  mockShareUrl.mockRejectedValueOnce(
    Object.assign(new Error('only http(s) links'), { status: 400 }),
  );
  await flushShares();
  expect(pendingShares()).toBe(0);
});

test('a file goes out with its name and bytes', async () => {
  mockShareFile.mockResolvedValueOnce({
    job: 'j00000000000000f',
    status: 'parsing',
    summary: 'parsing...',
  });
  const file = new File([new Uint8Array([37, 80, 68, 70])], 'paper.pdf', {
    type: 'application/pdf',
  });
  const id = await enqueueShare({ file });
  expect(mockShareFile).toHaveBeenCalledWith(file, 'paper.pdf', id);
  expect(pendingShares()).toBe(1);
});
