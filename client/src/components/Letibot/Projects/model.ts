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

/**
 * The boxes a new session may go to, best first: head-api's `prefer` order, then the default box,
 * then any other box the project has a folder on. A box without a folder is never offered.
 */
export function projectBoxes(project: LetibotProject): string[] {
  const order = [
    ...(project.prefer ?? []),
    project.default_box,
    ...Object.keys(project.folders).sort(),
  ];
  return order.filter(
    (box, at) => box !== '' && box in project.folders && order.indexOf(box) === at,
  );
}

/** The box a new session starts on: the project's first candidate. */
export function autoBox(project: LetibotProject): string {
  return projectBoxes(project)[0] ?? '';
}

/** The folder a start names on a box: the path head-api resolved, else the folder as written. */
export function startFolder(project: LetibotProject, box: string): string {
  const resolved = (project.boxes ?? []).find((b) => b.box === box)?.path ?? '';
  return resolved !== '' ? resolved : (project.folders[box] ?? '');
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

const localId = (id: string) => (id.includes('/') ? id.slice(id.indexOf('/') + 1) : id);

/** A Claude Code seat, as the rooms list tells one: an external seat or a `cc-` seat id. */
export const isClaudeSeat = (seat: WhoSeat): boolean =>
  seat.kind === 'external' || localId(seat.seat_id || seat.id).startsWith('cc-');

/** The Claude Code seats of a project, live ones first. */
export function claudeSeats(seats: readonly WhoSeat[]): WhoSeat[] {
  return seats
    .filter(isClaudeSeat)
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

/** A registered project's name: a bare TOML key, as head-api's registry writes it. */
export const PROJECT_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The name "save as project" offers for a folder: its last segment, other characters as `-`. */
export function projectNameFor(path: string): string {
  const segment =
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() ?? '';
  return segment
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/**
 * What a start sends. A registered project is started by name, so head-api picks the folder on the
 * box; an auto-project is not in the registry and still names its folder. Another folder is the
 * path head-api resolved when it checked it.
 */
export function startRequest(
  project: LetibotProject,
  box: string,
  other: { path: string } | null,
): { project: string; host: string } | { folder: string; host: string } {
  if (other != null) {
    return { folder: other.path, host: box };
  }
  if (project.registered) {
    return { project: project.name, host: box };
  }
  return { folder: startFolder(project, box), host: box };
}

/** "Save as project" is offered for a checked folder no registered project holds yet. */
export const canSaveAsProject = (check: {
  ok: boolean;
  project: string | null;
  registered: boolean;
}) => check.ok && (!check.project || !check.registered);

/** A package's name as its branch `pk/<id>/<name>` spells it. */
export const PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The repo folders a package may be cut from: the project's folder on each of its boxes. */
export function packageRepos(project: LetibotProject): { box: string; path: string }[] {
  return projectBoxes(project)
    .map((box) => ({ box, path: startFolder(project, box) }))
    .filter((repo) => repo.path !== '');
}

/** A package takes the project's mode, except `allow-all`, which it takes only when chosen. */
export const packageMode = (project: LetibotProject): string =>
  project.mode === 'allow-all' ? '' : project.mode;
