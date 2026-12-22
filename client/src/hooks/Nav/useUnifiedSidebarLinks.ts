import { useMemo } from 'react';
import { useAtomValue } from 'jotai';
import { Shapes } from 'lucide-react';
import { useRecoilValue } from 'recoil';
import { BarChart3, MessagesSquare, Drama, Network, Server } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useUserKeyQuery, usePersonasEnabledQuery } from 'librechat-data-provider/react-query';
import { getConfigDefaults, getEndpointField } from 'librechat-data-provider';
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
import PersonasSidebarPanel from '~/components/Personas/wiring';
import LetibotSessionsPanel from '~/components/Letibot/Sessions';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import useSideNavLinks from '~/hooks/Nav/useSideNavLinks';
import { useMindMapEnabledQuery } from '~/data-provider/MindMap/queries';
import { getRoutePanelLinks } from './routePanels';
import { useAuthContext } from '~/hooks';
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
  const sideNavLinks = useMemo(
    () => getRoutePanelLinks(location.pathname, allSideNavLinks),
    [location.pathname, allSideNavLinks],
  );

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

  const links = useMemo(() => {
    if (mindMap?.enabled !== true) {
      return baseLinks;
    }
    const mindMapLink: NavLink = {
      title: 'com_ui_mindmap',
      label: '',
      icon: Network,
      id: 'mindmap',
      onClick: () => navigate('/mindmap'),
    };
    return [...baseLinks, mindMapLink];
  }, [baseLinks, mindMap?.enabled, navigate]);

  const { data: personas } = usePersonasEnabledQuery({ enabled: !!user });
  const letibotEndpoint = useLetibotEndpoint();
  return useMemo(() => {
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
    return [...panelLinks, letibotSessionsLink];
  }, [links, personas?.enabled, letibotEndpoint]);
}
