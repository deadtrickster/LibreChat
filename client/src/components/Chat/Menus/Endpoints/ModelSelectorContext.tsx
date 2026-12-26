import React, { createContext, useContext, useState, useMemo, useCallback } from 'react';
import debounce from 'lodash/debounce';
import { EModelEndpoint, PermissionBits, isAgentsEndpoint } from 'librechat-data-provider';
import type * as t from 'librechat-data-provider';
import type { Endpoint, SelectedValues } from '~/common';
import {
  useAgentDefaultPermissionLevel,
  useSelectorEffects,
  useKeyDialog,
  useEndpoints,
  useAuthContext,
  useLocalize,
} from '~/hooks';
import { useGetEndpointsQuery, useGetFavoritesQuery, useListAgentsQuery } from '~/data-provider';
import { filterItems, filterSelectorAgents, getModelName } from './utils';
import { useModelSelectorChatContext } from './ModelSelectorChatContext';
import { useAgentsMapContext, useLiveAnnouncer } from '~/Providers';
import useSelectMention from '~/hooks/Input/useSelectMention';
import { useCatalogReady } from '~/hooks/useCatalogWarmup';
import useModelSpecs from '~/hooks/Agents/specs';
import { conversationForSelector } from '~/hooks/Endpoint/useSelectorEffects';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import { useLetibotModelProjects } from '~/data-provider/Letibot/projects';

type ModelSelectorContextType = {
  // State
  searchValue: string;
  selectedValues: SelectedValues;
  endpointSearchValues: Record<string, string>;
  searchResults: (t.TModelSpec | Endpoint)[] | null;
  // LibreChat
  modelSpecs: t.TModelSpec[];
  mappedEndpoints: Endpoint[];
  agentsMap: t.TAgentsMap | undefined;
  endpointsConfig: t.TEndpointsConfig;
  /** Read once here, for the rows whose descriptions say `{{user.name}}`. */
  viewerName?: string;
  /** The letibot endpoint and each of its session models' project, for `project/title@box`. */
  letibotProjects: { endpoint: string; byModel: Record<string, string> };

  // Functions
  endpointRequiresUserKey: (endpoint: string) => boolean;
  setSelectedValues: React.Dispatch<React.SetStateAction<SelectedValues>>;
  setSearchValue: (value: string) => void;
  setEndpointSearchValue: (endpoint: string, value: string) => void;
  handleSelectSpec: (spec: t.TModelSpec) => void;
  handleSelectEndpoint: (endpoint: Endpoint) => void;
  handleSelectModel: (endpoint: Endpoint, model: string) => void;
} & ReturnType<typeof useKeyDialog>;

const ModelSelectorContext = createContext<ModelSelectorContextType | undefined>(undefined);

const NO_SPECS: t.TModelSpec[] = [];

export function useModelSelectorContext() {
  const context = useContext(ModelSelectorContext);
  if (context === undefined) {
    throw new Error('useModelSelectorContext must be used within a ModelSelectorProvider');
  }
  return context;
}

interface ModelSelectorProviderProps {
  children: React.ReactNode;
  startupConfig: t.TStartupConfig | undefined;
}

