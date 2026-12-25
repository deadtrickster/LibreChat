/**
 * Emoji shortcodes as GitHub and Slack spell them, the common ones. The chat view has no set of
 * its own, so this small map is the rooms' one. A code not listed stays as typed.
 */
export const EMOJI: Record<string, string> = {
  '+1': '👍',
  thumbsup: '👍',
  '-1': '👎',
  thumbsdown: '👎',
  ok_hand: '👌',
  clap: '👏',
  wave: '👋',
  pray: '🙏',
  muscle: '💪',
  raised_hands: '🙌',
  point_up: '☝️',
  point_right: '👉',
  v: '✌️',
  handshake: '🤝',
  eyes: '👀',
  heart: '❤️',
  hearts: '♥️',
  orange_heart: '🧡',
  yellow_heart: '💛',
  green_heart: '💚',
  blue_heart: '💙',
  purple_heart: '💜',
  black_heart: '🖤',
  broken_heart: '💔',
  heart_eyes: '😍',
  kissing_heart: '😘',
  smile: '😄',
  smiley: '😃',
  grin: '😁',
  grinning: '😀',
  laughing: '😆',
  joy: '😂',
  rofl: '🤣',
  sweat_smile: '😅',
  wink: '😉',
  blush: '😊',
  slightly_smiling_face: '🙂',
  upside_down_face: '🙃',
  innocent: '😇',
  relaxed: '☺️',
  yum: '😋',
  sunglasses: '😎',
  nerd_face: '🤓',
  thinking: '🤔',
  hugs: '🤗',
  shushing_face: '🤫',
  neutral_face: '😐',
  expressionless: '😑',
  roll_eyes: '🙄',
  smirk: '😏',
  grimacing: '😬',
  relieved: '😌',
  pensive: '😔',
  sleepy: '😪',
  sleeping: '😴',
  zzz: '💤',
  mask: '😷',
  nauseated_face: '🤢',
  dizzy_face: '😵',
  exploding_head: '🤯',
  cowboy_hat_face: '🤠',
  partying_face: '🥳',
  confused: '😕',
  worried: '😟',
  frowning: '😦',
  open_mouth: '😮',
  astonished: '😲',
  flushed: '😳',
  pleading_face: '🥺',
  cry: '😢',
  sob: '😭',
  scream: '😱',
  angry: '😠',
  rage: '😡',
  skull: '💀',
  ghost: '👻',
  robot: '🤖',
  alien: '👽',
  poop: '💩',
  see_no_evil: '🙈',
  cat: '🐱',
  dog: '🐶',
  fox_face: '🦊',
  bear: '🐻',
  panda_face: '🐼',
  unicorn: '🦄',
  bug: '🐛',
  turtle: '🐢',
  snake: '🐍',
  crab: '🦀',
  rocket: '🚀',
  fire: '🔥',
  tada: '🎉',
  confetti_ball: '🎊',
  star: '⭐',
  star2: '🌟',
  zap: '⚡',
  boom: '💥',
  rainbow: '🌈',
  sunny: '☀️',
  cloud: '☁️',
  snowflake: '❄️',
  snowman: '⛄',
  christmas_tree: '🎄',
  santa: '🎅',
  gift: '🎁',
  balloon: '🎈',
  birthday: '🎂',
  cake: '🍰',
  pizza: '🍕',
  coffee: '☕',
  tea: '🍵',
  beer: '🍺',
  apple: '🍎',
  ice_cream: '🍨',
  soccer: '⚽',
  basketball: '🏀',
  trophy: '🏆',
  medal_sports: '🏅',
  video_game: '🎮',
  art: '🎨',
  books: '📚',
  book: '📖',
  pencil2: '✏️',
  memo: '📝',
  bulb: '💡',
  computer: '💻',
  phone: '📱',
  camera: '📷',
  bell: '🔔',
  lock: '🔒',
  key: '🔑',
  hammer: '🔨',
  wrench: '🔧',
  gear: '⚙️',
  package: '📦',
  link: '🔗',
  pushpin: '📌',
  calendar: '📅',
  hourglass: '⌛',
  alarm_clock: '⏰',
  house: '🏠',
  car: '🚗',
  airplane: '✈️',
  earth_africa: '🌍',
  white_check_mark: '✅',
  heavy_check_mark: '✔️',
  ballot_box_with_check: '☑️',
  x: '❌',
  negative_squared_cross_mark: '❎',
  warning: '⚠️',
  no_entry: '⛔',
  question: '❓',
  exclamation: '❗',
  bangbang: '‼️',
  red_circle: '🔴',
  green_circle: '🟢',
  yellow_circle: '🟡',
  large_blue_circle: '🔵',
  hundred: '💯',
  100: '💯',
  ok: '🆗',
  new: '🆕',
  arrow_right: '➡️',
  arrow_left: '⬅️',
  arrow_up: '⬆️',
  arrow_down: '⬇️',
  recycle: '♻️',
  musical_note: '🎵',
  money_with_wings: '💸',
  moneybag: '💰',
  chart_with_upwards_trend: '📈',
  chart_with_downwards_trend: '📉',
  speech_balloon: '💬',
  thought_balloon: '💭',
  kiss: '💋',
  rose: '🌹',
  sunflower: '🌻',
  seedling: '🌱',
  four_leaf_clover: '🍀',
};

