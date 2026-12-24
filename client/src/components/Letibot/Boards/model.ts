import type { LetibotSeat as RoomSeat } from '~/data-provider/Letibot/rooms';
import type { LetibotSeat, LetibotSeatTodo } from '~/data-provider/Letibot/seats';
import { infraKind, seatBox } from '~/components/Letibot/Rooms/model';

/** A boards seat in the rooms model's shape, so both lists judge plumbing and boxes one way. */
export function asRoomSeat(seat: LetibotSeat): RoomSeat {
  const at = seat.name.lastIndexOf('@');
  return {
    name: seat.name,
    id: seat.id,
    seat_id: seat.id,
    kind: seat.kind,
    connected: seat.live,
    project: '',
    label: at > 0 ? seat.name.slice(0, at) : seat.name,
    doing: '',
    box: seat.box,
  };
}

export const boardsSeatBox = (seat: LetibotSeat) => seatBox(asRoomSeat(seat));

const waitsOnOperator = (row: LetibotSeatTodo) =>
  (row.needs ?? []).some((need) => need.kind === 'operator');

/** Open rows on this seat's board that wait for the operator's answer. */
export function operatorRows(seat: LetibotSeat): number {
  return (seat.open_rows ?? []).filter(waitsOnOperator).length;
}

export function openRows(seat: LetibotSeat): number {
  return seat.open_rows?.length ?? 0;
}

/** Whether this box's store holds the seat's board: head-api sends `null` for any other. */
export const boardHere = (seat: LetibotSeat) => seat.open_rows != null;

/**
 * The line under a seat's handle: what it is doing, without the handle `who` repeats. A seat whose
 * daemon sent no facts says only that, and a guess at nothing is worse than an empty line.
 */
export function boardDetail(seat: LetibotSeat): string {
  let rest = seat.who.trim();
  const name = (seat.name || seat.id).trim();
  if (rest === name) {
    return '';
  }
  if (rest.startsWith(`${name} · `)) {
    rest = rest.slice(name.length + 3).trim();
  }
  if (/^unknown\b/i.test(rest) || (seat.state === 'unknown' && rest === (seat.says ?? '').trim())) {
    return '';
  }
  return rest;
}

export type BoxGroup = { box: string; seats: LetibotSeat[] };
export type BoardSections = {
  /** Boards with open rows, the ones waiting on the operator first. */
  open: LetibotSeat[];
  /** This box's seats without open rows: Claude Code seats, then sessions. */
  here: LetibotSeat[];
  /** Seats whose boards are on other boxes, by box. */
  elsewhere: BoxGroup[];
  /** Coordinators, review queues, digests: folded. */
  infra: LetibotSeat[];
};

const rank = (seat: LetibotSeat) => (seat.kind === 'cc-seat' ? 0 : 1);

const byName = (a: LetibotSeat, b: LetibotSeat) => (a.name || a.id).localeCompare(b.name || b.id);

const byWork = (a: LetibotSeat, b: LetibotSeat) =>
  rank(a) - rank(b) || Number(b.live) - Number(a.live) || byName(a, b);

/**
 * The Boards list, most useful first: boards with open rows (operator waits, then row count), the
 * seats a person works with, other boxes folded by box, and plumbing folded last. A plumbing seat
 * that waits on the operator still goes to the top: a question must never sit in a closed fold.
 */
export function boardSections(seats: LetibotSeat[]): BoardSections {
  const open: LetibotSeat[] = [];
  const here: LetibotSeat[] = [];
  const infra: LetibotSeat[] = [];
  const boxes = new Map<string, LetibotSeat[]>();
  for (const seat of seats) {
    const plumbing = infraKind(asRoomSeat(seat)) != null;
    if (operatorRows(seat) > 0 || (!plumbing && openRows(seat) > 0)) {
      open.push(seat);
    } else if (plumbing) {
      infra.push(seat);
    } else if (boardHere(seat)) {
      here.push(seat);
    } else {
      const box = boardsSeatBox(seat);
      boxes.set(box, [...(boxes.get(box) ?? []), seat]);
    }
  }
  open.sort(
    (a, b) => operatorRows(b) - operatorRows(a) || openRows(b) - openRows(a) || byWork(a, b),
  );
  here.sort(byWork);
  const elsewhere = [...boxes.entries()]
    .map(([box, list]) => ({ box, seats: list.sort(byWork) }))
    .sort((a, b) => Number(a.box === '') - Number(b.box === '') || a.box.localeCompare(b.box));
  infra.sort((a, b) => boardsSeatBox(a).localeCompare(boardsSeatBox(b)) || byName(a, b));
  return { open, here, elsewhere, infra };
}
