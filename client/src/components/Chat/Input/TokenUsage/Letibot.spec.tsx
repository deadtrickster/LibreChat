import userEvent from '@testing-library/user-event';
import { render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LetibotStatusResponse, TConversation } from 'librechat-data-provider';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockTokenUsage = jest.fn();
const mockLocalCompact = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
      post: (...args: unknown[]) => mockPost(...args),
    },
  };
});

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { compactionEnabled: true, interface: {} } }),
  useGetLangfuseSessionLinkQuery: () => ({ data: undefined }),
}));

jest.mock('~/hooks/Chat/useTokenUsage', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockTokenUsage(...args),
}));

jest.mock('~/hooks/Chat/useCompactConversation', () => ({
  __esModule: true,
  default: () => ({ compact: mockLocalCompact, canCompact: true, isCompacting: false }),
  supportsCompaction: () => true,
}));

import TokenUsage from './index';

jest.mock('~/hooks/Roles/useRoleCan', () => ({
  __esModule: true,
  default: () => true,
  useRoleCapabilities: () => () => true,
}));

const MODEL = 'artifacts@box1';

const status = (over: Partial<LetibotStatusResponse> = {}): LetibotStatusResponse => ({
  model: MODEL,
  llm: 'deepseek-v4.1-flash',
  state: 'idle',
  notice: null,
  mode: '',
  ctx: { resident: 424_000, window: 524_288, cached_pct: 99 },
  turn_id: null,
  priority: { set: 'auto', effective: null },
  ...over,
});

let verbs = [{ verb: 'compact', args: '', about: 'compact the conversation' }];

function renderRing() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const conversation = {
    conversationId: 'c-1',
    endpoint: 'letibot',
    model: MODEL,
  } as unknown as TConversation;
  return render(
    <QueryClientProvider client={client}>
      <TokenUsage index={0} conversation={conversation} isSubmitting={false} />
    </QueryClientProvider>,
  );
}

async function openCard() {
  const user = userEvent.setup();
  await user.click(await screen.findByTestId('token-usage'));
  return { user, card: await screen.findByRole('dialog') };
}

beforeEach(() => {
  verbs = [{ verb: 'compact', args: '', about: 'compact the conversation' }];
  mockTokenUsage.mockReturnValue({ usedTokens: 25_500, maxTokens: 30_400, percent: 84 });
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/api/letibot/status')) {
      return Promise.resolve(status());
    }
    if (url.includes('/api/letibot/verbs')) {
      return Promise.resolve({ verbs });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  mockPost.mockResolvedValue({ verb: 'compact', ok: true, text: 'compacting this conversation' });
});

afterEach(() => jest.clearAllMocks());

test("a letibot chat's ring reads head-api's context, never the chat's own estimate", async () => {
  renderRing();
  const ring = await screen.findByTestId('letibot-context-ring');
  expect(ring).toHaveAttribute('aria-valuenow', '424000');
  expect(ring).toHaveAttribute('aria-valuemax', '524288');
  expect(mockTokenUsage).not.toHaveBeenCalled();
  const { card } = await openCard();
  expect(within(card).getByTestId('letibot-context-figures')).toHaveTextContent(
    '424k / 524k (81%)',
  );
  expect(within(card).getByTestId('letibot-context-cached')).toHaveTextContent('99%');
  expect(card).not.toHaveTextContent('25.5K');
});

test("Compact context runs the session's /compact and never the chat's own compaction", async () => {
  renderRing();
  const { user, card } = await openCard();
  await user.click(await within(card).findByTestId('letibot-compact'));
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/verb'), {
      endpoint: 'letibot',
      model: MODEL,
      line: '/compact',
    }),
  );
  expect(await within(card).findByTestId('letibot-compact-outcome')).toHaveTextContent(
    'compacting this conversation',
  );
  expect(mockLocalCompact).not.toHaveBeenCalled();
});

test('no Compact control when the session offers no /compact', async () => {
  verbs = [{ verb: 'rename', args: 'NAME', about: 'rename' }];
  renderRing();
  const { card } = await openCard();
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/verbs')),
  );
  expect(within(card).queryByTestId('letibot-compact')).toBeNull();
  expect(within(card).queryByRole('button', { name: /compact/i })).toBeNull();
});

test('an unmeasured session shows no ring', async () => {
  mockGet.mockImplementation((url: string) =>
    url.includes('/api/letibot/status')
      ? Promise.resolve(status({ ctx: { resident: 0, window: 0, cached_pct: 0 } }))
      : Promise.reject(new Error(url)),
  );
  renderRing();
  await waitFor(() => expect(mockGet).toHaveBeenCalled());
  expect(screen.queryByTestId('token-usage')).toBeNull();
});
