import { useCallback, useId } from 'react';
import { LayoutList } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useAtom } from 'jotai';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import {
  letibotSeatsKey,
  letibotSeatTodosKey,
  seatRefusal,
  useLetibotSeatsQuery,
} from '~/data-provider/Letibot/seats';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import useLetibotSeatEvents from '~/hooks/Letibot/useLetibotSeatEvents';
import SeatList, { SeatListSkeleton } from './List';
import SeatView from './Seat';
import { boardHere, boardsSeatBox } from './model';
import { letibotOpenSeatAtom } from './state';

/** The refusal the panel answers by name; every other one shows head-api's own sentence. */
const FAILURE_LABEL: Record<string, TranslationKeys> = {
  not_owner: 'com_ui_letibot_boards_not_owner',
  room_unreachable: 'com_ui_letibot_boards_unreachable',
};

/**
 * The coordinator's seats, in the sidebar: the roster across boxes with each seat's live state and
 * open board rows, one seat's board and DM thread, and a composer that says a line as the operator.
 *
 * The area exists only for the owner: `GET /seats` answers `403 not_owner` for any other key, which
 * is why the sidebar link is added only once that query has answered, and why a refusal here is a
 * sentence and not an empty list. The live stream is followed while this panel is open and not
 * after it closes.
 */
export default function LetibotBoardsPanel() {
  const localize = useLocalize();
  const headingId = useId();
  const endpoint = useLetibotEndpoint();
  const [open, setOpen] = useAtom(letibotOpenSeatAtom);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data, isLoading, isError, error, refetch } = useLetibotSeatsQuery(endpoint);

  const seats = data?.seats ?? [];
  const selected = open == null ? null : (seats.find((seat) => seat.id === open) ?? null);

  const onEvent = useCallback(
    (event: { type: 'message' } | { type: 'board'; seat: string }) => {
      queryClient.invalidateQueries({ queryKey: letibotSeatsKey(endpoint) });
      if (event.type === 'board') {
        queryClient.invalidateQueries({ queryKey: letibotSeatTodosKey(endpoint, event.seat) });
      } else {
        queryClient.invalidateQueries({ queryKey: ['letibotSeatMessages', endpoint] });
      }
    },
    [queryClient, endpoint],
  );

  useLetibotSeatEvents(endpoint, true, onEvent);

  const refusal = isError ? seatRefusal(error) : null;
  const failureKey: TranslationKeys =
    (refusal != null ? FAILURE_LABEL[refusal.code] : undefined) ?? 'com_ui_letibot_boards_failed';

  return (
    <div
      role="region"
      aria-labelledby={headingId}
      data-testid="letibot-boards-panel"
      className="letibot-ident flex h-full w-full flex-col overflow-hidden pt-2"
    >
      {open == null ? (
        <>
          <PanelHeader
            title={localize('com_ui_letibot_boards')}
            titleId={headingId}
            action={
              <button
                type="button"
                data-testid="letibot-boards-page-link"
                onClick={() => navigate('/boards')}
                aria-label={localize('com_ui_letibot_board_all_boards')}
                title={localize('com_ui_letibot_board_all_boards')}
                className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg outline-hidden focus-visible:ring-2"
              >
                <LayoutList className="size-4" aria-hidden="true" />
              </button>
            }
          />
          <PanelContent
            isLoading={isLoading}
            isEmpty={seats.length === 0}
            skeleton={
              <ul aria-hidden="true">
                {Array.from({ length: 3 }, (_, index) => (
                  <SeatListSkeleton key={index} />
                ))}
              </ul>
            }
            empty={
              <div className="space-y-2 px-3 py-2">
                <p data-testid="letibot-boards-empty" className="text-text-secondary text-xs">
                  {isError ? localize(failureKey) : localize('com_ui_letibot_boards_empty')}
                </p>
                {isError && refusal != null && refusal.message !== '' && (
                  <p data-testid="letibot-boards-refusal" className="text-text-secondary text-xs">
                    {refusal.message}
                  </p>
                )}
                {isError && (
                  <button
                    type="button"
                    data-testid="letibot-boards-retry"
                    onClick={() => void refetch()}
                    className="text-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-md px-2 text-xs font-medium underline"
                  >
                    {localize('com_ui_letibot_boards_retry')}
                  </button>
                )}
              </div>
            }
          >
            <SeatList seats={seats} onOpen={(seatId) => setOpen(seatId)} />
          </PanelContent>
        </>
      ) : (
        <SeatView
          key={open}
          endpoint={endpoint}
          seatId={open}
          title={selected?.name || open}
          box={selected != null ? boardsSeatBox(selected) : ''}
          remote={selected != null && !boardHere(selected)}
          live={selected?.live}
          headingId={headingId}
          onBack={() => setOpen(null)}
          onOpenSeat={(seat) =>
            setOpen(seats.find((s) => s.id === seat || s.name === seat)?.id ?? seat)
          }
        />
      )}
    </div>
  );
}
