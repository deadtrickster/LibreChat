import { replaceShortcodes } from './emoji';

/** The mdast shape this pass reads: enough of a node to walk and rewrite text. */
export type MdNode = {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
};

/** `@name` or `@name@box`, after a start, a space or an opening bracket. */
const MENTION =
  /(^|[\s(])@([\p{L}\p{N}](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}])?(?:@[\p{L}\p{N}](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}])?)?)/gu;

/* Tailwind reads class names from source: these are spelled whole so they are generated. */
const MENTION_CLASS = 'letibot-room-mention rounded px-0.5 font-medium';
const MENTION_OTHER_CLASS = 'bg-surface-tertiary text-text-primary';
const MENTION_ME_CLASS = 'bg-status-warning-subtle text-status-warning';

/** Containers whose text is not prose: a link's words are its own, code is never touched. */
const SKIP = new Set(['link', 'linkReference', 'code', 'inlineCode', 'html', 'math', 'inlineMath']);

/** Whether a mention names the reader: their handle, or the handle without its box. */
export function mentionsReader(name: string, you: string[]): boolean {
  const bare = (handle: string) => {
    const at = handle.lastIndexOf('@');
    return (at > 0 ? handle.slice(0, at) : handle).toLowerCase();
  };
  return you.some((handle) => handle !== '' && bare(handle) === bare(name));
}

/** One text node's value as text, break and mention nodes. */
export function splitText(value: string, you: string[]): MdNode[] {
  const out: MdNode[] = [];
  const pushText = (text: string) => {
    const lines = replaceShortcodes(text).split('\n');
    lines.forEach((line, index) => {
      if (index > 0) {
        out.push({ type: 'break' });
      }
      if (line !== '') {
        out.push({ type: 'text', value: line });
      }
    });
  };
  let at = 0;
  for (const match of value.matchAll(MENTION)) {
    const start = (match.index ?? 0) + match[1].length;
    pushText(value.slice(at, start));
    const name = match[2];
    const me = mentionsReader(name, you);
    out.push({
      type: 'roomMention',
      children: [{ type: 'text', value: `@${name}` }],
      data: {
        hName: 'span',
        hProperties: me
          ? { className: [MENTION_CLASS, MENTION_ME_CLASS], dataMention: name, dataMe: 'true' }
          : { className: [MENTION_CLASS, MENTION_OTHER_CLASS], dataMention: name },
      },
    });
    at = start + name.length + 1;
  }
  pushText(value.slice(at));
  return out;
}

function walk(node: MdNode, you: string[]): void {
  if (node.children == null || SKIP.has(node.type)) {
    return;
  }
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      next.push(...splitText(child.value, you));
    } else {
      walk(child, you);
      next.push(child);
    }
  }
  node.children = next;
}

/**
 * One pass over a room line's markdown: a single newline is a line break (room lines are written
 * line by line), `@name` is a mention span, `:code:` is its emoji. Render time only: the stored
 * text keeps what was typed. `you` is every handle the reader answers to.
 */
export default function remarkRoom(options: { you?: string[] } = {}) {
  const you = options.you ?? [];
  return (tree: MdNode) => {
    walk(tree, you);
  };
}
