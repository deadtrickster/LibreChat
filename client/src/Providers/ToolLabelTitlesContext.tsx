import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { normalizeServerName } from 'librechat-data-provider';
import type { ToolLabelTitles } from '@librechat/chat';
import { useCatalogReady } from '~/hooks/useCatalogWarmup';
import { useMCPServersQuery, useMCPToolsQuery } from '~/data-provider';

/** No provider — a part rendered alone, or a test — keeps the built-in and humanized labels. */
const EMPTY: ToolLabelTitles = {};
const ToolLabelTitlesContext = createContext<ToolLabelTitles>(EMPTY);

/** The display titles a tool label prefers over the built-in map. */
export function useToolLabelTitles(): ToolLabelTitles {
  return useContext(ToolLabelTitlesContext);
}

/**
 * Reads the MCP catalogs once for every tool row: the title a server advertises for a
 * tool, and the server's own `title` from librechat.yaml. Both are absent until they load,
 * so a row draws the built-in or humanized label first and takes the title when it arrives.
 */
export function ToolLabelTitlesProvider({ children }: { children: ReactNode }) {
  const serversReady = useCatalogReady('mcpServers');
  const { data: servers } = useMCPServersQuery({ enabled: serversReady });
  const toolsReady = useCatalogReady('mcpTools');
  const { data: tools } = useMCPToolsQuery({ enabled: toolsReady });

  const titles = useMemo(() => {
    const serverTitles: Record<string, string> = {};
    for (const [name, config] of Object.entries(servers ?? {})) {
      if (config.title) {
        /** Tool keys carry the normalized server name, so key the map the same way. */
        serverTitles[normalizeServerName(name)] = config.title;
      }
    }
    const toolTitles: Record<string, string> = {};
    for (const server of Object.values(tools?.servers ?? {})) {
      for (const tool of server.tools) {
        if (tool.title) {
          toolTitles[tool.pluginKey] = tool.title;
        }
      }
    }
    return { tools: toolTitles, servers: serverTitles };
  }, [servers, tools]);

  return (
    <ToolLabelTitlesContext.Provider value={titles}>{children}</ToolLabelTitlesContext.Provider>
  );
}
