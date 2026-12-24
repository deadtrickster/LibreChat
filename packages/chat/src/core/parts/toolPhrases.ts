import { humanizeToolName, parseToolName } from './toolLabels';

/**
 * What one tool call reads as, and what a run of calls reads as: plain words every renderer shares,
 * so a native row, a fence's row and the group's collapsed line agree, and an unknown tool still
 * says a title rather than an id.
 */

/** The families the table has sentences for; `unknown` is the fallback that names the title. */
export type ToolPhraseFamily =
  | 'search'
  | 'fetch'
  | 'read'
  | 'edit'
  | 'write'
  | 'run'
  | 'todo'
  | 'subagent'
  | 'unknown';

/** One file a call edited, with the counts the diff reports. */
export type ToolPhraseEdit = { path?: string; added?: number; removed?: number };

/** One call, in the little every renderer can say about it without knowing its argument shape. */
export type ToolPhraseCall = {
  /** The tool id as the call carries it, bridged MCP ids included (`render_scad_mcp_cad`). */
  name: string;
  /** The call's arguments: the object, or the JSON text it arrived as. */
  args?: string | Record<string, unknown> | null;
  /** What the call returned, or its error text. */
  output?: string | null;
  /** A short line the call itself carries — a page title, a summary — when it has one. */
  title?: string;
  /** What the call was aimed at, when the fence names it apart from the arguments. */
  target?: string;
  /** The call's own wording (`PartMetadata.label`, a fence's `label`). */
  label?: string;
  /** The display title already resolved for this call, for the fallback phrase. */
  displayTitle?: string;
  /** The call's outcome: a fence's `outcome`, or a run step's status. */
  outcome?: string;
  /** The call is still running: present tense, with the ellipsis. */
  running?: boolean;
  /** The call was stopped rather than finished. */
  cancelled?: boolean;
  /** The files an edit changed, with their counts. */
  edits?: readonly ToolPhraseEdit[];
  /** A phrase a model wrote for a shape no template covers; used verbatim, never invented here. */
  modelPhrase?: { done?: string; running?: string } | string;
};

/** A model-made phrase for a call, read from either of the shapes a store may carry. */
function modelForms(call: ToolPhraseCall): { done: string; running: string } | null {
  const phrase = call.modelPhrase;
  if (phrase == null) {
    return null;
  }
  const done = (typeof phrase === 'string' ? phrase : (phrase.done ?? '')).trim();
  const running = (typeof phrase === 'string' ? '' : (phrase.running ?? '')).trim();
  if (done === '' && running === '') {
    return null;
  }
  return { done, running };
}

/**
 * The tool names each family covers, anchored on the whole tool half of the id. An allowlist,
 * not a keyword match: `fetch_image` is not a page read, `search_code_mcp_github` is not the web,
 * and a wrong sentence is worse than the title the fallback names.
 */
const FAMILY_NAMES: ReadonlyArray<readonly [ToolPhraseFamily, RegExp]> = [
  ['todo', /^(?:todo|todos|todowrite|todo_write|write_todos|update_todos)$/],
  [
    'subagent',
    /^(?:subagent|subagents|spawn_agent|spawn_subagent|delegate|run_agent|launch_agent|agent|task)$/,
  ],
  [
    'search',
    /^(?:web_search|search_web|web_search_preview|brave_web_search|brave_news_search|google_search|google_web_search|bing_search|tavily_search|exa_search|internet_search|web)$/,
  ],
  [
    'fetch',
    /^(?:web_fetch|fetch|fetch_url|fetch_page|fetch_web|fetch_webpage|fetch_website|open_url|open_page|read_url|read_page|read_web_page|get_url|browse_page|browse_url|web_page|webpage|url_reader|url_fetch|tavily_extract|browser)$/,
  ],
  [
    'edit',
    /^(?:edit|edit_file|edit_files|str_replace_editor|str_replace_based_edit_tool|apply_patch|apply_diff|replace_in_file|multi_edit|patch|modify|modify_file|update_file|insert|insert_edit)$/,
  ],
  [
    'write',
    /^(?:create_file|create_files|create|write_file|write_files|write|save_file|save|put_file|add_file|new_file|append|overwrite)$/,
  ],
  [
    'read',
    /^(?:read|read_file|read_files|read_text_file|view_file|view|open_file|cat_file|cat|file_search|retrieval|search_files|search_file|find_file|list_dir|ls|glob|grep|directory)$/,
  ],
  [
    'run',
    /^(?:bash|bash_tool|bash_exec|shell|sh|exec|execute|execute_code|execute_command|execute_shell|shell_command|run|run_command|run_tools|run_tools_with_code|run_tools_with_bash|command|terminal|code|code_interpreter|python|sandbox|repl|jupyter|compute)$/,
  ],
];

