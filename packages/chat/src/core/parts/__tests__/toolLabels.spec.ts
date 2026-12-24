import { Constants } from 'librechat-data-provider';
import {
  parseToolName,
  humanizeToolName,
  getServerDisplayName,
  getToolDisplayLabel,
  getToolFriendlyNameKeys,
} from '../toolLabels';

describe('parseToolName', () => {
  it('splits an MCP tool id into server + tool name', () => {
    const parsed = parseToolName('search_code_mcp_github');
    expect(parsed).toEqual({
      raw: 'search_code_mcp_github',
      mcpServer: 'github',
      toolName: 'search_code',
    });
  });

  it('handles an MCP id whose tool-name portion contains underscores', () => {
    const parsed = parseToolName('deeply_nested_sub_tool_mcp_some-server');
    expect(parsed.mcpServer).toBe('some-server');
    expect(parsed.toolName).toBe('deeply_nested_sub_tool');
  });

  it('returns empty mcpServer + friendlyKey for a known native tool', () => {
    const parsed = parseToolName('web_search');
    expect(parsed).toEqual({
      raw: 'web_search',
      mcpServer: '',
      toolName: 'web_search',
      friendlyKey: getToolFriendlyNameKeys().web_search,
    });
  });

  it('returns empty mcpServer + no friendlyKey for an unknown native tool', () => {
    const parsed = parseToolName('custom_tool');
    expect(parsed).toEqual({
      raw: 'custom_tool',
      mcpServer: '',
      toolName: 'custom_tool',
    });
  });

  it('handles an MCP id with an empty server segment (pathological)', () => {
    /** `<tool>_mcp_` with nothing after the delimiter — treat as MCP
     *  with an empty server name rather than falling through to the
     *  native-tool path, so the display logic can surface "broken" ids
     *  rather than silently showing the whole thing as a tool name. */
    const parsed = parseToolName('foo_mcp_');
    expect(parsed.mcpServer).toBe('');
    expect(parsed.toolName).toBe('foo');
  });
});

describe('humanizeToolName', () => {
  it.each([
    ['cad_check', 'Cad Check'],
    ['render-scad', 'Render Scad'],
    ['cadCheck', 'Cad Check'],
    ['CADCheck', 'CAD Check'],
    ['read', 'Read'],
    ['web_fetch', 'Web Fetch'],
    ['', ''],
  ])('turns %s into %s', (name, expected) => {
    expect(humanizeToolName(name)).toBe(expected);
  });
});

describe('getServerDisplayName', () => {
  it('prefers the configured server title', () => {
    expect(
      getServerDisplayName('brave-search', { servers: { 'brave-search': 'Brave Search' } }),
    ).toBe('Brave Search');
  });

  it('falls back to the humanized server name', () => {
    expect(getServerDisplayName('brave-search')).toBe('Brave Search');
    expect(getServerDisplayName('imagegen', { servers: { cad: 'CAD' } })).toBe('Imagegen');
  });
});

describe('getToolDisplayLabel', () => {
  const identityLocalize = (key: string): string => key;

  it('uses the title the MCP server advertises for the tool', () => {
    expect(
      getToolDisplayLabel('brave_web_search_mcp_brave-search', identityLocalize, [], {
        tools: { 'brave_web_search_mcp_brave-search': 'Search the web' },
        servers: { 'brave-search': 'Brave Search' },
      }),
    ).toBe('Search the web');
  });

  it('falls back to the configured server title when the tool carries none', () => {
    expect(
      getToolDisplayLabel('cad_check_mcp_cad', identityLocalize, [], {
        tools: {},
        servers: { cad: 'CAD models' },
      }),
    ).toBe('CAD models');
  });

  it.each([
    ['brave_web_search_mcp_brave-search', 'Web Search'],
    ['brave_local_search_mcp_brave-search', 'Local Search'],
    ['image_edit_mcp_imagegen', 'Edit image'],
    ['image_generate_mcp_imagegen', 'Create image'],
    ['generate_image_mcp_imagegen', 'Create image'],
    ['cad_edit_mcp_cad', 'Edit CAD model'],
    ['web_fetch_mcp_letibot-web', 'Read web page'],
  ])('uses the built-in label for the known tool %s', (raw, expected) => {
    expect(getToolDisplayLabel(raw, identityLocalize)).toBe(expected);
  });

  it('humanizes an MCP tool no title or built-in label names', () => {
    expect(getToolDisplayLabel('cad_check_mcp_cad', identityLocalize)).toBe('Cad Check');
    expect(
      getToolDisplayLabel('search_documents_mcp_Google_mcp_Workspace', identityLocalize, [
        'Google_mcp_Workspace',
      ]),
    ).toBe('Search Documents');
  });

  it('returns the friendly translation key for a known native tool', () => {
    /** The identity-localize stub returns the translation key itself,
     *  which is what the real `useLocalize` would resolve at render time. */
    expect(getToolDisplayLabel('web_search', identityLocalize)).toBe(
      getToolFriendlyNameKeys().web_search,
    );
  });

  it('returns the code translation key for bash PTC tool calls', () => {
    expect(getToolDisplayLabel(Constants.BASH_PROGRAMMATIC_TOOL_CALLING, identityLocalize)).toBe(
      getToolFriendlyNameKeys()[Constants.BASH_PROGRAMMATIC_TOOL_CALLING],
    );
  });

  it('returns the code translation key for bash_tool calls', () => {
    expect(getToolDisplayLabel('bash_tool', identityLocalize)).toBe(
      getToolFriendlyNameKeys().bash_tool,
    );
  });

  it('uses the background task label for the native poll tool, not an MCP tool with that name', () => {
    expect(getToolDisplayLabel(Constants.CHECK_BACKGROUND_TASK, identityLocalize)).toBe(
      'com_ui_background_tasks',
    );
    expect(
      getToolDisplayLabel(
        `${Constants.CHECK_BACKGROUND_TASK}${Constants.mcp_delimiter}remote`,
        identityLocalize,
      ),
    ).toBe('Check Background Task');
  });

  it.each(['set_memory', 'delete_memory'])('returns a friendly memory label for %s', (toolName) => {
    expect(getToolDisplayLabel(toolName, identityLocalize)).toBe(
      getToolFriendlyNameKeys()[toolName],
    );
  });

  it('humanizes an unknown native tool instead of showing its id', () => {
    expect(getToolDisplayLabel('custom_tool', identityLocalize)).toBe('Custom Tool');
    expect(getToolDisplayLabel('someAction', identityLocalize)).toBe('Some Action');
  });

  it('names the call by its own words when the catalog carries no title for the tool', () => {
    expect(
      getToolDisplayLabel('brave_web_search', identityLocalize, undefined, {}, 'Searching the web'),
    ).toBe('Searching the web');
    expect(
      getToolDisplayLabel(
        'render_scad_mcp_cad',
        identityLocalize,
        ['cad'],
        { servers: { cad: 'CAD' } },
        'Render the cube',
      ),
    ).toBe('Render the cube');
  });

  it('lets the title the catalog advertises for the tool outrank the call’s own words', () => {
    expect(
      getToolDisplayLabel(
        'render_scad_mcp_cad',
        identityLocalize,
        ['cad'],
        {
          tools: { render_scad_mcp_cad: 'Render CAD model' },
          servers: { cad: 'CAD' },
        },
        'Render the cube',
      ),
    ).toBe('Render CAD model');
  });

  it('ignores a blank own label and falls on to the derived label', () => {
    expect(getToolDisplayLabel('web_search', identityLocalize, undefined, {}, '   ')).toBe(
      getToolFriendlyNameKeys().web_search,
    );
  });
});
