import { useEffect, useMemo, useRef } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { Shapes } from 'lucide-react';
import { useRecoilValue } from 'recoil';
import { SectionIcons } from '@librechat/client';
import {
  BookOpen,
  ClipboardList,
  Hash,
  Drama,
  Network,
  Server,
} from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useUserKeyQuery, usePersonasEnabledQuery } from 'librechat-data-provider/react-query';
import { EModelEndpoint, getConfigDefaults, getEndpointField } from 'librechat-data-provider';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { NavLink } from '~/common';
import {
  sidebarPresentationAtom,
  resolveSidebarPresentation,
  resolveConfiguredSidebarPresentation,
} from '~/store/sidebarPresentation';
import { useGetEndpointsQuery, useGetStartupConfig, useInsightsAccessQuery } from '~/data-provider';
import useLibraryAccess, { LIBRARY_PATH } from '~/components/Exhibit/library/access';
import ConversationsSection from '~/components/UnifiedSidebar/ConversationsSection';
import { insightsAvailable } from '~/components/Insights/available';
import { leaveGuardAtom } from '~/components/Workspace/Page/guard';
import { toPanelLinks, toWorkspaceLinks } from './workspaceLinks';
import { useAuthContext, useProjectsAccess } from '~/hooks';
import PersonasSidebarPanel from '~/components/Personas/wiring';
import LetibotSessionsPanel from '~/components/Letibot/Sessions';
import ArtifactsGalleryPanel from '~/components/ArtifactsGallery/Panel';
import LetibotRoomsPanel from '~/components/Letibot/Rooms/Panel';
import LetibotBoardsPanel from '~/components/Letibot/Boards/Panel';
import LetibotProjectsPanel from '~/components/Letibot/Projects/Panel';
import { useLetibotProjectsQuery } from '~/data-provider/Letibot/projects';
import { useLetibotRoomsQuery, roomRefusal } from '~/data-provider/Letibot/rooms';
import { useLetibotSeatsQuery, seatRefusal } from '~/data-provider/Letibot/seats';
import LetibotAttentionPanel from '~/components/Letibot/Attention/Panel';
import LetibotAttentionIcon from '~/components/Letibot/Attention/Icon';
import { useLetibotAttentionQuery } from '~/data-provider/Letibot/attention';
import { activePanelAtom } from '~/Providers/ActivePanelContext';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import useSideNavLinks from '~/hooks/Nav/useSideNavLinks';
import { ProjectIcon } from '~/components/Projects/icon';
import { lazyWithRecovery } from '~/lib/assets/lazy';
import { useMindMapEnabledQuery } from '~/data-provider/MindMap/queries';
import { useLibraryEnabledQuery } from '~/components/Library/api';
import store from '~/store';

const WorkspaceChats = lazyWithRecovery(() => import('~/components/Workspace/Chats'));
const WorkspaceAgents = lazyWithRecovery(() => import('~/components/Workspace/Agents'));
/** One component for both presentations: tiles on its page, a compact list in the panel. */
const ProjectsPanel = lazyWithRecovery(() => import('~/components/Projects/ProjectsView'));
const Insights = lazyWithRecovery(() => import('~/components/Insights'));
const workspaceTitles: Record<string, NavLink['title']> = {
  agents: 'com_ui_agents',
};

const defaultInterface = getConfigDefaults().interface;

