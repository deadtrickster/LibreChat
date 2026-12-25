import type { LetibotSession } from '~/data-provider/Letibot/sessions';
import type { LetibotSeat as WhoSeat } from '~/data-provider/Letibot/rooms';
import type { LetibotProject } from '~/data-provider/Letibot/projects';

/** Pinned projects first in the order they were pinned, then newest activity, then by name. */
export function sortProjects(
  projects: readonly LetibotProject[],
  pinned: readonly string[],
): LetibotProject[] {
  const pin = (name: string) => {
    const at = pinned.indexOf(name);
    return at < 0 ? Number.MAX_SAFE_INTEGER : at;
  };
  return [...projects].sort(
    (a, b) =>
      pin(a.name) - pin(b.name) ||
      b.last_activity_ms - a.last_activity_ms ||
      a.name.localeCompare(b.name),
  );
}

/** The boxes a project has a folder on, its default box first. */
export function projectBoxes(project: LetibotProject): string[] {
  const boxes = Object.keys(project.folders).sort((a, b) => a.localeCompare(b));
  const at = boxes.indexOf(project.default_box);
  if (at > 0) {
    boxes.splice(at, 1);
    boxes.unshift(project.default_box);
  }
  return boxes;
}

/**
 * The box "Auto" starts on: the project's preferred box, which is its default box when it has a
 * folder there. Until the placement service chooses, this is the first candidate.
 */
export function autoBox(project: LetibotProject): string {
  return projectBoxes(project)[0] ?? '';
}

export function togglePin(pinned: readonly string[], name: string): string[] {
  return pinned.includes(name) ? pinned.filter((p) => p !== name) : [...pinned, name];
}

/**
 * The project's sessions as the page lists them: live ones first, then newest activity. Where a
 * session runs is a detail of the row, not how the page is grouped.
 */
export function projectSessions(sessions: readonly LetibotSession[]): LetibotSession[] {
  return [...sessions].sort(
    (a, b) => Number(b.live) - Number(a.live) || b.last_activity_ms - a.last_activity_ms,
  );
}

/** The Claude Code seats of a project: who rows that are not letibot sessions. */
export function claudeSeats(seats: readonly WhoSeat[]): WhoSeat[] {
  return seats
    .filter((seat) => seat.kind !== 'session' && seat.kind !== 'operator')
    .sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
}

/** `name@box · doing`, as `room_who` prints a seat. */
export function seatPresence(seat: WhoSeat): string {
  const name = seat.name.trim();
  const handle = seat.box !== '' && !name.includes('@') ? `${name}@${seat.box}` : name;
  const doing = seat.doing.trim();
  return doing === '' ? handle : `${handle} · ${doing}`;
}

/** The id the Boards panel opens a seat by: the coordinator's seat id, else the who id. */
export const seatBoardId = (seat: WhoSeat): string => seat.seat_id || seat.id;