/** The MCP id's delimiter as a literal: app specs mock the data provider it comes from. */
const MCP_DELIMITER = '_mcp_';
/** The servers whose bare tool name (`search_mcp_brave`) still says the family. */
const SEARCH_SERVERS = /^(?:brave|google|tavily|exa|bing|serper|duckduckgo|perplexity)/;
const FETCH_SERVERS = /^(?:firecrawl|jina|fetch|browser)/;

/** Which family a tool id belongs to: the half before the first `_mcp_`, else the server half. */
export function toolFamilyOf(name: string): ToolPhraseFamily {
  const raw = name.toLowerCase();
  /** Before the first delimiter: a server whose own name carries one (`Google_mcp_Workspace`)
   *  would else be read as the tool's name. */
  const cut = raw.indexOf(MCP_DELIMITER);
  const toolName = (cut === -1 ? raw : raw.slice(0, cut)) || raw;
  for (const [family, pattern] of FAMILY_NAMES) {
    if (pattern.test(toolName)) {
      return family;
    }
  }
  const server = cut === -1 ? '' : raw.slice(cut + MCP_DELIMITER.length);
  if (SEARCH_SERVERS.test(server)) {
    return 'search';
  }
  if (FETCH_SERVERS.test(server)) {
    return 'fetch';
  }
  return 'unknown';
}

const PATH_KEYS = ['path', 'file', 'filepath', 'file_path', 'filePath', 'filename'] as const;
const QUERY_KEYS = ['query', 'q', 'search', 'pattern', 'needle', 'text'] as const;
const URL_KEYS = ['url', 'href', 'link', 'uri'] as const;
const COMMAND_KEYS = ['command', 'cmd', 'script', 'code', 'program'] as const;
const NAME_KEYS = ['name', 'agent', 'subagent', 'description', 'id'] as const;

/** The call's arguments as one object, whether they arrived parsed or as JSON text. */
function argsOf(call: ToolPhraseCall): Record<string, unknown> {
  const { args } = call;
  if (args == null) {
    return {};
  }
  if (typeof args === 'object') {
    return args as Record<string, unknown>;
  }
  try {
    const parsed: unknown = JSON.parse(args);
    return parsed != null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function firstString(source: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim();
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
  }
  return '';
}

/** `text` cut to `limit` characters, with an ellipsis when it had to be cut. */
function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

/** One line of a call's output: what a phrase quotes as its outcome. */
function firstLine(output: string | null | undefined): string {
  if (typeof output !== 'string') {
    return '';
  }
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '') {
      return trimmed;
    }
  }
  return '';
}

/** A URL as a person reads it: the host and path, without the scheme or a leading www. */
function hostAndPath(url: string): string {
  const bare = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^www\./i, '');
  const [host, ...rest] = bare.split('/');
  const path = rest.join('/').replace(/\/+$/, '');
  return path === '' ? host : `${host}/${path}`;
}

/** A URL's host alone: what a running or failed phrase names. */
function hostOf(url: string): string {
  return hostAndPath(url).split('/')[0];
}

const OUTCOME_FAILURE = /fail|error|denied|timeout|refus/i;

function isFailure(outcome: string | undefined): boolean {
  return outcome != null && OUTCOME_FAILURE.test(outcome);
}

/** Why a call failed, in the call's own words: ` - 403`, ` - timed out`, or nothing. */
function reasonOf(call: ToolPhraseCall): string {
  const line = firstLine(call.output);
  if (line !== '') {
    return ` - ${clip(line, 60)}`;
  }
  const outcome = (call.outcome ?? '').toLowerCase();
  if (outcome === 'timeout') {
    return ' - timed out';
  }
  if (outcome === 'denied') {
    return ' - permission denied';
  }
  return '';
}

/** The title the fallback names: the resolved one, the fence's, else the humanized tool name. */
function fallbackTitle(call: ToolPhraseCall): string {
  const own = call.displayTitle?.trim() || call.label?.trim();
  if (own) {
    return own;
  }
  const toolName = parseToolName(call.name).toolName || call.name;
  return humanizeToolName(toolName) || 'tool';
}

