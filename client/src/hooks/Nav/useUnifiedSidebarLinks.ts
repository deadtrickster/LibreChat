import { useMemo } from 'react';
import { useRecoilValue } from 'recoil';
import { BarChart3, MessagesSquare, Drama, Network, Server } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useUserKeyQuery, usePersonasEnabledQuery } from 'librechat-data-provider/react-query';
import { getConfigDefaults, getEndpointField } from 'librechat-data-provider';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { NavLink } from '~/common';
import { useGetEndpointsQuery, useGetStartupConfig, useInsightsAccessQuery } from '~/data-provider';
import ConversationsSection from '~/components/UnifiedSidebar/ConversationsSection';
import PersonasSidebarPanel from '~/components/Personas/wiring';
import LetibotSessionsPanel from '~/components/Letibot/Sessions';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import useSideNavLinks from '~/hooks/Nav/useSideNavLinks';
import { useMindMapEnabledQuery } from '~/data-provider/MindMap/queries';
import { getRoutePanelLinks } from './routePanels';
import { useAuthContext } from '~/hooks';
import store from '~/store';

const defaultInterface = getConfigDefaults().interface;

export default function useUnifiedSidebarLinks() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuthContext();
  /** Selector instead of the full conversation atom: the links only depend on
   * the endpoint, so parameter edits and other conversation writes stay out. */
  const endpoint = useRecoilValue(store.conversationEndpointByIndex(0)) ?? undefined;
  const { data: startupConfig } = useGetStartupConfig();
  const { data: endpointsConfig = {} as TEndpointsConfig } = useGetEndpointsQuery();

  const interfaceConfig = useMemo(
    () => startupConfig?.interface ?? defaultInterface,
    [startupConfig],
  );
  const insightsFeatureEnabled = startupConfig?.insightsEnabled === true;
  const isInsightsRoute = location.pathname.startsWith('/insights');
  const { data: insightsAccess, isLoading: isInsightsAccessLoading } = useInsightsAccessQuery(
    user?.id,
    {
      enabled: !!user && insightsFeatureEnabled && !isInsightsRoute,
    },
  );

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

  const allSideNavLinks = useSideNavLinks({
    keyProvided,
    endpoint,
    endpointType,
    interfaceConfig,
    endpointsConfig,
    includeHidePanel: false,
  });
  const sideNavLinks = useMemo(
    () => getRoutePanelLinks(location.pathname, allSideNavLinks),
    [location.pathname, allSideNavLinks],
  );

  const baseLinks = useMemo(() => {
    const conversationLink: NavLink = {
      title: 'com_ui_chat_history',
      label: '',
      icon: MessagesSquare,
      id: 'conversations',
      Component: ConversationsSection,
    };

    if (
      !insightsFeatureEnabled ||
      (!isInsightsRoute && !isInsightsAccessLoading && insightsAccess?.access !== true)
    ) {
      return [conversationLink, ...sideNavLinks];
    }

    const insightsLink: NavLink = {
      title: 'com_insights_navigation',
      label: '',
      icon: BarChart3,
      id: 'insights',
      disabled: !isInsightsRoute && isInsightsAccessLoading,
      onClick: () => {
        if (!location.pathname.startsWith('/insights')) {
          navigate('/insights');
        }
      },
    };
    const mcpIndex = sideNavLinks.findIndex((link) => link.id === 'mcp-builder');
    const nextLinks = [...sideNavLinks];
    nextLinks.splice(mcpIndex >= 0 ? mcpIndex + 1 : nextLinks.length, 0, insightsLink);

    return [conversationLink, ...nextLinks];
  }, [
    insightsAccess?.access,
    insightsFeatureEnabled,
    isInsightsAccessLoading,
    isInsightsRoute,
    location.pathname,
    navigate,
    sideNavLinks,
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
