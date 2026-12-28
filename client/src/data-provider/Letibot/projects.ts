/**
 * Projects in the sidebar: every project head-api knows, one project with its sessions, seats,
 * rooms and board rows, and a new session started in the project's folder. Owner-only like the
 * seats: `not_owner` (or an older head's 404) hides the area rather than showing it empty.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiBaseUrl, request } from 'librechat-data-provider';
import { refreshEndpointModels } from '~/data-provider/Endpoints/refreshModels';
import { fetchLetibotSessions, letibotSessionsKey } from './sessions';
import type { LetibotSession } from './sessions';
import type { LetibotRoom, LetibotSeat as LetibotWhoSeat } from './rooms';
import type { LetibotSeatTodo } from './seats';

export type LetibotProject = {
  name: string;
  /** The project's folder on each box. */
  folders: Record<string, string>;
  keys: string[];
  default_box: string;
  model: string;
  mode: string;
  engine: string;
  sessions: number;
  live: number;
  seats: number;
  open_cards: number;
  open_rows: number;
  last_activity_ms: number;
  registered: boolean;
  /** The project's boxes, best candidate first; `path` is the folder as head-api resolved it. */
  boxes: LetibotProjectBox[];
  /** The boxes a new session may go to, best first; empty for an auto-project. */
  prefer: string[];
  /** Opted in to lake placement; absent until heads send it. */
  lake?: boolean;
};

export type LetibotProjectBox = {
  box: string;
  folder: string;
  path: string;
  key: string;
  rank: number;
};

export type LetibotProjectRoom = LetibotRoom & { box?: string };

export type LetibotProjectBoard = {
  seat: string;
  name: string;
  box: string;
  rows: LetibotSeatTodo[];
};

export type LetibotProjectDetail = LetibotProject & {
  sessions_list: LetibotSession[];
  seats_list: LetibotWhoSeat[];
  rooms: LetibotProjectRoom[];
  boards: LetibotProjectBoard[];
  /** Why the coordinator could not be read: seats and board rows are missing, not empty. */
  rooms_error?: string;
};

export type LetibotProjectsResponse = { projects: LetibotProject[] };

/** How often the list is asked again while the panel is open. */
export const PROJECTS_POLL_MS = 60_000;

export const letibotProjectsKey = (endpoint: string) => ['letibotProjects', endpoint];
export const letibotProjectKey = (endpoint: string, name: string) => [
  'letibotProject',
  endpoint,
  name,
];

export const letibotProjectsUrl = (endpoint: string) =>
  `${apiBaseUrl()}/api/letibot/projects?endpoint=${encodeURIComponent(endpoint)}`;

export const letibotProjectUrl = (endpoint: string, name: string) =>
  `${apiBaseUrl()}/api/letibot/projects/${encodeURIComponent(name)}?endpoint=${encodeURIComponent(endpoint)}`;

export const letibotStartUrl = () => `${apiBaseUrl()}/api/letibot/sessions`;

export async function fetchLetibotProjects(endpoint: string): Promise<LetibotProjectsResponse> {
  const response: { projects?: LetibotProject[] } = await request.get(letibotProjectsUrl(endpoint));
  return { projects: response?.projects ?? [] };
}

export async function fetchLetibotProject(
  endpoint: string,
  name: string,
): Promise<LetibotProjectDetail> {
  const response: { project: LetibotProjectDetail } = await request.get(
    letibotProjectUrl(endpoint, name),
  );
  return response.project;
}

export function useLetibotProjectsQuery(
  endpoint: string | null | undefined,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: letibotProjectsKey(endpoint ?? ''),
    queryFn: () => fetchLetibotProjects(endpoint as string),
    enabled: Boolean(endpoint) && options.enabled !== false,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: PROJECTS_POLL_MS,
  });
}

export function useLetibotProjectQuery(endpoint: string | null | undefined, name: string | null) {
  return useQuery({
    queryKey: letibotProjectKey(endpoint ?? '', name ?? ''),
    queryFn: () => fetchLetibotProject(endpoint as string, name as string),
    enabled: Boolean(endpoint) && Boolean(name),
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: PROJECTS_POLL_MS,
  });
}

/** A start in a registered project (host defaults to its first box) or in a folder on a box. */
export type LetibotStart = {
  folder?: string;
  project?: string;
  host?: string;
  model?: string;
  mode?: string;
  prompt?: string;
};

export async function startLetibotSession(
  endpoint: string,
  start: LetibotStart,
): Promise<LetibotSession> {
  const body: Record<string, string> = { endpoint };
  for (const key of ['project', 'folder', 'host', 'model', 'mode', 'prompt'] as const) {
    const value = start[key];
    if (value != null && value.trim() !== '') {
      body[key] = value;
    }
  }
  const response: { session: LetibotSession } = await request.post(letibotStartUrl(), body);
  return response.session;
}

/**
 * Starts a session. A started session is a new model on the endpoint, so the model list is asked
 * again with the sessions and the project: the chat must find it without a reload.
 */
export function useStartLetibotSessionMutation(endpoint: string, project: string) {
  const queryClient = useQueryClient();
  return useMutation<LetibotSession, unknown, LetibotStart>(
    (start) => startLetibotSession(endpoint, start),
    {
      onSuccess: () => {
        void queryClient.invalidateQueries(letibotSessionsKey(endpoint));
        void queryClient.invalidateQueries(letibotProjectsKey(endpoint));
        void queryClient.invalidateQueries(letibotProjectKey(endpoint, project));
        void refreshEndpointModels(queryClient, endpoint);
      },
    },
  );
}

