import { Constants, splitToolCallName } from 'librechat-data-provider';

/**
 * Shared tool-name parsing + friendly-label mapping used by the main
 * tool-call UI and the subagent ticker. Centralized so the MCP
 * delimiter (`<tool>_mcp_<server>`) and native-tool short names read
 * consistently in every surface that renders tool lifecycle.
 */

/** Titles a tool label prefers over the built-in map and the humanized default. */
export type ToolLabelTitles = {
  /** Titles the MCP servers advertise per tool (`title`, else `annotations.title`),
   *  keyed by the tool id a call carries (`<tool>_mcp_<server>`). */
  tools?: Readonly<Record<string, string>>;
  /** Display names from `mcpServers.<name>.title`, keyed by normalized server name. */
  servers?: Readonly<Record<string, string>>;
};

/** Labels for the tools whose names are known, ahead of the humanized default. */
const KNOWN_TOOL_LABELS: Readonly<Record<string, string>> = {
  brave_web_search: 'Web Search',
  brave_local_search: 'Local Search',
  image_edit: 'Edit image',
  image_generate: 'Create image',
  generate_image: 'Create image',
  cad_edit: 'Edit CAD model',
  web_fetch: 'Read web page',
  web_search: 'Web Search',
};

/** Translation keys for the friendly names of built-in native tools. */
export type ToolFriendlyNameKey =
  | 'com_ui_tool_name_code'
  | 'com_ui_background_tasks'
  | 'com_ui_tool_name_web_search'
  | 'com_ui_tool_name_save_files'
  | 'com_ui_tool_name_a2a_step'
  | 'com_ui_tool_name_image_gen'
  | 'com_ui_tool_name_image_edit'
  | 'com_ui_tool_name_file_search'
  | 'com_ui_tool_name_code_analysis'
  | 'com_ui_tool_name_ask_user_question'
  | 'com_ui_tool_name_create_file'
  | 'com_ui_tool_name_set_memory'
  | 'com_ui_tool_name_edit_file'
  | 'com_ui_tool_name_delete_memory'
  | 'com_ui_skill'
  | 'com_ui_tool_name_create_artifact'
  | 'com_ui_tool_name_update_artifact'
  | 'com_ui_tool_name_read_artifact'
  | 'com_ui_tool_name_list_artifacts'
  | 'com_ui_tool_name_inspect_artifact'
  | 'com_ui_tool_name_artifact_guide'
  | 'com_ui_tool_name_read_file';

let toolFriendlyNameKeys: Readonly<Record<string, ToolFriendlyNameKey>> | undefined;

/** Native tool id → translation key for a user-readable short name, built on first use. */
export function getToolFriendlyNameKeys(): Readonly<Record<string, ToolFriendlyNameKey>> {
  toolFriendlyNameKeys ??= {
    a2a_files: 'com_ui_tool_name_save_files',
    a2a_step: 'com_ui_tool_name_a2a_step',
    execute_code: 'com_ui_tool_name_code',
    run_tools_with_code: 'com_ui_tool_name_code',
    run_tools_with_bash: 'com_ui_tool_name_code',
    bash_tool: 'com_ui_tool_name_code',
    [Constants.CHECK_BACKGROUND_TASK]: 'com_ui_background_tasks',
    web_search: 'com_ui_tool_name_web_search',
    image_gen_oai: 'com_ui_tool_name_image_gen',
    image_edit_oai: 'com_ui_tool_name_image_edit',
    gemini_image_gen: 'com_ui_tool_name_image_gen',
    file_search: 'com_ui_tool_name_file_search',
    code_interpreter: 'com_ui_tool_name_code_analysis',
    retrieval: 'com_ui_tool_name_file_search',
    ask_user_question: 'com_ui_tool_name_ask_user_question',
    create_file: 'com_ui_tool_name_create_file',
    set_memory: 'com_ui_tool_name_set_memory',
    edit_file: 'com_ui_tool_name_edit_file',
    delete_memory: 'com_ui_tool_name_delete_memory',
    skill: 'com_ui_skill',
    read_file: 'com_ui_tool_name_read_file',
    create_artifact: 'com_ui_tool_name_create_artifact',
    update_artifact: 'com_ui_tool_name_update_artifact',
    read_artifact: 'com_ui_tool_name_read_artifact',
    list_artifacts: 'com_ui_tool_name_list_artifacts',
    inspect_artifact: 'com_ui_tool_name_inspect_artifact',
    artifact_guide: 'com_ui_tool_name_artifact_guide',
  };
  return toolFriendlyNameKeys;
}