const SHORTCODE = /:([a-z0-9_+-]{1,40}):/g;

/** The text with every known `:code:` as its emoji. Unknown codes and lone colons stay. */
export function replaceShortcodes(text: string): string {
  if (!text.includes(':')) {
    return text;
  }
  return text.replace(SHORTCODE, (all, code: string) => EMOJI[code] ?? all);
}

/**
 * The `:code` being typed at the caret, when there is one: a colon after a space or the start,
 * then at least two code characters and no closing colon yet. Null otherwise.
 */
export function shortcodeAtCaret(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|[\s(])(:([a-z0-9_+-]{2,40}))$/.exec(before);
  if (match == null) {
    return null;
  }
  return { start: caret - match[2].length, query: match[3] };
}

/** Codes that start with the query first, then codes that contain it; one per emoji. */
export function emojiSuggestions(query: string, max = 6): { code: string; emoji: string }[] {
  const q = query.toLowerCase();
  const starts: string[] = [];
  const contains: string[] = [];
  for (const code of Object.keys(EMOJI)) {
    if (code.startsWith(q)) {
      starts.push(code);
    } else if (code.includes(q)) {
      contains.push(code);
    }
  }
  const seen = new Set<string>();
  const out: { code: string; emoji: string }[] = [];
  for (const code of [...starts, ...contains]) {
    const emoji = EMOJI[code];
    if (!seen.has(emoji)) {
      seen.add(emoji);
      out.push({ code, emoji });
    }
    if (out.length >= max) {
      break;
    }
  }
  return out;
}

/** Every emoji the map knows, once each, under its first code. */
export function emojiList(): { code: string; emoji: string }[] {
  const seen = new Set<string>();
  const out: { code: string; emoji: string }[] = [];
  for (const [code, emoji] of Object.entries(EMOJI)) {
    if (!seen.has(emoji)) {
      seen.add(emoji);
      out.push({ code, emoji });
    }
  }
  return out;
}

const RECENT_KEY = 'letibot-room-emoji-recent';
const RECENT_MAX = 16;

/** The emoji this browser picked last, newest first. */
export function recentEmoji(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((e): e is string => typeof e === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberEmoji(emoji: string): void {
  try {
    const next = [emoji, ...recentEmoji().filter((e) => e !== emoji)].slice(0, RECENT_MAX);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* storage refused: the picker still works without recents */
  }
}

/** The picker's list: recent first, then the rest; a query filters by code, starts first. */
export function pickerEmoji(query: string, recent: string[]): { code: string; emoji: string }[] {
  const all = emojiList();
  const q = query.trim().toLowerCase().replace(/^:|:$/g, '');
  if (q !== '') {
    return emojiSuggestions(q, all.length);
  }
  const codeOf = new Map(all.map((e) => [e.emoji, e.code]));
  const first = recent
    .filter((e) => codeOf.has(e))
    .map((e) => ({ code: codeOf.get(e) as string, emoji: e }));
  const firstSet = new Set(recent);
  return [...first, ...all.filter((e) => !firstSet.has(e.emoji))];
}

/** `text` with `emoji` put in at `[start, end)`, and where the caret lands after it. */
export function insertEmoji(
  text: string,
  start: number,
  end: number,
  emoji: string,
): { text: string; caret: number } {
  const next = `${text.slice(0, start)}${emoji}${text.slice(end)}`;
  return { text: next, caret: start + emoji.length };
}