export default function useUnifiedSidebarLinks() {
  const navigate = useNavigate();
  const presentationPreference = useAtomValue(sidebarPresentationAtom);
  const location = useLocation();
  const guard = useAtomValue(leaveGuardAtom);
  const { user } = useAuthContext();
  const { canUse: canUseProjects } = useProjectsAccess();
  const { canUse: canUseLibrary } = useLibraryAccess();
  /** Selector instead of the full conversation atom: the links only depend on
   * the endpoint, so parameter edits and other conversation writes stay out. */
  const endpoint = useRecoilValue(store.conversationEndpointByIndex(0)) ?? undefined;
  const { data: startupConfig, isSuccess: isStartupConfigReady } = useGetStartupConfig();
  const { data: endpointsConfig = {} as TEndpointsConfig } = useGetEndpointsQuery();

  const interfaceConfig = useMemo(
    () => startupConfig?.interface ?? defaultInterface,
    [startupConfig],
  );
  const configuredPresentation = resolveConfiguredSidebarPresentation(
    startupConfig?.interface?.sidebarPresentation,
    isStartupConfigReady || startupConfig != null,
  );
  const presentation = resolveSidebarPresentation(presentationPreference, configuredPresentation);
  const insightsFeatureEnabled = insightsAvailable(startupConfig, user?.role);
  const {
    data: insightsAccess,
    error: insightsAccessError,
    isLoading: isInsightsAccessLoading,
    isError: isInsightsAccessError,
  } = useInsightsAccessQuery(user?.id, {
    enabled: !!user && insightsFeatureEnabled,
  });

  const { data: mindMap } = useMindMapEnabledQuery(!!user);

  const endpointType = useMemo(
    () => getEndpointField(endpointsConfig, endpoint, 'type'),
    [endpoint, endpointsConfig],
  );

  const userProvidesKey = useMemo(
    () => !!(endpointsConfig?.[endpoint ?? '']?.userProvide ?? false),
    [endpointsConfig, endpoint],
  );

  const { data: keyExpiry = { expiresAt: undefined } } = useUserKeyQuery(endpoint ?? '');

  const keyProvided = useMemo(
    () => (userProvidesKey ? !!(keyExpiry.expiresAt ?? '') : true),
    [keyExpiry.expiresAt, userProvidesKey],
  );

  const sideNavLinks = useSideNavLinks({
    keyProvided,
    endpoint,
    endpointType,
    interfaceConfig,
    endpointsConfig,
    includeHidePanel: false,
    workspace: presentation === 'workspace',
  });
  const baseLinks = useMemo(() => {
    const conversationLink: NavLink = {
      title: 'com_ui_chats',
      label: '',
      icon: SectionIcons.chats,
      id: 'conversations',
      Component: presentation === 'workspace' ? WorkspaceChats : ConversationsSection,
    };
    /** Projects sit beside Chats. On a page the link opens `/workspace/projects`, which
     *  serves the same component in either presentation. */
    const leading: NavLink[] = canUseProjects
      ? [
          conversationLink,
          {
            title: 'com_ui_projects',
            label: '',
            icon: ProjectIcon,
            id: 'projects',
            Component: ProjectsPanel,
          },
        ]
      : [conversationLink];
    if (canUseLibrary) {
      /** A page in either presentation: its tab and search are in the address. */
      leading.push({
        title: 'com_ui_exhibits',
        label: '',
        icon: Shapes,
        id: 'artifacts',
        navigates: true,
        onClick: () => navigate(LIBRARY_PATH),
      });
    }

    /** An answer that grants nothing, or a 403 or 404, removes the section; any other failed
     *  lookup keeps it, and Insights itself offers the retry. */
    const status = (insightsAccessError as { response?: { status?: number } } | null)?.response
      ?.status;
    const refused =
      !isInsightsAccessLoading &&
      (isInsightsAccessError ? status === 403 || status === 404 : insightsAccess?.access !== true);
    if (!insightsFeatureEnabled || refused) {
      return [...leading, ...sideNavLinks];
    }

    const insightsLink: NavLink = {
      title: 'com_insights_navigation',
      label: '',
      icon: SectionIcons.insights,
      id: 'insights',
      disabled: isInsightsAccessLoading,
      Component: Insights,
    };
    const mcpIndex = sideNavLinks.findIndex((link) => link.id === 'mcp-builder');
    const nextLinks = [...sideNavLinks];
    nextLinks.splice(mcpIndex >= 0 ? mcpIndex + 1 : nextLinks.length, 0, insightsLink);

    return [...leading, ...nextLinks];
  }, [
    canUseProjects,
    canUseLibrary,
    navigate,
    insightsAccess?.access,
    insightsFeatureEnabled,
    isInsightsAccessLoading,
    isInsightsAccessError,
    insightsAccessError,
    sideNavLinks,
    presentation,
  ]);

  const { data: library } = useLibraryEnabledQuery(!!user);
  const links = useMemo(() => {
    const libraryLink: NavLink = {
      title: 'com_library_title',
      label: '',
      icon: BookOpen,
      id: 'library',
      onClick: () => navigate('/library'),
    };
    /* Artifacts across chats sit next to the chats themselves. */
    const artifactsLink: NavLink = {
      title: 'com_ui_artifacts',
      label: '',
      icon: Shapes,
      id: 'artifacts-gallery',
      Component: ArtifactsGalleryPanel,
    };
    const withArtifacts = [baseLinks[0], artifactsLink, ...baseLinks.slice(1)];
    const withLibrary = library?.enabled === true ? [...withArtifacts, libraryLink] : withArtifacts;
    if (mindMap?.enabled !== true) {
      return withLibrary;
    }
    const mindMapLink: NavLink = {
      title: 'com_ui_mindmap',
      label: '',
      icon: Network,
      id: 'mindmap',
      onClick: () => navigate('/mindmap'),
    };
    return [...withLibrary, mindMapLink];
  }, [baseLinks, mindMap?.enabled, library?.enabled, navigate]);

  const { data: personas } = usePersonasEnabledQuery({ enabled: !!user });
  const letibotEndpoint = useLetibotEndpoint();
  /**
   * The box's rooms belong to its owner and to nobody else, and the only thing that says which one
   * the caller is, is head-api. So the area is added once that read has answered — the same read
   * carries the unread counts — and a key answered `403 not_owner` gets no area at all, rather than
   * an empty one. Any other refusal is the box's own fault: a coordinator that is not answering
   * leaves the area in place, saying so, instead of vanishing because the box was briefly down.
   */
  const letibotRooms = useLetibotRoomsQuery(letibotEndpoint, {
    enabled: letibotEndpoint !== '',
  });
  /**
   * Whose key this is, as the head last answered it, latched. Read off the flags of a single fetch it
   * cannot be: a failed read has no data to fall back on, so between a refetch starting and answering
   * neither `isSuccess` nor `isError` holds, the area is taken out of the rail, the panel under it
   * unmounts, and the remount refetches - which is a request storm against a room that is already not
   * answering (measured: one list read and one stream every 60ms, with the panel blinking). Any other
   * refusal, including no coordinator at the socket, leaves the area where it was, saying so. A new
   * head is a new answer: the latch starts over with the endpoint rather than carrying the last one.
   */
  const letibotRoomsAnswer = useRef({ endpoint: '', offered: false });
  if (letibotRoomsAnswer.current.endpoint !== letibotEndpoint) {
    letibotRoomsAnswer.current = { endpoint: letibotEndpoint, offered: false };
  }
  if (letibotRooms.isSuccess === true) {
    letibotRoomsAnswer.current.offered = true;
  } else if (letibotRooms.isError === true) {
    letibotRoomsAnswer.current.offered = roomRefusal(letibotRooms.error).code !== 'not_owner';
  }
  const letibotRoomsOffered = letibotEndpoint !== '' && letibotRoomsAnswer.current.offered;
  /**
   * The seats belong to the owner too, and the latch is the same one the rooms area uses: a key
   * answered `not_owner` gets no area, any other refusal leaves it in place saying so, and a new
   * head starts the answer over rather than carrying the last one.
   */
  const letibotSeats = useLetibotSeatsQuery(letibotEndpoint, {
    enabled: letibotEndpoint !== '',
  });
  const letibotSeatsAnswer = useRef({ endpoint: '', offered: false });
  if (letibotSeatsAnswer.current.endpoint !== letibotEndpoint) {
    letibotSeatsAnswer.current = { endpoint: letibotEndpoint, offered: false };
  }
  if (letibotSeats.isSuccess === true) {
    letibotSeatsAnswer.current.offered = true;
  } else if (letibotSeats.isError === true) {
    letibotSeatsAnswer.current.offered = seatRefusal(letibotSeats.error).code !== 'not_owner';
  }
  const letibotBoardsOffered = letibotEndpoint !== '' && letibotSeatsAnswer.current.offered;
  /**
   * Projects are offered once the head has answered the list: a key that is not the owner's and a
   * head too old to have projects (404) get no area; another refusal leaves it as it was.
   */
  const letibotProjects = useLetibotProjectsQuery(letibotEndpoint, {
    enabled: letibotEndpoint !== '',
  });
  const letibotProjectsAnswer = useRef({ endpoint: '', offered: false });
  if (letibotProjectsAnswer.current.endpoint !== letibotEndpoint) {
    letibotProjectsAnswer.current = { endpoint: letibotEndpoint, offered: false };
  }
  if (letibotProjects.isSuccess === true) {
    letibotProjectsAnswer.current.offered = true;
  } else if (letibotProjects.isError === true) {
    const status = (letibotProjects.error as { response?: { status?: number } } | null)?.response
      ?.status;
    if (status === 404 || seatRefusal(letibotProjects.error).code === 'not_owner') {
      letibotProjectsAnswer.current.offered = false;
    }
  }
  const letibotProjectsOffered = letibotEndpoint !== '' && letibotProjectsAnswer.current.offered;
  /**
   * The "waiting on me" list, latched the same way: a key the head answers `not_owner` gets no list,
   * and a head too old to have one (`no_attention`) gets none either.
   */
  const letibotAttention = useLetibotAttentionQuery(letibotEndpoint, {
    enabled: letibotEndpoint !== '',
  });
  const letibotAttentionAnswer = useRef({ endpoint: '', offered: false });
  if (letibotAttentionAnswer.current.endpoint !== letibotEndpoint) {
    letibotAttentionAnswer.current = { endpoint: letibotEndpoint, offered: false };
  }
  if (letibotAttention.isSuccess === true) {
    letibotAttentionAnswer.current.offered = true;
  } else if (letibotAttention.isError === true) {
    const code = roomRefusal(letibotAttention.error).code;
    letibotAttentionAnswer.current.offered = code !== 'not_owner' && code !== 'no_attention';
  }
  const letibotAttentionOffered = letibotEndpoint !== '' && letibotAttentionAnswer.current.offered;
  useAttentionDeepLink(letibotAttentionOffered);
  const all = useMemo(() => {
    const personasLink: NavLink = {
      title: 'com_ui_personas',
      label: '',
      icon: Drama,
      id: 'personas',
      Component: PersonasSidebarPanel,
    };
    const panelLinks =
      personas?.enabled === true ? [links[0], personasLink, ...links.slice(1)] : links;
    if (letibotEndpoint === '') {
      return panelLinks;
    }
    /** One link for the user's head, not one per endpoint: the panel lists every machine it knows. */
    const letibotSessionsLink: NavLink = {
      title: 'com_ui_letibot_sessions',
      label: '',
      icon: Server,
      id: 'letibot-sessions',
      Component: LetibotSessionsPanel,
    };
    /** First after the chats: what waits on the operator is what a glance at the phone is for. */
    const attentionLinks: NavLink[] = letibotAttentionOffered
      ? [
          {
            title: 'com_ui_letibot_attention',
            label: '',
            icon: LetibotAttentionIcon,
            id: 'letibot-attention',
            Component: LetibotAttentionPanel,
          },
        ]
      : [];
    /** Before the sessions: a project is what the operator switches between, not a box. */
    const projectLinks: NavLink[] = letibotProjectsOffered
      ? [
          {
            title: 'com_ui_letibot_projects',
            label: '',
            icon: ProjectIcon,
            id: 'letibot-projects',
            Component: LetibotProjectsPanel,
          },
        ]
      : [];
    const withSessions = [
      ...panelLinks.slice(0, 1),
      ...attentionLinks,
      ...panelLinks.slice(1),
      ...projectLinks,
      letibotSessionsLink,
    ];
    if (!letibotRoomsOffered && !letibotBoardsOffered) {
      return withSessions;
    }
    const withRooms = letibotRoomsOffered
      ? [
          ...withSessions,
          {
            title: 'com_ui_letibot_rooms',
            label: '',
            icon: Hash,
            id: 'letibot-rooms',
            Component: LetibotRoomsPanel,
          } as NavLink,
        ]
      : withSessions;
    if (!letibotBoardsOffered) {
      return withRooms;
    }
    const letibotBoardsLink: NavLink = {
      title: 'com_ui_letibot_boards',
      label: '',
      icon: ClipboardList,
      id: 'letibot-boards',
      Component: LetibotBoardsPanel,
    };
    return [...withRooms, letibotBoardsLink];
  }, [
    links,
    personas?.enabled,
    letibotEndpoint,
    letibotRoomsOffered,
    letibotBoardsOffered,
    letibotAttentionOffered,
    letibotProjectsOffered,
  ]);
  const menuLinks = useMemo(
    () =>
      all
        .filter((link) => !HIDDEN_ENTRIES.has(link.id))
        .map((link) => (MENU_PANELS.has(link.id) ? { ...link, inMenu: true } : link)),
    [all],
  );
  return useMemo(() => {
    if (presentation !== 'workspace') {
      return toPanelLinks(menuLinks, guard);
    }
    return toWorkspaceLinks(menuLinks, {
      guard,
      pathname: location.pathname,
      search: location.search,
      navigate,
      section: (link) => ({
        ...link,
        title: workspaceTitles[link.id] ?? link.title,
        Component: link.id === 'agents' ? WorkspaceAgents : link.Component,
      }),
    });
  }, [guard, menuLinks, presentation, location.pathname, location.search, navigate]);
}