/** ` (+12 -3)` when the edit reports counts, else nothing. */
function editCounts(edit: ToolPhraseEdit | undefined): string {
  if (edit == null || (edit.added == null && edit.removed == null)) {
    return '';
  }
  return ` (+${edit.added ?? 0} -${edit.removed ?? 0})`;
}

type Forms = { past: string; running: string; failed: string };

function familyForms(call: ToolPhraseCall, family: ToolPhraseFamily): Forms {
  const args = argsOf(call);
  const reason = reasonOf(call);
  const target = call.target?.trim() ?? '';
  switch (family) {
    case 'search': {
      const query = firstString(args, QUERY_KEYS) || target;
      const subject = query === '' ? ' the web' : ` the web for "${clip(query, 60)}"`;
      return {
        past: `Searched${subject}`,
        running: `Searching${subject}…`,
        failed: `Couldn't search${subject}${reason}`,
      };
    }
    case 'fetch': {
      const url = firstString(args, URL_KEYS) || target;
      const page = url === '' ? 'the page' : hostAndPath(url);
      const host = url === '' ? 'the page' : hostOf(url);
      const title = call.title?.trim() ?? '';
      return {
        past: title === '' ? `Read ${page}` : `Read ${page} - ${title}`,
        running: `Reading ${host}…`,
        failed: `Couldn't read ${host}${reason}`,
      };
    }
    case 'read': {
      const path = firstString(args, PATH_KEYS) || target;
      const what = path === '' ? 'the file' : path;
      return {
        past: `Read ${what}`,
        running: `Reading ${what}…`,
        failed: `Couldn't read ${what}${reason}`,
      };
    }
    case 'edit': {
      const edit = call.edits?.[0];
      const path = edit?.path?.trim() || firstString(args, PATH_KEYS) || target;
      const what = path === '' ? 'the file' : path;
      return {
        past: `Edited ${what}${editCounts(edit)}`,
        running: `Editing ${what}…`,
        failed: `Couldn't edit ${what}${reason}`,
      };
    }
    case 'write': {
      const path = firstString(args, PATH_KEYS) || target;
      const what = path === '' ? 'the file' : path;
      return {
        past: `Wrote ${what}`,
        running: `Writing ${what}…`,
        failed: `Couldn't write ${what}${reason}`,
      };
    }
    case 'run': {
      const command = firstString(args, COMMAND_KEYS) || target;
      const summary = firstLine(call.output);
      const ran = command === '' ? 'the command' : clip(command, 80);
      const rest = summary === '' ? '' : ` - ${clip(summary, 60)}`;
      return {
        past: `Ran ${ran}${rest}`,
        running: `Running ${command === '' ? 'the command' : clip(command, 60)}…`,
        failed: `Couldn't run ${clip(ran, 60)}${reason}`,
      };
    }
    case 'todo':
      return {
        past: 'Updated the todo list',
        running: 'Updating the todo list…',
        failed: `Couldn't update the todo list${reason}`,
      };
    case 'subagent': {
      const name = firstString(args, NAME_KEYS) || target;
      const what = name === '' ? 'an agent' : clip(name, 60);
      return {
        past: `Ran ${what}`,
        running: `Running ${what}…`,
        failed: `Couldn't run ${what}${reason}`,
      };
    }
    default: {
      const title = fallbackTitle(call);
      return {
        past: `Used ${title}`,
        running: `Using ${title}…`,
        failed: `Couldn't use ${title}${reason}`,
      };
    }
  }
}

/** A present-tense phrase ends in an ellipsis, whether or not the caller wrote one. */
function withEllipsis(phrase: string): string {
  const trimmed = phrase.trim();
  return /…$|\.\.\.$/.test(trimmed) ? trimmed : `${trimmed}…`;
}

/**
 * One call as the sentence a reader sees. The order is: a phrase a model wrote for a shape no
 * template covers, then the family's own words — present tense while it runs, "Couldn't …" when
 * it failed or was stopped, past tense once it settled.
 */