export function ModelSelectorProvider({ children, startupConfig }: ModelSelectorProviderProps) {
  const agentsReady = useCatalogReady('agents');
  const agentsMap = useAgentsMapContext();
  const { data: endpointsConfig } = useGetEndpointsQuery();
  const letibotEndpoint = useLetibotEndpoint();
  const { data: letibotByModel } = useLetibotModelProjects(letibotEndpoint);
  const letibotProjects = useMemo(
    () => ({ endpoint: letibotEndpoint, byModel: letibotByModel ?? {} }),
    [letibotEndpoint, letibotByModel],
  );
  const { endpoint, model, spec, agent_id, getConversation, newConversation, only, onSelectModel } =
    useModelSelectorChatContext();
  const localize = useLocalize();
  const viewerName = useAuthContext().user?.name;
  const { announcePolite } = useLiveAnnouncer();
  const configuredSpecs = useModelSpecs(startupConfig);
  /** A host that stores only an endpoint and a model has no use for a spec. */
  const modelSpecs = only ? NO_SPECS : configuredSpecs;

  const permissionLevel = useAgentDefaultPermissionLevel();
  /**
   * Always query the VIEW scope so this shares one cache entry (and one paginated walk)
   * with `useAgentsMap` and `useMentions`. Asking for EDIT here spawned a second full
   * fetch under its own key, holding a duplicate copy of the whole agent list. The
   * marketplace's "my agents" framing is preserved by filtering on `isEditable`, which
   * the list endpoint resolves from the same ACL read it already performs. Agents the
   * user pinned stay in the list too, so a pinned shared agent can be picked here.
   */
  const agentsAllowed =
    !!endpointsConfig?.[EModelEndpoint.agents] && (!only || only.includes(EModelEndpoint.agents));
  const wantsEditableOnly = permissionLevel === PermissionBits.EDIT;
  const needsPinnedAgents = wantsEditableOnly && agentsReady && agentsAllowed;
  const { data: favoritesQueryData } = useGetFavoritesQuery({ enabled: needsPinnedAgents });
  const favorites = needsPinnedAgents ? favoritesQueryData : undefined;
  const pinnedAgentIdsKey = useMemo(() => {
    if (!Array.isArray(favorites)) {
      return '';
    }
    const ids = Array.from(
      new Set(
        favorites
          .map((favorite) => favorite?.agentId)
          .filter((agentId): agentId is string => !!agentId),
      ),
    ).sort();
    return JSON.stringify(ids);
  }, [favorites]);
  const pinnedAgentIds = useMemo(
    () => new Set<string>(pinnedAgentIdsKey ? (JSON.parse(pinnedAgentIdsKey) as string[]) : []),
    [pinnedAgentIdsKey],
  );
  const selectAgents = useCallback(
    (data: t.AgentListResponse) =>
      filterSelectorAgents(data?.data, { editableOnly: wantsEditableOnly, pinnedAgentIds }),
    [wantsEditableOnly, pinnedAgentIds],
  );
  const agentsQuery = useListAgentsQuery(
    { requiredPermission: PermissionBits.VIEW },
    { select: selectAgents, enabled: agentsReady },
  );

  const { mappedEndpoints, endpointRequiresUserKey } = useEndpoints({
    agents: agentsQuery.data ?? null,
    agentsQuery,
    startupConfig,
    endpointsConfig,
    only,
  });

  const getModelDisplayName = useCallback(
    (endpoint: Endpoint, model: string): string => {
      const customName = getModelName(endpoint, model);
      if (customName != null) {
        return customName;
      }

      if (isAgentsEndpoint(endpoint.value)) {
        return agentsMap?.[model]?.name ?? model;
      }

      return model;
    },
    [agentsMap],
  );

  const { onSelectEndpoint, onSelectSpec } = useSelectMention({
    // presets,
    modelSpecs,
    getConversation,
    endpointsConfig,
    newConversation,
    returnHandlers: true,
  });

  // State
  const [selectedValues, setSelectedValues] = useState<SelectedValues>(() => {
    let initialModel = model || '';
    if (isAgentsEndpoint(endpoint) && agent_id) {
      initialModel = agent_id;
    }
    return {
      endpoint: endpoint || '',
      model: initialModel,
      modelSpec: spec || '',
    };
  });
  useSelectorEffects({
    agentsMap,
    conversation: conversationForSelector({
      endpoint: endpoint as t.EModelEndpoint | null | undefined,
      model,
      spec,
      agent_id,
    }),
    setSelectedValues,
  });

  const [searchValue, setSearchValueState] = useState('');
  const [endpointSearchValues, setEndpointSearchValues] = useState<Record<string, string>>({});

  const keyProps = useKeyDialog();

  /** Memoized search results */
  const searchResults = useMemo(() => {
    if (!searchValue) {
      return null;
    }
    const allItems = [...modelSpecs, ...mappedEndpoints];
    return filterItems(allItems, searchValue, agentsMap, localize, letibotProjects);
  }, [searchValue, modelSpecs, mappedEndpoints, agentsMap, localize, letibotProjects]);

  const setDebouncedSearchValue = useMemo(
    () =>
      debounce((value: string) => {
        setSearchValueState(value);
      }, 200),
    [],
  );
  const setEndpointSearchValue = useCallback((endpoint: string, value: string) => {
    setEndpointSearchValues((prev) => ({
      ...prev,
      [endpoint]: value,
    }));
  }, []);

  const handleSelectSpec = useCallback(
    (spec: t.TModelSpec) => {
      let model = spec.preset.model ?? null;
      onSelectSpec?.(spec);
      /** Specs arrive with `preset.endpoint` materialized at config load. */
      const endpoint = spec.preset.endpoint ?? null;
      if (isAgentsEndpoint(endpoint)) {
        model = spec.preset.agent_id ?? '';
      }
      setSelectedValues({
        endpoint,
        model,
        modelSpec: spec.name,
      });
    },
    [onSelectSpec],
  );

  /**
   * A provider the server has marked out takes no new chat: the row already states why, and a
   * click says so out loud rather than selecting a model that would fail the same way.
   */
  const refuseUnavailable = useCallback(
    (endpoint: Endpoint) => {
      if (endpoint.availability?.unavailable !== true) {
        return false;
      }
      announcePolite({
        message: localize('com_endpoint_unavailable_pick_another', { 0: endpoint.label }),
        isStatus: true,
      });
      return true;
    },
    [announcePolite, localize],
  );

  const handleSelectEndpoint = useCallback(
    (endpoint: Endpoint) => {
      if (refuseUnavailable(endpoint)) {
        return;
      }
      /** A host that needs a model cannot take an endpoint on its own. */
      if (onSelectModel) {
        return;
      }
      if (!endpoint.hasModels) {
        if (endpoint.value) {
          onSelectEndpoint?.(endpoint.value);
        }
        setSelectedValues({
          endpoint: endpoint.value,
          model: '',
          modelSpec: '',
        });
      }
    },
    [onSelectEndpoint, onSelectModel, refuseUnavailable],
  );

  const handleSelectModel = useCallback(
    (endpoint: Endpoint, model: string) => {
      if (refuseUnavailable(endpoint)) {
        return;
      }
      if (onSelectModel) {
        onSelectModel(endpoint.value, model);
      } else if (isAgentsEndpoint(endpoint.value)) {
        onSelectEndpoint?.(endpoint.value, {
          agent_id: model,
          model: agentsMap?.[model]?.model ?? '',
        });
      } else if (endpoint.value) {
        onSelectEndpoint?.(endpoint.value, { model });
      }
      setSelectedValues({
        endpoint: endpoint.value,
        model,
        modelSpec: '',
      });

      const modelDisplayName = getModelDisplayName(endpoint, model);
      const announcement = localize('com_ui_model_selected', { 0: modelDisplayName });
      announcePolite({ message: announcement, isStatus: true });
    },
    [
      agentsMap,
      announcePolite,
      getModelDisplayName,
      localize,
      onSelectEndpoint,
      onSelectModel,
      refuseUnavailable,
    ],
  );

  const value = useMemo(
    () => ({
      searchValue,
      searchResults,
      selectedValues,
      endpointSearchValues,
      agentsMap,
      modelSpecs,
      mappedEndpoints,
      endpointsConfig,
      viewerName,
      letibotProjects,
      handleSelectSpec,
      handleSelectModel,
      setSelectedValues,
      handleSelectEndpoint,
      setEndpointSearchValue,
      endpointRequiresUserKey,
      setSearchValue: setDebouncedSearchValue,
      ...keyProps,
    }),
    [
      searchValue,
      searchResults,
      selectedValues,
      endpointSearchValues,
      agentsMap,
      modelSpecs,
      mappedEndpoints,
      endpointsConfig,
      viewerName,
      letibotProjects,
      handleSelectSpec,
      handleSelectModel,
      setSelectedValues,
      handleSelectEndpoint,
      setEndpointSearchValue,
      endpointRequiresUserKey,
      setDebouncedSearchValue,
      keyProps,
    ],
  );

  return <ModelSelectorContext.Provider value={value}>{children}</ModelSelectorContext.Provider>;
}
