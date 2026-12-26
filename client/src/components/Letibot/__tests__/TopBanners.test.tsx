import React from 'react';
import { getDefaultStore } from 'jotai';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  LetibotAnnouncement,
  LetibotBanners as BannersState,
} from '~/data-provider/Letibot/banners';
import { parseBanners } from '~/data-provider/Letibot/banners';
import { announcementText, isLetibotRead, repeatsAnnouncement, topBanners } from '../bannerModel';
import { letibotAnnouncementsAtom, letibotBannersExpandedAtom } from '../state';

const mockEndpoint = jest.fn(() => 'letibot');
const mockBanners = jest.fn<{ data?: BannersState }, [string]>(() => ({}));
const mockDown = jest.fn(() => false);

jest.mock('~/hooks/Letibot/useLetibotEndpoint', () => () => mockEndpoint());
jest.mock('~/components/Letibot/useServerReachable', () => () => mockDown());
jest.mock('~/data-provider/Letibot/banners', () => ({
  ...jest.requireActual('~/data-provider/Letibot/banners'),
  useLetibotBannersQuery: (endpoint: string) => mockBanners(endpoint),
}));
jest.mock('~/data-provider', () => ({ useGetEndpointsQuery: () => ({ data: {} }) }));
jest.mock('~/components/Input/SetKeyDialog', () => ({
  SetKeyDialog: ({ endpoint }: { endpoint: string }) => (
    <div data-testid="set-key-dialog">{endpoint}</div>
  ),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, options?: Record<string, unknown>) => {
      const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
      const plural =
        typeof options?.count === 'number'
          ? english[`${key}_${options.count === 1 ? 'one' : 'other'}`]
          : undefined;
      const template = plural ?? english[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
        String(options?.[name] ?? ''),
      );
    },
  }),
}));

import LetibotBanners, { LetibotAnnouncePill } from '../Banners';

function announce(over: Partial<LetibotAnnouncement> = {}): LetibotAnnouncement {
  return {
    room: 'host',
    seq: 7,
    author: 'deploy@box',
    ts: 1766412300,
    text: 'chat restarts at noon, back by 12:20',
    by: 'operator',
    ms: 1766412345000,
    ...over,
  };
}

const quiet: BannersState = { head: 'ok', key: 'ok', announcements: [] };

function renderBanners() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LetibotBanners />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getDefaultStore().set(letibotBannersExpandedAtom, false);
  getDefaultStore().set(letibotAnnouncementsAtom, []);
  mockEndpoint.mockReturnValue('letibot');
  mockBanners.mockReturnValue({});
  mockDown.mockReturnValue(false);
});

describe('topBanners', () => {
  test('nothing to say is no banner', () => {
    expect(topBanners(false, undefined)).toEqual([]);
    expect(topBanners(false, quiet)).toEqual([]);
  });

  test('a server that is away says only that', () => {
    const all: BannersState = {
      head: 'unreachable',
      key: 'rejected',
      announcements: [announce()],
    };
    expect(topBanners(true, all)).toEqual([{ id: 'restarting', level: 'warn' }]);
  });

  test('a rejected key hides the head line; announcements follow, newest pin first', () => {
    const got = topBanners(false, {
      head: 'error',
      key: 'rejected',
      announcements: [announce({ seq: 1, ms: 5 }), announce({ seq: 2, ms: 9 })],
    });
    expect(got.map((b) => b.id)).toEqual(['key', 'host#2', 'host#1']);
    expect(topBanners(false, { ...quiet, head: 'unreachable' })).toEqual([
      { id: 'head', level: 'warn', head: 'unreachable' },
    ]);
  });

  test("a failed read of letibot's asks the banners again; the banners' own does not", () => {
    expect(isLetibotRead(['letibotRooms', 'letibot'])).toBe(true);
    expect(isLetibotRead(['letibotBanners', 'letibot'])).toBe(false);
    expect(isLetibotRead(['conversations'])).toBe(false);
  });

  test('an answer that says nothing usable reads as quiet', () => {
    expect(parseBanners(null)).toEqual(quiet);
    expect(
      parseBanners({ head: 'odd', key: 'rejected', announcements: [{ seq: 1 }, announce()] }),
    ).toEqual({ head: 'ok', key: 'rejected', announcements: [announce()] });
  });
});

