import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { Alert, Button, cn } from '@librechat/client';
import { useQueryClient } from '@tanstack/react-query';
import { getEndpointField } from 'librechat-data-provider';
import { AlertTriangle, KeyRound, Megaphone, WifiOff } from 'lucide-react';
import { letibotBannersKey, useLetibotBannersQuery } from '~/data-provider/Letibot/banners';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import { SetKeyDialog } from '~/components/Input/SetKeyDialog';
import { useGetEndpointsQuery } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { announcementPlain, announcementRuns, isLetibotRead, topBanners } from './bannerModel';
import { letibotAnnouncementsAtom, letibotBannersExpandedAtom } from './state';
import type { TopBanner } from './bannerModel';
import useServerReachable from './useServerReachable';

/** The least time between two banner reads a failed letibot read asks for. */
const REREAD_GAP_MS = 15_000;
const VARIANT = { warn: 'warning', error: 'error', info: 'info' } as const;

function Row({ banner, children }: { banner: TopBanner; children: React.ReactNode }) {
  return (
    <Alert
      variant={VARIANT[banner.level]}
      icon={false}
      data-testid="letibot-top-banner"
      data-banner={banner.id.includes('#') ? 'announce' : banner.id}
      size="compact"
      className="mx-2 my-1"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">{children}</div>
    </Alert>
  );
}