export interface ParsedToolName {
  /** Original tool id (unchanged). */
  raw: string;
  /** MCP server name when the tool follows `<tool>_mcp_<server>`, else `''`. */
  mcpServer: string;
  /** Tool-specific name — the `<tool>` half of an MCP id, or the raw
   *  name for native tools. Useful as the "action" label shown in a
   *  code-style badge next to the server name. */
  toolName: string;
  /** Translation key for a user-friendly display name, when the raw
   *  name matches a built-in native tool (web_search, execute_code, …).
   *  Absent for MCP tools and unknown names. */
  friendlyKey?: ToolFriendlyNameKey;
}

/**
 * Split an incoming tool id into its constituent parts:
 *
 *   - `search_code_mcp_github` → `{ mcpServer: 'github', toolName: 'search_code' }`
 *   - `web_search`             → `{ mcpServer: '', toolName: 'web_search', friendlyKey: 'com_ui_tool_name_web_search' }`
 *   - `some_custom_tool`       → `{ mcpServer: '', toolName: 'some_custom_tool' }`
 */
export function parseToolName(
  rawName: string,
  knownServerNames?: readonly string[],
): ParsedToolName {
  if (rawName.includes(Constants.mcp_delimiter)) {
    const [toolName, mcpServer = ''] = splitToolCallName(rawName, knownServerNames);
    return { raw: rawName, mcpServer, toolName };
  }
  const friendlyKey = getToolFriendlyNameKeys()[rawName];
  return {
    raw: rawName,
    mcpServer: '',
    toolName: rawName,
    ...(friendlyKey ? { friendlyKey } : {}),
  };
}

/** Words of a snake, kebab or camel tool id: `cad_check` → `Cad Check`. */
export function humanizeToolName(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[_\-\s.:/]+/)
    .filter((word) => word.length > 0);
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

/** A server's configured `title`, else its humanized name: `brave-search` → `Brave Search`. */
export function getServerDisplayName(serverName: string, titles?: ToolLabelTitles): string {
  return titles?.servers?.[serverName] || humanizeToolName(serverName);
}

/**
 * Resolve a tool id to one user-facing label. Pure string — use `parseToolName`
 * directly when you need structured parts. The first source that names the tool wins:
 *
 *   1. the title its MCP server advertises for the tool (`title`, else `annotations.title`);
 *   2. the words the caller sent for the call (`ownLabel`, `PartMetadata.label`);
 *   3. the server's own display name (`mcpServers.<name>.title`);
 *   4. the built-in label of a known tool, else a native tool's localized name;
 *   5. the humanized tool name, with the server half already stripped.
 */
export function getToolDisplayLabel(
  rawName: string,
  localize: (key: ToolFriendlyNameKey) => string,
  knownServerNames?: readonly string[],
  titles?: ToolLabelTitles,
  /** What the call was doing, in its own words: a fence's `label`. */
  ownLabel?: string,
): string {
  const parsed = parseToolName(rawName, knownServerNames);
  const toolTitle = titles?.tools?.[rawName];
  if (toolTitle) return toolTitle;
  const own = ownLabel?.trim() ?? '';
  if (own !== '') return own;
  if (parsed.mcpServer) {
    const serverTitle = titles?.servers?.[parsed.mcpServer];
    if (serverTitle) return serverTitle;
  }
  if (parsed.friendlyKey) return localize(parsed.friendlyKey);
  const known = KNOWN_TOOL_LABELS[parsed.toolName];
  if (known) return known;
  return humanizeToolName(parsed.toolName || parsed.raw);
}