describe('LetibotBanners', () => {
  test('an announcement shows its words and where it was said, with no dismiss', () => {
    mockBanners.mockReturnValue({ data: { ...quiet, announcements: [announce()] } });
    renderBanners();
    const row = screen.getByTestId('letibot-top-banner');
    expect(row).toHaveAttribute('data-banner', 'announce');
    expect(screen.getByTestId('letibot-banner-text')).toHaveTextContent(
      'chat restarts at noon, back by 12:20',
    );
    expect(screen.getByTestId('letibot-banner-meta')).toHaveTextContent(
      'deploy@box in host, pinned by operator',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a code span in an announcement is drawn as code, not with its backticks', () => {
    mockBanners.mockReturnValue({
      data: {
        ...quiet,
        announcements: [announce({ text: 'TUI fixes, head-api `held` + board answer route' })],
      },
    });
    renderBanners();
    const line = screen.getByTestId('letibot-banner-text');
    expect(line.textContent).toBe('TUI fixes, head-api held + board answer route');
    expect(line.querySelector('code')).toHaveTextContent('held');
    expect(line).toHaveAttribute(
      'title',
      expect.stringMatching(/^TUI fixes, head-api held \+ board answer route\n/),
    );
  });

  test('more than one announcement shows the newest and a count of the rest', () => {
    mockBanners.mockReturnValue({
      data: {
        ...quiet,
        announcements: [
          announce({ seq: 1, ms: 1, text: 'older' }),
          announce({ seq: 2, ms: 2, text: 'newer' }),
        ],
      },
    });
    renderBanners();
    expect(screen.getAllByTestId('letibot-banner-text').map((n) => n.textContent)).toEqual([
      'newer',
    ]);
    fireEvent.click(screen.getByTestId('letibot-banner-more'));
    expect(screen.getAllByTestId('letibot-banner-text').map((n) => n.textContent)).toEqual([
      'newer',
      'older',
    ]);
    expect(screen.getByTestId('letibot-banner-more')).toHaveTextContent('Show fewer');
  });

  test('a rejected key says so once and offers to pair again', () => {
    mockBanners.mockReturnValue({ data: { ...quiet, key: 'rejected' } });
    renderBanners();
    expect(screen.getByTestId('letibot-top-banner')).toHaveAttribute('data-banner', 'key');
    expect(screen.getByText(/Your letibot key stopped working/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('letibot-banner-pair'));
    expect(screen.getByTestId('set-key-dialog')).toHaveTextContent('letibot');
  });

  test('a server that is away is named, and letibot is not asked meanwhile', () => {
    mockDown.mockReturnValue(true);
    renderBanners();
    expect(screen.getByTestId('letibot-top-banner')).toHaveAttribute('data-banner', 'restarting');
    expect(mockBanners).toHaveBeenLastCalledWith('');
  });

  test('a user without letibot still hears about the server, and nothing else', () => {
    mockEndpoint.mockReturnValue('');
    renderBanners();
    expect(screen.queryByTestId('letibot-top-banner')).toBeNull();
    expect(mockBanners).toHaveBeenLastCalledWith('');
  });
});

describe('the announcement is said once', () => {
  test('a relayed line is the pin when its words are, quotes and spacing aside', () => {
    const pins = [announce({ text: 'stack 10 deployed.  Seats: reconnect /mcp.' })];
    expect(announcementText('> "stack 10 deployed. Seats:\nreconnect /mcp."')).toBe(
      'stack 10 deployed. Seats: reconnect /mcp.',
    );
    expect(repeatsAnnouncement('"stack 10 deployed. Seats: reconnect /mcp."', pins)).toBe(true);
    expect(repeatsAnnouncement('stack 10 deployed. Seats: reconnect /mcp. More.', pins)).toBe(
      false,
    );
    expect(repeatsAnnouncement('stack 10 deployed.', [])).toBe(false);
    expect(repeatsAnnouncement('', pins)).toBe(false);
  });

  test('the banner hands its announcements to the transcript and the rooms', () => {
    const pin = announce();
    mockBanners.mockReturnValue({ data: { ...quiet, announcements: [pin] } });
    renderBanners();
    expect(getDefaultStore().get(letibotAnnouncementsAtom)).toEqual([pin]);
  });

  test('a server that is away hands over none', () => {
    mockDown.mockReturnValue(true);
    mockBanners.mockReturnValue({ data: { ...quiet, announcements: [announce()] } });
    renderBanners();
    expect(getDefaultStore().get(letibotAnnouncementsAtom)).toEqual([]);
  });

  test('the dock row pill names the newest pin and unfolds the banners', () => {
    getDefaultStore().set(letibotAnnouncementsAtom, [
      announce({ seq: 1, ms: 1, text: 'older' }),
      announce({ seq: 2, ms: 2, text: 'newest words' }),
    ]);
    render(<LetibotAnnouncePill />);
    const pill = screen.getByTestId('letibot-announce-pill');
    expect(pill).toHaveTextContent('newest words');
    expect(pill).toHaveTextContent('+1');
    expect(pill).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(pill);
    expect(getDefaultStore().get(letibotBannersExpandedAtom)).toBe(true);
  });

  test('the pill draws a code span as code too', () => {
    getDefaultStore().set(letibotAnnouncementsAtom, [announce({ text: 'head-api `held`' })]);
    render(<LetibotAnnouncePill />);
    const pill = screen.getByTestId('letibot-announce-pill');
    expect(pill.textContent).toBe('head-api held');
    expect(pill.querySelector('code')).toHaveTextContent('held');
    expect(pill).toHaveAttribute('title', 'head-api held');
  });

  test('no pin, no pill', () => {
    const { container } = render(<LetibotAnnouncePill />);
    expect(container).toBeEmptyDOMElement();
  });
});
