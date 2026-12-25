import React, { useEffect, useMemo, useCallback } from 'react';
import { Skeleton, TooltipAnchor, useMediaQuery } from '@librechat/client';
import { useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import {
  LETIBOT_ENDPOINT,
  QueryKeys,
  isAgentsEndpoint,
  isAssistantsEndpoint,
} from 'librechat-data-provider';
import type { ModelSelectorProps } from '~/common';
import {
  renderModelSpecs,
  renderEndpoints,
  renderSearchResults,
  renderCustomGroups,
} from './components';
import { projectHandle, sessionTitle } from '~/data-provider/Letibot/projects';
import { ModelSelectorProvider, useModelSelectorContext } from './ModelSelectorContext';
import { useShortcutAriaKey, useShortcutHint } from '~/hooks/useKeyboardShortcuts';
import { ModelSelectorChatProvider, useModelSelectorChatContext } from './ModelSelectorChatContext';
import { getSelectedIcon, getDisplayValue } from './utils';
import { activateCatalog } from '~/hooks/useCatalogWarmup';
import { refreshEndpointModels } from '~/data-provider';
import { CustomMenu as Menu } from './CustomMenu';
import { isModelSelectorShown } from './shown';
import DialogManager from './DialogManager';
import LetibotSessionItems from './components/LetibotSessionItems';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

function activateSelectorCatalogs(open: boolean) {
  if (!open) return;
  activateCatalog('models');
  activateCatalog('agents');
}

/** How the selector presents itself as a field of a form, where the chat header's own
 *  identity (its shortcut, its test id, its hug-the-content width) does not apply. */
export interface ModelSelectorField {
  /** The trigger's id, so a label can point at it. */
  id: string;
  invalid?: boolean;
  describedBy?: string;
  /** The id of the visible label beside the field. The trigger is then named by that
   *  label and its own current value, the way a form select is. */
  labelledBy?: string;
  /** Extra classes for the selector's popovers, the endpoint list and its submenus. */
  popoverClassName?: string;
}

export function ModelSelectorContent({
  field,
  resolving = false,
}: {
  field?: ModelSelectorField;
  resolving?: boolean;
} = {}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const modelSelectorAriaKey = useShortcutAriaKey('openModelSelector');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [cachedWidth, setCachedWidth] = useState<number | null>(() =>
    field ? null : readTriggerWidth(),
  );

  const {
    // LibreChat
    agentsMap,
    modelSpecs,
    mappedEndpoints,
    endpointsConfig,
    letibotProjects,
    // State
    searchValue,
    searchResults,
    selectedValues,
    // Functions
    setSearchValue,
    setSelectedValues,
    // Dialog
    keyDialogOpen,
    onOpenChange,
    keyDialogEndpoint,
  } = useModelSelectorContext();

  const selectedEndpoint = selectedValues.endpoint;
  /**
   * A letibot chat's model IS the session, so this control picks the session and says so: the
   * chips beside it are the only things in the header that name a model and a mode.
   */
  const selectorLabel =
    selectedEndpoint === LETIBOT_ENDPOINT
      ? localize('com_ui_letibot_session')
      : localize('com_ui_select_model');
  const modelSelectorHint = useShortcutHint('openModelSelector', selectorLabel);
  /**
   * The endpoint's model list can change while the page is open (a model exposed, renamed
   * or removed upstream), so opening the selector or returning to the window asks again.
   */
  const refreshModels = useCallback(() => {
    if (
      !selectedEndpoint ||
      isAgentsEndpoint(selectedEndpoint) ||
      isAssistantsEndpoint(selectedEndpoint)
    ) {
      return;
    }
    void refreshEndpointModels(queryClient, selectedEndpoint);
  }, [queryClient, selectedEndpoint]);

  useEffect(() => {
    window.addEventListener('focus', refreshModels);
    return () => window.removeEventListener('focus', refreshModels);
  }, [refreshModels]);

  const selectedIcon = useMemo(
    () =>
      getSelectedIcon({
        mappedEndpoints: mappedEndpoints ?? [],
        selectedValues,
        modelSpecs,
        endpointsConfig,
        agentsMap,
      }),
    [mappedEndpoints, selectedValues, modelSpecs, endpointsConfig, agentsMap],
  );
  const selectedDisplayValue = useMemo(
    () =>
      getDisplayValue({
        localize,
        lang,
        agentsMap,
        modelSpecs,
        selectedValues,
        mappedEndpoints,
      }),
    [localize, lang, agentsMap, modelSpecs, selectedValues, mappedEndpoints],
  );

  /** The placeholder is the session's own word on a letibot chat: "Session", not "Select a model". */
  let displayValue =
    selectedDisplayValue === localize('com_ui_select_model') ? selectorLabel : selectedDisplayValue;
  if (
    letibotProjects != null &&
    selectedValues.model &&
    displayValue === selectedValues.model &&
    selectedEndpoint === letibotProjects.endpoint
  ) {
    displayValue = projectHandle(displayValue, letibotProjects.byModel[displayValue]);
  }
  /* A phone header has room for the session title only: the project and box stay in the tooltip
     and the menu. */
  const narrow = useMediaQuery('(max-width: 767px)');
  const { conversationId: routeId } = useParams();
  /* A new chat's landing already shows the model's mark; a phone header has one already. */
  const hideIcon = narrow || routeId == null || routeId === 'new';
  const fullValue = displayValue;
  if (narrow && letibotProjects != null && selectedEndpoint === letibotProjects.endpoint) {
    displayValue = sessionTitle(displayValue);
  }

  const trigger = (
    <TooltipAnchor
      aria-label={selectorLabel}
      description={modelSelectorHint}
      render={
        <button
          data-testid="model-selector-button"
          aria-keyshortcuts={modelSelectorAriaKey}
          className="letibot-ident border-border-light bg-presentation text-text-primary hover:bg-surface-active-alt rounded-theme-control flex h-9 max-w-full items-center gap-2 border px-3 py-2 text-sm max-lg:h-10"
          aria-label={selectorLabel}
          aria-busy={loading || undefined}
        >
          {/* One mark per screen: the chip's width goes to the model's name. */}
          {!hideIcon && selectedIcon && React.isValidElement(selectedIcon) && (
            <div className="flex shrink-0 items-center justify-center overflow-hidden">
              {selectedIcon}
            </div>
          )}
          {loading ? (
            <Skeleton
              data-testid="model-selector-loading"
              aria-hidden="true"
              className="h-3.5 w-20 shrink-0 rounded"
            />
          ) : (
            <span
              className="truncate text-start"
              title={fullValue !== displayValue ? fullValue : undefined}
            >
              {displayValue}
            </span>
          )}
        </button>
      }
    />
  );

  return (
    <div
      style={showSkeleton && cachedWidth != null ? { width: `${cachedWidth}px` } : undefined}
      className={cn(
        'relative flex min-w-0 flex-col gap-2',
        field ? 'w-full' : 'max-w-[60vw] sm:max-w-xs',
        showSkeleton && cachedWidth == null && 'sm:min-w-[8.5rem]',
      )}
    >
      <Menu
        onOpenChange={(open) => {
          activateSelectorCatalogs(open);
          if (open) {
            refreshModels();
            /* A provider marked out can have come back since the last poll: the picker reads the
             * endpoint config afresh when it opens, so a healed one is selectable at once. */
            void queryClient.invalidateQueries([QueryKeys.endpoints]);
          }
        }}
        values={selectedValues}
        onValuesChange={(values: Record<string, any>) => {
          setSelectedValues({
            endpoint: values.endpoint || '',
            model: values.model || '',
            modelSpec: values.modelSpec || '',
          });
        }}
        onSearch={(value) => setSearchValue(value)}
        listRole={searchResults ? 'listbox' : 'tree'}
        combobox={<input id={field ? `${field.id}-search` : 'model-search'} placeholder=" " />}
        comboboxLabel={localize('com_endpoint_search_models')}
        trigger={trigger}
      >
        {selectedEndpoint === LETIBOT_ENDPOINT && selectedValues.model ? (
          <LetibotSessionItems session={displayValue} />
        ) : null}
        {searchResults ? (
          renderSearchResults(searchResults, localize, searchValue)
        ) : (
          <>
            {/* Render ungrouped modelSpecs (no group field) */}
            {renderModelSpecs(
              modelSpecs?.filter((spec) => !spec.group) || [],
              selectedValues.modelSpec || '',
            )}
            {/* Render endpoints (will include grouped specs matching endpoint names) */}
            {renderEndpoints(mappedEndpoints ?? [])}
            {/* Render custom groups (specs with group field not matching any endpoint) */}
            {renderCustomGroups(modelSpecs || [], mappedEndpoints ?? [])}
          </>
        )}
      </Menu>
      <DialogManager
        keyDialogOpen={keyDialogOpen}
        onOpenChange={onOpenChange}
        endpointsConfig={endpointsConfig || {}}
        keyDialogEndpoint={keyDialogEndpoint || undefined}
      />
    </div>
  );
}

function ChatModelSelectorContent({ startupConfig }: ModelSelectorProps) {
  const { conversationId: routeConversationId } = useParams();
  const startupQuery = useGetStartupConfig();
  const endpointsQuery = useGetEndpointsQuery();
  const {
    endpoint: chatEndpoint,
    model: chatModel,
    spec: chatSpec,
    agent_id: chatAgentId,
  } = useModelSelectorChatContext();
  const { selectedValues, mappedEndpoints, modelSpecs, agentsMap } = useModelSelectorContext();
  const rolesFetching = useIsFetching({ queryKey: [QueryKeys.roles] }) > 0;
  /** A refetch of a loaded catalog has nothing left to settle, and neither has another endpoint's. */
  const modelsFetching =
    useIsFetching({
      queryKey: [QueryKeys.models, ...(selectedValues.endpoint ? [selectedValues.endpoint] : [])],
      predicate: (query) => query.state.data === undefined,
    }) > 0;
  const isConcreteRoute =
    routeConversationId != null &&
    routeConversationId !== '' &&
    routeConversationId !== Constants.NEW_CONVO;
  const convoFetching =
    useIsFetching({
      queryKey: [QueryKeys.conversation, routeConversationId ?? ''],
    }) > 0;
  const chatSelection = useMemo(() => {
    let resolvedChatModel = chatModel || '';
    if (isAgentsEndpoint(chatEndpoint) && chatAgentId) {
      resolvedChatModel = chatAgentId;
    }
    return {
      endpoint: chatEndpoint || '',
      model: resolvedChatModel,
      modelSpec: chatSpec || '',
    };
  }, [chatEndpoint, chatModel, chatSpec, chatAgentId]);

  const resolving = isModelSelectorResolving({
    selectedValues,
    chatSelection,
    mappedEndpoints: mappedEndpoints ?? [],
    modelSpecs: modelSpecs ?? [],
    agentsMap,
    startupLoading:
      startupConfig == null && startupQuery.isLoading && startupQuery.failureCount === 0,
    endpointsLoading: endpointsQuery.isLoading && endpointsQuery.failureCount === 0,
    rolesFetching,
    modelsFetching,
    routeConversationPending: isConcreteRoute && convoFetching,
  });

  return <ModelSelectorContent resolving={resolving} />;
}

export default function ModelSelector({ startupConfig }: ModelSelectorProps) {
  if (!isModelSelectorShown(startupConfig)) {
    return null;
  }

  return (
    <ModelSelectorChatProvider>
      <ModelSelectorProvider startupConfig={startupConfig}>
        <ChatModelSelectorContent startupConfig={startupConfig} />
      </ModelSelectorProvider>
    </ModelSelectorChatProvider>
  );
}
