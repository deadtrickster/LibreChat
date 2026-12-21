/** The card/tool fence contract a letibot head writes into chat content. */

export const LETIBOT_CARD_FENCE = 'letibot-card';
export const LETIBOT_TOOL_FENCE = 'letibot-tool';
export const LETIBOT_FALLBACK_START = '<!-- letibot:fallback:start -->';
export const LETIBOT_FALLBACK_END = '<!-- letibot:fallback:end -->';

export type LetibotCardOptionContract = {
  number: number;
  label: string;
  option_id?: string | null;
  kind?: string;
  disabled: boolean;
};

export type LetibotCardContract = {
  version: number;
  kind: 'question' | 'permission';
  title: string;
  body: string;
  because: string;
  target: string;
  options: LetibotCardOptionContract[];
  options_note: string;
  reply: boolean;
  free_text: boolean;
  settled: boolean;
  note: string;
};

export type LetibotToolContract = {
  version: number;
  id: string;
  name: string;
  target: string;
  outcome: string;
  summary: string;
  output: string;
};

export type LetibotSegment =
  | { type: 'text'; text: string }
  | { type: 'card'; card: LetibotCardContract }
  | { type: 'tool'; tool: LetibotToolContract };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function cardContract(value: unknown): LetibotCardContract | null {
  if (!isRecord(value) || value.version !== 1) {
    return null;
  }
  if (value.kind !== 'question' && value.kind !== 'permission') {
    return null;
  }
  if (!Array.isArray(value.options)) {
    return null;
  }
  const question = value.kind === 'question';
  const options: LetibotCardOptionContract[] = value.options
    .filter(isRecord)
    .map((option, index) => ({
      number: typeof option.number === 'number' ? option.number : index + 1,
      label: text(option.label),
      option_id: typeof option.option_id === 'string' ? option.option_id : null,
      kind: text(option.kind) || 'choice',
      disabled: option.disabled === true,
    }));
  return {
    version: 1,
    kind: value.kind,
    title: text(value.title),
    body: text(value.body),
    because: text(value.because),
    target: text(value.target),
    options,
    options_note: text(value.options_note),
    reply: typeof value.reply === 'boolean' ? value.reply : question,
    free_text: typeof value.free_text === 'boolean' ? value.free_text : question,
    settled: value.settled === true,
    note: text(value.note),
  };
}

function toolContract(value: unknown): LetibotToolContract | null {
  if (!isRecord(value) || value.version !== 1) {
    return null;
  }
  if (typeof value.name !== 'string' || value.name.length === 0) {
    return null;
  }
  return {
    version: 1,
    id: text(value.id),
    name: value.name,
    target: text(value.target),
    outcome: text(value.outcome) || 'ok',
    summary: text(value.summary),
    output: text(value.output),
  };
}

function fenceTag(line: string): 'card' | 'tool' | null {
  const trimmed = line.trim();
  if (trimmed === '```' + LETIBOT_CARD_FENCE) {
    return 'card';
  }
  if (trimmed === '```' + LETIBOT_TOOL_FENCE) {
    return 'tool';
  }
  return null;
}

/**
 * Split assistant content into readable text, tool rows and cards.
 * Incomplete fences are hidden while streaming; malformed ones stay text.
 */
export function parseLetibotSegments(content: string): LetibotSegment[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const segments: LetibotSegment[] = [];
  let buffer: string[] = [];
  const flush = () => {
    const joined = buffer.join('\n').trim();
    if (joined.length > 0) {
      segments.push({ type: 'text', text: joined });
    }
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const tag = fenceTag(lines[i]);
    if (!tag) {
      buffer.push(lines[i]);
      continue;
    }
    let close = i + 1;
    while (close < lines.length && lines[close].trim() !== '```') {
      close++;
    }
    if (close >= lines.length) {
      // The fence has not finished streaming: hide it until it does.
      flush();
      return segments;
    }
    const raw = lines.slice(i + 1, close).join('\n');
    const parsed = parseJson(raw);
    const card = tag === 'card' ? cardContract(parsed) : null;
    const tool = tag === 'tool' ? toolContract(parsed) : null;
    if (!card && !tool) {
      for (let k = i; k <= close; k++) {
        buffer.push(lines[k]);
      }
      i = close;
      continue;
    }
    flush();
    if (card) {
      segments.push({ type: 'card', card });
    } else if (tool) {
      segments.push({ type: 'tool', tool });
    }
    i = close;

    let next = close + 1;
    while (next < lines.length && lines[next].trim() === '') {
      next++;
    }
    if (next < lines.length && lines[next].trim() === LETIBOT_FALLBACK_START) {
      let end = next + 1;
      while (end < lines.length && lines[end].trim() !== LETIBOT_FALLBACK_END) {
        end++;
      }
      if (end < lines.length) {
        i = end;
        continue;
      }
    }
    // No markers (an older message): skip the readable fallback the fence carries.
    if (card && next < lines.length && lines[next].trim() === `**${card.title}**`) {
      let end = next + 1;
      while (end < lines.length && !lines[end].trim().startsWith('Reply with')) {
        end++;
      }
      i = Math.min(end, lines.length - 1);
      continue;
    }
    if (tool && next < lines.length && lines[next].trim().startsWith(`> ${tool.name}`)) {
      i = next;
    }
  }
  flush();
  return segments;
}

/** The settled version of a card message: JSON `settled`/`note`, or the legacy note line. */
export function settleLetibotCardText(content: string, note: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== '```' + LETIBOT_CARD_FENCE) {
      continue;
    }
    let close = i + 1;
    while (close < lines.length && lines[close].trim() !== '```') {
      close++;
    }
    if (close >= lines.length) {
      break;
    }
    const card = cardContract(parseJson(lines.slice(i + 1, close).join('\n')));
    if (!card) {
      break;
    }
    if (card.settled && card.note === note) {
      return content;
    }
    lines.splice(i + 1, close - i - 1, JSON.stringify({ ...card, settled: true, note }));
    return lines.join('\n');
  }
  const legacy = `_(${note})_`;
  if (content.includes(legacy)) {
    return content;
  }
  return `${content.replace(/\s+$/, '')}\n\n${legacy}\n`;
}

/** The custom endpoint that serves letibot sessions unless a deployment names another. */
export const LETIBOT_ENDPOINT = 'letibot';

/** One card head-api holds open for a session, as `GET /api/letibot/cards` forwards it. */
export type LetibotHeadCard = {
  req_id: string;
  kind: 'question' | 'permission';
  title: string;
  body: string;
  choices: { index: number; label: string }[];
  free_reply: boolean;
  created_ms: number;
};

export type LetibotCardsResponse = { cards: LetibotHeadCard[] };

/** The answer to exactly one card: a choice index or free text, named by `req_id`. */
export type LetibotAnswerPayload = {
  endpoint: string;
  model: string;
  req_id: string;
  choice?: number;
  text?: string;
};

/** Open cards of one letibot conversation, as the sidebar badge and the island read them. */
export type LetibotOpenConversation = {
  conversationId: string;
  title: string;
  model: string;
  count: number;
  req_ids: string[];
};

export type LetibotOpenCards = { total: number; conversations: LetibotOpenConversation[] };
