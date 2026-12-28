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
import { sessionTitle } from '~/data-provider/Letibot/projects';
import ProjectCrumb from '~/components/Letibot/Projects/Crumb';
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
  activateCatalog('assistants');
}

function ModelSelectorContent({ crumbIcon = false }: { crumbIcon?: boolean }) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const modelSelectorAriaKey = useShortcutAriaKey('openModelSelector');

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
        agentsMap,
        modelSpecs,
        selectedValues,
        mappedEndpoints,
      }),
    [localize, agentsMap, modelSpecs, selectedValues, mappedEndpoints],
  );

  /** The placeholder is the session's own word on a letibot chat: "Session", not "Select a model". */
  let displayValue =
    selectedDisplayValue === localize('com_ui_select_model') ? selectorLabel : selectedDisplayValue;
  /* Before the chat's conversation is set the picker has nothing to name yet: a placeholder bar,
     not a "Select a model" that turns into the model a moment later. */
  const { endpoint: chatEndpoint } = useModelSelectorChatContext();
  const loading = chatEndpoint == null && !selectedValues.endpoint && !selectedValues.modelSpec;
  /* A letibot session in a project is drawn as a breadcrumb, `project › handle`: the project is a
     crumb of its own and the handle stays the session's id, unchanged in requests and routes. */
  const isLetibot = letibotProjects != null && selectedEndpoint === letibotProjects.endpoint;
  const project =
    isLetibot && selectedValues.model && displayValue === selectedValues.model
      ? (letibotProjects.byModel[displayValue] ?? '').trim()
      : '';
  /* A phone header has room for the session title only: the box stays in the tooltip and the menu. */
  const narrow = useMediaQuery('(max-width: 767px)');
  const { conversationId: routeId } = useParams();
  /* A new chat's landing already shows the model's mark; a phone header has one already. */
  const hideIcon = narrow || routeId == null || routeId === 'new';
  const fullValue = displayValue;
  if (narrow && isLetibot) {
    displayValue = sessionTitle(displayValue);
  }
  const crumbs = project !== '';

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
          aria-current={crumbs ? 'page' : undefined}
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

  const menu = (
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
      combobox={<input id="model-search" placeholder=" " />}
      comboboxLabel={localize('com_endpoint_search_models')}
      trigger={trigger}
    >
      {selectedEndpoint === LETIBOT_ENDPOINT && selectedValues.model ? (
        <LetibotSessionItems session={crumbs ? `${project} › ${fullValue}` : fullValue} />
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
  );

  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-col items-center gap-2',
        crumbs ? 'max-w-full' : 'max-w-[60vw] sm:max-w-xs',
      )}
    >
      {crumbs ? (
        <nav
          aria-label={localize('com_ui_breadcrumb')}
          data-testid="letibot-breadcrumb"
          className="flex max-w-full min-w-0 items-center"
        >
          <ol className="flex max-w-full min-w-0 items-center gap-0.5">
            {/* No `min-w-0`: the crumb's own 40px floor holds, so it never slides under the handle. */}
            <li className="flex shrink-[1000] items-center">
              <ProjectCrumb name={project} iconOnly={crumbIcon} />
            </li>
            <li aria-hidden="true" className="text-text-tertiary shrink-0 px-0.5 text-sm">
              ›
            </li>
            {/* The handle keeps a readable floor and a 40px target; the figures give way first. */}
            <li className="flex min-w-[5.5rem] items-center">{menu}</li>
          </ol>
        </nav>
      ) : (
        menu
      )}
      <DialogManager
        keyDialogOpen={keyDialogOpen}
        onOpenChange={onOpenChange}
        endpointsConfig={endpointsConfig || {}}
        keyDialogEndpoint={keyDialogEndpoint || undefined}
      />
    </div>
  );
}

export default function ModelSelector({
  startupConfig,
  crumbIcon,
}: ModelSelectorProps & { crumbIcon?: boolean }) {
  if (!isModelSelectorShown(startupConfig)) {
    return null;
  }

  return (
    <ModelSelectorChatProvider>
      <ModelSelectorProvider startupConfig={startupConfig}>
        <ModelSelectorContent crumbIcon={crumbIcon} />
      </ModelSelectorProvider>
    </ModelSelectorChatProvider>
  );
}