/** A package: a session in a worktree and on a branch of its own, cut from the folder's repo. */
export type LetibotPackageStart = {
  package: string;
  folder: string;
  brief: string;
  model?: string;
  mode?: string;
};

/** The worktree and branch head-api cut for a package. */
export type LetibotPackage = {
  package: string;
  worktree: string;
  branch: string;
  base_sha: string;
  base_from: string;
};

export type LetibotPackageStarted = { session: LetibotSession; package: LetibotPackage };

export const letibotPackageUrl = () => `${apiBaseUrl()}/api/letibot/packages`;

export async function startLetibotPackage(
  endpoint: string,
  start: LetibotPackageStart,
): Promise<LetibotPackageStarted> {
  const body: Record<string, string> = {
    endpoint,
    package: start.package.trim(),
    folder: start.folder,
    brief: start.brief,
  };
  for (const key of ['model', 'mode'] as const) {
    const value = start[key];
    if (value != null && value.trim() !== '') {
      body[key] = value.trim();
    }
  }
  return request.post(letibotPackageUrl(), body);
}

/** Starts a package; the sessions, the models and the project are read again, as for a start. */
export function useStartLetibotPackageMutation(endpoint: string, project: string) {
  const queryClient = useQueryClient();
  return useMutation<LetibotPackageStarted, unknown, LetibotPackageStart>(
    (start) => startLetibotPackage(endpoint, start),
    {
      onSuccess: () => {
        void queryClient.invalidateQueries(letibotSessionsKey(endpoint));
        void queryClient.invalidateQueries(letibotProjectsKey(endpoint));
        void queryClient.invalidateQueries(letibotProjectKey(endpoint, project));
        void refreshEndpointModels(queryClient, endpoint);
      },
    },
  );
}

/** What head-api found at a folder on a box. */
export type LetibotFolderCheck = {
  host: string;
  /** The registry's name for the box. */
  box: string;
  folder: string;
  /** Absolute on that box; empty when unresolvable. */
  path: string;
  ok: boolean;
  dir: boolean;
  git: boolean;
  /** The project the path is in, registered or an auto label; empty for none. */
  project: string;
  registered: boolean;
  why: string;
};

export const letibotFolderCheckUrl = () => `${apiBaseUrl()}/api/letibot/folders/check`;
export const letibotProjectSaveUrl = (name: string) =>
  `${apiBaseUrl()}/api/letibot/projects/${encodeURIComponent(name)}`;

export async function checkLetibotFolder(
  endpoint: string,
  host: string,
  folder: string,
): Promise<LetibotFolderCheck> {
  const response: { check: LetibotFolderCheck } = await request.post(letibotFolderCheckUrl(), {
    endpoint,
    host,
    folder,
  });
  return response.check;
}

export type LetibotProjectSave = {
  name: string;
  folders: Record<string, string>;
  prefer?: string[];
};

export async function saveLetibotProject(
  endpoint: string,
  save: LetibotProjectSave,
): Promise<LetibotProjectDetail> {
  const body: Record<string, unknown> = { endpoint, folders: save.folders };
  if (save.prefer != null && save.prefer.length > 0) {
    body.prefer = save.prefer;
  }
  const response: { project: LetibotProjectDetail } = await request.put(
    letibotProjectSaveUrl(save.name),
    body,
  );
  return response.project;
}

/** Saves a folder as a project; the list and the new project's page are read again. */
export function useSaveLetibotProjectMutation(endpoint: string) {
  const queryClient = useQueryClient();
  return useMutation<LetibotProjectDetail, unknown, LetibotProjectSave>(
    (save) => saveLetibotProject(endpoint, save),
    {
      onSuccess: (project) => {
        queryClient.setQueryData(letibotProjectKey(endpoint, project.name), project);
        void queryClient.invalidateQueries(letibotProjectsKey(endpoint));
      },
    },
  );
}

/** A session as pickers name it: `project/title@box`, or the plain id when it has no project. */
export function projectHandle(modelId: string, project: string | null | undefined): string {
  const name = (project ?? '').trim();
  return name === '' ? modelId : `${name}/${modelId}`;
}

/** A handle as its session title, project and box dropped: what a phone header has room for. */
export function sessionTitle(handle: string): string {
  const slash = handle.lastIndexOf('/');
  const title = slash >= 0 ? handle.slice(slash + 1) : handle;
  const at = title.lastIndexOf('@');
  return at > 0 ? title.slice(0, at) : title;
}

/** Each session model's project, from the sessions list; empty for a head that sends none. */
export function modelProjects(sessions: readonly LetibotSession[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const session of sessions) {
    if (session.model_id !== '' && (session.project ?? '').trim() !== '') {
      out[session.model_id] = (session.project as string).trim();
    }
  }
  return out;
}

/** The session list's project per model, for the pickers. A refused list is simply no projects. */
export function useLetibotModelProjects(endpoint: string) {
  return useQuery({
    queryKey: letibotSessionsKey(endpoint),
    queryFn: () => fetchLetibotSessions(endpoint),
    enabled: endpoint !== '',
    staleTime: 60_000,
    retry: false,
    select: (data: { sessions: LetibotSession[] }) => modelProjects(data.sessions),
  });
}
