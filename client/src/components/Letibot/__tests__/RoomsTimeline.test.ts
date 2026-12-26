import type { LetibotRoomMessage, LetibotSeat } from '~/data-provider/Letibot/rooms';
import {
  avatarTone,
  buildTimeline,
  dayKey,
  dayWord,
  findSeat,
  GROUP_GAP_S,
  initials,
  lineSeconds,
  recentAuthors,
  seatPresence,
  shortName,
  snippet,
  timeLabel,
} from '../Rooms/timeline';
import type { TimelineGroup } from '../Rooms/timeline';
import { emojiSuggestions, replaceShortcodes, shortcodeAtCaret } from '../Rooms/emoji';
import { mentionsReader, splitText } from '../Rooms/remarkRoom';

/** Local noon on a day, in epoch seconds, so a test never straddles midnight by time zone. */
const noon = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12, 0, 0).getTime() / 1000;
const DAY1 = noon(2026, 12, 23);
const DAY2 = noon(2026, 12, 24);

function line(seq: number, ts: number, author = 'alex', over: Partial<LetibotRoomMessage> = {}) {
  return {
    seq,
    ts,
    author,
    kind: 'operator',
    to: null,
    thread: null,
    text: `line ${seq}`,
    ...over,
  } as LetibotRoomMessage;
}

function seat(over: Partial<LetibotSeat> = {}): LetibotSeat {
  return {
    name: 'helper@box1',
    id: 'cc@box1',
    seat_id: 'box1/cc-1',
    kind: 'external',
    connected: true,
    project: '',
    label: '',
    doing: '',
    box: 'box1',
    ...over,
  };
}

const groups = (items: ReturnType<typeof buildTimeline>) =>
  items.filter((item): item is TimelineGroup => item.type === 'group');

describe('buildTimeline', () => {
  test('one author within five minutes is one group under one day', () => {
    const items = buildTimeline(
      [line(1, DAY1), line(2, DAY1 + 60), line(3, DAY1 + 60 + GROUP_GAP_S)],
      'operator',
    );
    expect(items.map((item) => item.type)).toEqual(['day', 'group']);
    expect(groups(items)[0].lines.map((l) => l.seq)).toEqual([1, 2, 3]);
  });

  test('a gap over five minutes starts a new group', () => {
    const items = buildTimeline([line(1, DAY1), line(2, DAY1 + GROUP_GAP_S + 1)], 'operator');
    expect(groups(items).map((g) => g.lines.length)).toEqual([1, 1]);
  });

  test('another author between two lines splits them', () => {
    const items = buildTimeline(
      [line(1, DAY1), line(2, DAY1 + 10, 'sam'), line(3, DAY1 + 20)],
      'operator',
    );
    expect(groups(items).map((g) => g.author)).toEqual(['alex', 'sam', 'alex']);
  });

  test('a new day is a separator and a new group, even within five minutes', () => {
    const midnight = new Date(2026, 11, 24, 0, 0, 0).getTime() / 1000;
    const items = buildTimeline([line(1, midnight - 60), line(2, midnight + 60)], 'operator');
    expect(items.map((item) => item.type)).toEqual(['day', 'group', 'day', 'group']);
    expect(items.filter((i) => i.type === 'day').map((i) => (i as { day: string }).day)).toEqual([
      '2026-12-23',
      '2026-12-24',
    ]);
  });

  test('milliseconds read as the same moment as seconds', () => {
    const items = buildTimeline([line(1, DAY2), line(2, (DAY2 + 30) * 1000)], 'operator');
    expect(items.filter((i) => i.type === 'day')).toHaveLength(1);
    expect(groups(items)[0].lines).toHaveLength(2);
    expect(lineSeconds(DAY2 * 1000)).toBe(DAY2);
  });

  test('the operator and the reader’s own seat are own groups', () => {
    const items = buildTimeline(
      [line(1, DAY1, 'operator'), line(2, DAY1 + 5, 'me@box1'), line(3, DAY1 + 9, 'sam')],
      'me@box1',
    );
    expect(groups(items).map((g) => [g.author, g.own])).toEqual([
      ['operator', true],
      ['me@box1', true],
      ['sam', false],
    ]);
  });

  test('a line with no time joins the group before it and opens no day', () => {
    const items = buildTimeline([line(1, DAY1), line(2, 0)], 'operator');
    expect(items.map((item) => item.type)).toEqual(['day', 'group']);
    expect(groups(items)[0].lines).toHaveLength(2);
  });
});

describe('days and times', () => {
  test('today and yesterday are words, older days are dates', () => {
    const now = new Date(2026, 11, 24, 9, 0, 0);
    expect(dayWord('2026-12-24', now)).toBe('today');
    expect(dayWord('2026-12-23', now)).toBe('yesterday');
    expect(dayWord('2026-12-20', now)).toBeNull();
    /* Across a month boundary. */
    expect(dayWord('2026-11-30', new Date(2026, 11, 1, 1))).toBe('yesterday');
    expect(dayKey(now)).toBe('2026-12-24');
  });

  test('times are on a 24-hour clock in every locale', () => {
    const evening = new Date(2026, 11, 24, 22, 1).getTime() / 1000;
    for (const locale of ['en-US', 'en', 'ru', 'de']) {
      expect(timeLabel(evening, locale)).toMatch(/^22[:.]01$/);
    }
    expect(timeLabel(0, 'en')).toBe('');
  });
});