export function toolRowPhrase(call: ToolPhraseCall): string {
  const family = toolFamilyOf(call.name);
  const forms = familyForms(call, family);

  if (call.cancelled) {
    return `Cancelled ${fallbackTitle(call)}`;
  }

  const modelled = family === 'unknown' ? modelForms(call) : null;
  if (call.running) {
    const running = modelled?.running ?? '';
    return withEllipsis(running !== '' ? running : forms.running);
  }
  if (isFailure(call.outcome)) {
    return forms.failed;
  }
  const done = modelled?.done ?? '';
  return done !== '' ? done : forms.past;
}

/** `1 page`, `3 pages`: a count with the noun its number asks for. */
export function plural(count: number, one: string, many?: string): string {
  return `${count} ${count === 1 ? one : (many ?? `${one}s`)}`;
}

/** One clause of a run's sentence: the kind of work done and how many times. */
function groupClause(family: ToolPhraseFamily, count: number): string {
  switch (family) {
    case 'search':
      return count === 1 ? 'searched the web once' : `searched the web ${count} times`;
    case 'fetch':
      return `read ${plural(count, 'page')}`;
    case 'read':
      return `read ${plural(count, 'file')}`;
    case 'edit':
      return `edited ${plural(count, 'file')}`;
    case 'write':
      return `wrote ${plural(count, 'file')}`;
    case 'run':
      return `ran ${plural(count, 'command')}`;
    case 'todo':
      return count === 1 ? 'updated the todo list' : `updated the todo list ${count} times`;
    case 'subagent':
      return `ran ${plural(count, 'agent')}`;
    default:
      return `used ${plural(count, 'tool')}`;
  }
}

/** Clauses as one sentence: `a`, `a and b`, `a, b, and c`. */
function joinClauses(clauses: string[]): string {
  if (clauses.length <= 1) {
    return clauses[0] ?? '';
  }
  if (clauses.length === 2) {
    return `${clauses[0]} and ${clauses[1]}`;
  }
  return `${clauses.slice(0, -1).join(', ')}, and ${clauses[clauses.length - 1]}`;
}

/**
 * A run of calls as the line its group collapses to: one clause per kind of work, in the order
 * the kinds were first used — `Searched the web 6 times and read 1 page`.
 */
export function toolGroupPhrase(calls: ReadonlyArray<string | { name: string }>): string {
  const order: ToolPhraseFamily[] = [];
  const counts = new Map<ToolPhraseFamily, number>();
  for (const call of calls) {
    const family = toolFamilyOf(typeof call === 'string' ? call : call.name);
    const seen = counts.get(family);
    if (seen == null) {
      order.push(family);
      counts.set(family, 1);
    } else {
      counts.set(family, seen + 1);
    }
  }
  if (order.length === 0) {
    return '';
  }
  const sentence = joinClauses(order.map((family) => groupClause(family, counts.get(family) ?? 0)));
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/**
 * A thought's markdown as the plain words a one-line preview shows: headings, list marks, quotes,
 * emphasis, code ticks and link syntax go, the words stay.
 */
export function plainThoughtText(text: string): string {
  return (
    (text ?? '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      /* A link the stream has not closed yet keeps its words too. */
      .replace(/\[([^\]\n]*)\](?:\([^)\n]*)?$/, '$1')
      .replace(/\[([^\]\n]*)$/, '$1')
      .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
      .replace(/^[ \t]*>[ \t]?/gm, '')
      .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, '')
      .replace(/\*\*|__|`|~~/g, '')
      .replace(/(^|[\s(])[*_](\S(?:[^*_\n]*\S)?)[*_](?=[\s).,;:!?]|$)/gm, '$1$2')
  );
}

/**
 * The first sentence of a reasoning block: what a Thoughts row shows beside its icon instead of
 * the bare word.
 */
export function firstSentence(text: string): string {
  /* A thought that opens with a heading line (`## Plan`, `**Plan**`) is named by it. */
  const head = (text ?? '').trimStart().split('\n', 1)[0].trim();
  const titled = /^(?:#{1,6}\s+.+|\*\*[^*]+\*\*)$/.test(head);
  /* Markup reads as noise in a one-line preview: headings, emphasis and code ticks go. */
  const plain = plainThoughtText(titled ? head : (text ?? ''));
  const flat = plain.replace(/\s+/g, ' ').trim();
  if (flat === '') {
    return '';
  }
  const end = flat.search(/[.!?…](?=\s|$)/);
  const sentence = end === -1 ? flat : flat.slice(0, end + 1);
  return clip(sentence, 120);
}