/** Builder and library panels the account menu opens, so the rail keeps the daily ones. */
export const MENU_PANELS = new Set<string>([
  EModelEndpoint.agents,
  'skills',
  'prompts',
  'mcp-builder',
  'personas',
]);

/** Entries with a letibot counterpart in the rail: `letibot-projects` for `projects`, the
 *  artifacts gallery for the `artifacts` library page. Their pages stay routable. */
export const HIDDEN_ENTRIES = new Set<string>(['projects', 'artifacts']);

/** The panel a push opens: `?panel=letibot-attention` selects the list, opens the sidebar, and goes. */
export const ATTENTION_PANEL_PARAM = 'letibot-attention';

function useAttentionDeepLink(offered: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const setActive = useSetAtom(activePanelAtom);
  const { setSidebarOpen } = useSidebarToggle();
  useEffect(() => {
    if (!offered) {
      return;
    }
    const params = new URLSearchParams(location.search);
    if (params.get('panel') !== ATTENTION_PANEL_PARAM) {
      return;
    }
    setActive(ATTENTION_PANEL_PARAM);
    setSidebarOpen(true);
    params.delete('panel');
    const rest = params.toString();
    navigate(`${location.pathname}${rest === '' ? '' : `?${rest}`}`, { replace: true });
  }, [offered, location.pathname, location.search, navigate, setActive, setSidebarOpen]);
}