/** An announcement's words: a code span is drawn as code, a one-line banner rendering no markdown. */
function Words({ text }: { text: string }) {
  const runs = announcementRuns(text);
  if (runs.length < 2) {
    return <>{text}</>;
  }
  return (
    <>
      {runs.map((run, i) =>
        run.code ? (
          <code key={i} className="bg-surface-primary rounded-sm px-1 font-mono text-[0.9em]">
            {run.text}
          </code>
        ) : (
          <Fragment key={i}>{run.text}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * The banners at the top of the app: this server away, a letibot key that stopped working, a head
 * that does not answer, and every pinned room announcement. None has a dismiss button: each one
 * leaves when what it says stops being true, an announcement when its line is unpinned.
 */
export default function LetibotBanners({
  onHeightChange,
}: {
  onHeightChange?: (h: number) => void;
}) {
  const localize = useLocalize();
  const endpoint = useLetibotEndpoint();
  const queryClient = useQueryClient();
  const lastReread = useRef(0);
  const [expanded, setExpanded] = useAtom(letibotBannersExpandedAtom);
  const setAnnounced = useSetAtom(letibotAnnouncementsAtom);
  const [keyOpen, setKeyOpen] = useState(false);
  const { data: endpointsConfig } = useGetEndpointsQuery();

  const onError = useCallback(
    (queryKey: readonly unknown[] | null) => {
      if (endpoint === '' || queryKey == null || !isLetibotRead(queryKey)) {
        return;
      }
      const now = Date.now();
      if (now - lastReread.current >= REREAD_GAP_MS) {
        lastReread.current = now;
        void queryClient.invalidateQueries({ queryKey: letibotBannersKey(endpoint) });
      }
    },
    [endpoint, queryClient],
  );
  const serverDown = useServerReachable(onError);
  const { data } = useLetibotBannersQuery(serverDown ? '' : endpoint);
  const banners = topBanners(serverDown, data);
  const announcements = banners.filter((b) => b.level === 'info');
  const others = banners.filter((b) => b.level !== 'info');
  const shown: TopBanner[] = expanded ? banners : [...others, ...announcements.slice(0, 1)];
  const hiddenCount = expanded ? 0 : Math.max(0, announcements.length - 1);
  const pinned = serverDown ? undefined : data?.announcements;
  useEffect(() => {
    setAnnounced(pinned ?? []);
  }, [pinned, setAnnounced]);

  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (el == null || onHeightChange == null) {
      return;
    }
    const report = () => onHeightChange(el.offsetHeight);
    report();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(report);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [onHeightChange]);

  return (
    <div
      ref={box}
      id="letibot-top-banners"
      data-testid="letibot-top-banners"
      data-expanded={expanded}
      role="status"
      aria-live="polite"
      className="max-h-[35dvh] overflow-y-auto"
    >
      {shown.map((banner) => {
        if (banner.id === 'restarting') {
          return (
            <Row key={banner.id} banner={banner}>
              <WifiOff className="size-4 shrink-0" aria-hidden="true" />
              <p className="text-text-primary min-w-0 flex-1 text-sm">
                {localize('com_ui_banner_restarting')}
              </p>
            </Row>
          );
        }
        if (banner.id === 'key') {
          return (
            <Row key={banner.id} banner={banner}>
              <KeyRound className="size-4 shrink-0" aria-hidden="true" />
              <p className="text-text-primary min-w-0 flex-1 text-sm">
                {localize('com_ui_banner_key_rejected')}
              </p>
              <Button
                type="button"
                variant="outline"
                size="xs"
                data-testid="letibot-banner-pair"
                className="min-h-10 sm:min-h-0"
                onClick={() => setKeyOpen(true)}
              >
                {localize('com_ui_banner_key_pair')}
              </Button>
            </Row>
          );
        }
        if ('head' in banner) {
          return (
            <Row key={banner.id} banner={banner}>
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
              <p className="text-text-primary min-w-0 flex-1 text-sm">
                {localize(
                  banner.head === 'unreachable'
                    ? 'com_ui_banner_head_unreachable'
                    : 'com_ui_banner_head_error',
                )}
              </p>
            </Row>
          );
        }
        if (!('announcement' in banner)) {
          return null;
        }
        const a = banner.announcement;
        const meta = localize('com_ui_banner_announce_meta', {
          author: a.author,
          room: a.room,
          by: a.by,
        });
        return (
          <Row key={banner.id} banner={banner}>
            <Megaphone className="size-4 shrink-0" aria-hidden="true" />
            <div
              className="min-w-0 flex-1 max-sm:cursor-pointer"
              /* A tap unfolds a phone's folded banner, the way More unfolds the others. */
              onClick={() => setExpanded((was) => !was)}
            >
              {/* On a phone a folded banner is two lines and no byline, one line on a short screen, so the chat keeps the
                  screen; the whole line and who pinned it stay in the titles and unfold with More. */}
              <p
                data-testid="letibot-banner-text"
                className={cn(
                  'text-text-primary text-sm break-words',
                  !expanded && 'max-sm:line-clamp-2 [@media(max-height:500px)]:line-clamp-1',
                )}
                title={`${announcementPlain(a.text)}\n${meta}`}
              >
                <Words text={a.text} />
              </p>
              <p
                data-testid="letibot-banner-meta"
                className={cn(
                  'text-text-secondary truncate text-xs',
                  !expanded && 'max-sm:hidden [@media(max-height:500px)]:hidden',
                )}
                title={meta}
              >
                {meta}
              </p>
            </div>
          </Row>
        );
      })}
      {(hiddenCount > 0 || (expanded && announcements.length > 1)) && (
        <button
          type="button"
          data-testid="letibot-banner-more"
          aria-expanded={expanded}
          onClick={() => setExpanded((was) => !was)}
          className="text-text-secondary hover:text-text-primary focus-visible:ring-text-primary flex min-h-10 w-full items-center justify-center rounded-md px-3 text-xs underline outline-hidden focus-visible:ring-2 sm:min-h-7"
        >
          {expanded
            ? localize('com_ui_banner_fewer')
            : localize('com_ui_banner_more', { count: hiddenCount })}
        </button>
      )}
      {keyOpen && endpoint !== '' && (
        <SetKeyDialog
          open={keyOpen}
          onOpenChange={(open) => {
            setKeyOpen(open);
            if (!open) {
              void queryClient.invalidateQueries({ queryKey: letibotBannersKey(endpoint) });
            }
          }}
          endpoint={endpoint}
          endpointType={getEndpointField(endpointsConfig, endpoint, 'type')}
          userProvideURL={getEndpointField(endpointsConfig, endpoint, 'userProvideURL')}
          letibotPairing={getEndpointField(endpointsConfig, endpoint, 'letibotPairing')}
        />
      )}
    </div>
  );
}

/**
 * The pinned announcement as a pill in the chat's dock row, drawn on a short screen only: there the
 * banner at the top folds away and this pill is the one copy. A tap unfolds the banners again.
 */
export function LetibotAnnouncePill() {
  const announced = useAtomValue(letibotAnnouncementsAtom);
  const [expanded, setExpanded] = useAtom(letibotBannersExpandedAtom);
  if (announced.length === 0) {
    return null;
  }
  const newest = announced.reduce((a, b) => (b.ms > a.ms ? b : a));
  return (
    <button
      type="button"
      data-testid="letibot-announce-pill"
      aria-expanded={expanded}
      aria-controls="letibot-top-banners"
      onClick={() => setExpanded((was) => !was)}
      title={announcementPlain(newest.text)}
      className="border-border-medium bg-surface-secondary hover:bg-surface-tertiary text-text-primary mb-1.5 hidden min-h-10 min-w-0 items-center gap-2 rounded-2xl border px-3 py-1 text-xs shadow-sm [@media(max-height:500px)]:flex md:[@media(pointer:fine)]:min-h-0"
    >
      <Megaphone className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
      <span data-testid="letibot-announce-pill-text" className="min-w-0 flex-1 truncate text-start">
        <Words text={newest.text} />
      </span>
      {announced.length > 1 && (
        <span className="text-text-secondary shrink-0 tabular-nums">+{announced.length - 1}</span>
      )}
    </button>
  );
}