describe('people and agents', () => {
  test('initials take the first letter of up to two words, without the box', () => {
    expect(initials('alex')).toBe('A');
    expect(initials('letibot@box1')).toBe('L');
    expect(initials('rooms-design@box1')).toBe('RD');
    expect(initials('…c0de@box1')).toBe('C');
    expect(initials('')).toBe('?');
    expect(shortName('sam@box2')).toBe('sam');
  });

  test('a seat keeps its colour wherever its handle is written with or without a box', () => {
    expect(avatarTone('sam@box2')).toBe(avatarTone('sam'));
    expect(avatarTone('sam')).not.toBe(avatarTone('alex'));
  });

  test('presence: live, held when it cannot act, asleep when gone, unknown when unlisted', () => {
    expect(seatPresence(seat())).toBe('live');
    expect(seatPresence(seat({ state: 'turn', can_act: true }))).toBe('live');
    expect(seatPresence(seat({ state: 'rate_limited', can_act: false }))).toBe('held');
    expect(seatPresence(seat({ state: 'waiting' }))).toBe('held');
    expect(seatPresence(seat({ connected: false }))).toBe('asleep');
    expect(seatPresence(seat({ state: 'stopped' }))).toBe('asleep');
    expect(seatPresence(undefined)).toBeNull();
  });

  test('a dm peer finds its seat by handle or by name alone', () => {
    const seats = [seat(), seat({ name: 'sam', id: 'sam', kind: 'operator' })];
    expect(findSeat(seats, 'helper@box1')?.id).toBe('cc@box1');
    expect(findSeat(seats, 'helper')?.id).toBe('cc@box1');
    expect(findSeat(seats, 'nobody@box1')).toBeUndefined();
  });

  test('the facepile is the newest distinct voices other than the reader', () => {
    const rows = [
      line(1, DAY1, 'alex'),
      line(2, DAY1, 'sam'),
      line(3, DAY1, 'operator'),
      line(4, DAY1, 'alex'),
    ];
    expect(recentAuthors(rows, 'operator')).toEqual(['alex', 'sam']);
  });

  test('a reply quotes the first words of its root, without markup or pictures', () => {
    expect(snippet('**the gate** is `green`\n![a](blob:x)')).toBe('the gate is green');
    expect(snippet('x'.repeat(100), 10)).toHaveLength(10);
    expect(snippet('Run it with\n```bash\nnpm run e2e\n```')).toBe('Run it with npm run e2e');
    expect(snippet('see [the report](https://x.test/r)')).toBe('see the report');
  });
});

describe('emoji', () => {
  test('known shortcodes become emoji, unknown ones and times stay as typed', () => {
    expect(replaceShortcodes('love it :heart: :+1: :tada:')).toBe('love it ❤️ 👍 🎉');
    expect(replaceShortcodes(':not_an_emoji: at 10:30:00')).toBe(':not_an_emoji: at 10:30:00');
  });

  test('the code being typed at the caret is offered, a closed one is not', () => {
    expect(shortcodeAtCaret('so :hea', 7)).toEqual({ start: 3, query: 'hea' });
    expect(shortcodeAtCaret(':he', 3)).toEqual({ start: 0, query: 'he' });
    expect(shortcodeAtCaret('so :h', 5)).toBeNull();
    expect(shortcodeAtCaret('a:hea', 5)).toBeNull();
    expect(shortcodeAtCaret('so :heart: ', 11)).toBeNull();
  });

  test('suggestions put prefix matches first and show each emoji once', () => {
    const found = emojiSuggestions('heart');
    expect(found[0]).toEqual({ code: 'heart', emoji: '❤️' });
    expect(new Set(found.map((f) => f.emoji)).size).toBe(found.length);
    expect(emojiSuggestions('thumbs').map((f) => f.emoji)).toEqual(['👍', '👎']);
  });
});

describe('the room text pass', () => {
  test('newlines are breaks, mentions are spans, emoji are converted', () => {
    const nodes = splitText('hi @sam :wave:\nsee @alex@box1.', ['operator']);
    expect(nodes.map((n) => n.type)).toEqual([
      'text',
      'roomMention',
      'text',
      'break',
      'text',
      'roomMention',
      'text',
    ]);
    expect(nodes[1].children?.[0].value).toBe('@sam');
    expect(nodes[2].value).toBe(' 👋');
    expect(nodes[5].data?.hProperties?.dataMention).toBe('alex@box1');
    expect(nodes[6].value).toBe('.');
  });

  test('an address with an at sign is not a mention', () => {
    const nodes = splitText('mail kid@example.test', []);
    expect(nodes.map((n) => n.type)).toEqual(['text']);
  });

  test('a mention of the reader is marked, with or without the box', () => {
    expect(mentionsReader('operator', ['operator'])).toBe(true);
    expect(mentionsReader('me@box1', ['me'])).toBe(true);
    expect(mentionsReader('sam', ['operator'])).toBe(false);
    const nodes = splitText('@operator look', ['operator']);
    expect(nodes[0].data?.hProperties?.dataMe).toBe('true');
  });
});
