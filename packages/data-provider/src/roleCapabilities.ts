import { SystemRoles } from './roles';

/**
 * What an account may see and do beyond a plain chat, decided by its role alone and never by what
 * the account happens to hold (a key, a link, a stored setting). One table, read by the client to
 * hide and by the server to refuse.
 */
export enum RoleCapability {
  /** Sessions, rooms, boards, waiting-on-you, projects and the letibot endpoint with its key. */
  letibot = 'letibot',
  /** The letibot cards and signals rows, quiet hours and the digest in Settings > General. */
  letibotSignals = 'letibotSignals',
  /** MCP servers whose config names no `roles`, and the MCP settings panel. */
  mcpServers = 'mcpServers',
  agentBuilder = 'agentBuilder',
  prompts = 'prompts',
  skills = 'skills',
  memories = 'memories',
  personas = 'personas',
  mindMap = 'mindMap',
  bookmarks = 'bookmarks',
  /** Chat projects: the sidebar section, /projects and /api/projects. */
  projects = 'projects',
  /** Sending and answering contact requests; a child's incoming ones go to its guardian. */
  contacts = 'contacts',
  deleteAccount = 'deleteAccount',
  providerKeys = 'providerKeys',
  importChats = 'importChats',
  archiveAllChats = 'archiveAllChats',
  deleteAllChats = 'deleteAllChats',
  /** Enabling, disabling and backup codes of 2FA. Without it 2FA stays the guardian's. */
  twoFactor = 'twoFactor',
  /** Every library base when `letibot.library.bases` names none for the role. */
  libraryAllBases = 'libraryAllBases',
  /** Raw model ids, the context meter, build hashes, keyboard hints and the denser adult layout. */
  technicalDetails = 'technicalDetails',
}

const ALL = new Set<RoleCapability>(Object.values(RoleCapability));
const NONE = new Set<RoleCapability>();

/**
 * Role -> capabilities. A role missing here (USER, KID, any custom role) gets none of them, so a
 * new role starts as safe as a child's account. ADULT is a grown-up who is not the operator: an
 * adult's own account, contacts and projects, the full chat view, none of the operator's tools.
 */
export const ROLE_CAPABILITIES: Readonly<Record<string, ReadonlySet<RoleCapability>>> = {
  [SystemRoles.ADMIN]: ALL,
  ADULT: new Set([
    RoleCapability.contacts,
    RoleCapability.projects,
    RoleCapability.technicalDetails,
    RoleCapability.importChats,
    RoleCapability.archiveAllChats,
    RoleCapability.deleteAllChats,
    RoleCapability.deleteAccount,
    RoleCapability.twoFactor,
    RoleCapability.providerKeys,
  ]),
};

export function roleCapabilities(role?: string | null): ReadonlySet<RoleCapability> {
  if (role == null || !Object.prototype.hasOwnProperty.call(ROLE_CAPABILITIES, role)) {
    return NONE;
  }
  return ROLE_CAPABILITIES[role];
}

export function roleCan(role: string | null | undefined, capability: RoleCapability): boolean {
  return roleCapabilities(role).has(capability);
}
