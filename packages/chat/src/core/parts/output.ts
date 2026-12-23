import {
  splitToolCallName,
  hasToolCallErrorPrefix,
  stripToolCallErrorPrefix,
} from 'librechat-data-provider';

/** The feedback a call gets when its input fails schema validation: the SDK
 *  returns it to the model as a plain `Error:` block closed by this sentence,
 *  with the run step still `completed`. Mirrors the server's own verdict in
 *  `completedToolExecutionStatus`, so a card, a group header and a phase
 *  agree with the label the server wrote for the same call. */
const VALIDATION_FEEDBACK = /^Error:[\s\S]*\n Please fix your mistakes\.$/i;

export function isError(text: string): boolean {
  return (
    hasToolCallErrorPrefix(text) ||
    text.startsWith('Error processing tool') ||
    VALIDATION_FEEDBACK.test(text)
  );
}

interface ContentBlock {
  type?: string;
  text?: string;
}

const ERROR_INNER = /^Error\s+\w+ing to endpoint\s*\(HTTP \d+\):\s*/i;
const PROCESSING_PREFIX = /^Error processing tool:?\s*/i;
/** Whatever prefix survives the two above, so a peek row does not spend its
 *  one line on the word the red glyph beside it already says. */
const GENERIC_ERROR_PREFIX = /^Error:\s*/i;

function cleanError(text: string): string {
  let cleaned = stripToolCallErrorPrefix(text).trim();
  cleaned = cleaned.replace(ERROR_INNER, '').trim();
  if (cleaned.endsWith('Please fix your mistakes.')) {
    cleaned = cleaned.slice(0, -'Please fix your mistakes.'.length).trim();
  }
  return cleaned;
}

export function isStructuredText(text: string): boolean {
  return text.includes('\n') || text.includes('{') || text.includes(':');
}

export interface ExtractedText {
  text: string;
  rawError: string;
  error: boolean;
  /** When true, `text` contains raw JSON that should be rendered as a highlighted code block. */
  isJson: boolean;
}

/**
 * How an output is read. `terminal` is command output. `data` is what somebody else's tool
 * returned: nothing in it is a content block or an error text of ours, so nothing is left out.
 */
export type OutputVariant = 'default' | 'terminal' | 'data';

/** The text, error flag and JSON flag the output renderer draws. */
export function extractText(raw: string, variant: OutputVariant = 'default'): ExtractedText {
  /** Command output keeps its exact bytes, whitespace-only output included:
   *  indentation and blank lines are part of it. */
  if (variant === 'terminal') {
    return { text: raw, rawError: '', error: isError(raw.trim()), isJson: false };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { text: '', rawError: '', error: false, isJson: false };
  }

  const isData = variant === 'data';
  if (isError(trimmed)) {
    if (isData) return { text: trimmed, rawError: '', error: true, isJson: false };
    return { text: cleanError(trimmed), rawError: trimmed, error: true, isJson: false };
  }

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);

      if (!isData && Array.isArray(parsed)) {
        const textBlocks = parsed.filter(
          (block: ContentBlock) =>
            typeof block === 'object' && block !== null && typeof block.text === 'string',
        );
        if (textBlocks.length > 0) {
          const joined = (textBlocks as ContentBlock[])
            .map((block) => block.text)
            .join('\n')
            .trim();
          if (isError(joined)) {
            return { text: cleanError(joined), rawError: joined, error: true, isJson: false };
          }
          return { text: joined, rawError: '', error: false, isJson: false };
        }
      }

      return {
        text: JSON.stringify(parsed, null, 2),
        rawError: '',
        error: false,
        isJson: true,
      };
    } catch {
      /* Not JSON. */
    }
  }

  return { text: trimmed, rawError: '', error: false, isJson: false };
}

/** Whether the default renderer would draw anything for this output. Callers
 *  that decide a panel is worth showing use it, so the two cannot disagree. */
export function hasRenderableOutput(raw?: string | null): boolean {
  return extractText(raw ?? '').text.length > 0;
}

/** The opening line of an error, for a peek row that has one line to spend. */
export function firstErrorLine(output: string | null | undefined): string {
  /** Only output that IS an error. A step the run closed as failed, or a
   *  task failed by its status attachment, can carry ordinary output, and
   *  showing that in red as the reason would misreport the failure. */
  if (!output || !isError(output)) {
    return '';
  }
  const cleaned = stripToolCallErrorPrefix(output)
    .replace(PROCESSING_PREFIX, '')
    .replace(GENERIC_ERROR_PREFIX, '')
    .trim();
  const newline = cleaned.indexOf('\n');
  return newline === -1 ? cleaned : cleaned.slice(0, newline).trim();
}

/** How a tool's output reads in the panel: as a markdown document, or as the text it came as. */
export type ToolOutputFormat = 'markdown' | 'plain';

/** Tools that hand back the contents of the file they were aimed at: the only ones whose output
 *  can be a document, so an edit, a shell or a search result stays verbatim. */
const FILE_READ_TOOLS: ReadonlySet<string> = new Set([
  'read',
  'read_file',
  'readfile',
  'read_text',
  'file_read',
  'view_file',
  'cat',
]);

/** Tools whose own output is a markdown document whatever the call names: a note is markdown. */
const DOCUMENT_TOOLS: ReadonlySet<string> = new Set(['notes', 'note', 'read_note', 'notes_read']);

/** Argument keys a call names the file it read by. */
const PATH_KEYS = ['target', 'path', 'file_path', 'filepath', 'file', 'filename', 'file_name'];

/** Argument keys a call declares the type of the text it returns by. */
const CONTENT_TYPE_KEYS = [
  'content_type',
  'contentType',
  'mime_type',
  'mimeType',
  'mime',
  'media_type',
];

const MARKDOWN_FILE = /\.(md|markdown|mdx)$/i;
const MARKDOWN_TYPE = /^\s*text\/(x-)?markdown\s*(;|$)/i;

function objectArgs(input: string | null | undefined): Record<string, unknown> | null {
  if (!input) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(input);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function stringArg(args: Record<string, unknown> | null, keys: readonly string[]): string {
  if (args == null) {
    return '';
  }
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim();
    }
  }
  return '';
}

/** A read's target leads with the action (`read shared-model.md`) and may name a line range, so
 *  the file is the last word, without its quotes, range or trailing punctuation. */
function namesMarkdownFile(target: string): boolean {
  const path = target
    .trim()
    .replace(/:\d+(?:-\d+)?$/, '')
    .replace(/["'`)\]]+$/, '');
  return MARKDOWN_FILE.test(path);
}

/**
 * Whether a call's output is a document or plain text, read from what the call says it did: its
 * tool name, the file its target names, and any content type it declares. Never from a guess at
 * the output's own bytes: half a shell transcript can look like a heading and still be verbatim.
 */
export function toolOutputFormat(call: {
  /** The raw tool id the call carries, MCP-delimited or native. */
  name?: string | null;
  /** The call's arguments as the row holds them: JSON text (`target` names a letibot row's file). */
  input?: string | null;
}): ToolOutputFormat {
  const args = objectArgs(call.input);
  if (MARKDOWN_TYPE.test(stringArg(args, CONTENT_TYPE_KEYS))) {
    return 'markdown';
  }
  const raw = (call.name ?? '').trim().toLowerCase();
  const [toolName] = splitToolCallName(raw);
  const name = toolName.toLowerCase();
  if (DOCUMENT_TOOLS.has(name)) {
    return 'markdown';
  }
  if (FILE_READ_TOOLS.has(name) && namesMarkdownFile(stringArg(args, PATH_KEYS))) {
    return 'markdown';
  }
  return 'plain';
}
