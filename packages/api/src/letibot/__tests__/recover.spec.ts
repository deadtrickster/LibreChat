import { findPromptRow, noteFence, recoveredMessage, turnReplyText } from '../recover';
import type { LetibotHistoryItem } from '../recover';

const AT = 1_800_000_000_000;
const row = (
  seq: number,
  role: string,
  text: string,
  turn: string | null,
  ts = AT + seq * 1000,
  of?: string,
) => ({ seq, role, text, ts, turn_id: turn, ...(of ? { of } : {}) }) as LetibotHistoryItem;

describe('findPromptRow', () => {
  const items = [
    row(0, 'user', 'go on', 't#0', AT - 3 * 60 * 60_000),
    row(1, 'assistant', 'first', 't#0'),
    row(2, 'user', 'go  on\n', 't#2', AT + 5_000),
    row(3, 'assistant', 'second', 't#2'),
  ];

  test('the same words sent closest to when the chat sent them', () => {
    expect(findPromptRow(items, { text: 'go on', createdAt: AT })?.seq).toBe(2);
  });

  test('words sent far from the chat are another prompt, and no words are no prompt', () => {
    expect(findPromptRow([items[0]], { text: 'go on', createdAt: AT })).toBeNull();
    expect(findPromptRow(items, { text: '   ', createdAt: AT })).toBeNull();
    expect(findPromptRow(items, { text: 'something else', createdAt: AT })).toBeNull();
  });
});

describe('turnReplyText', () => {
  test("the turn's rows after its prompt, in order, and nothing of the next turn", () => {
    const items = [
      row(4, 'assistant', 'done', 't#1'),
      row(1, 'user', 'measure', 't#1'),
      row(2, 'assistant', 'Starting.', 't#1'),
      row(3, 'tool', '```letibot-tool\n{}\n```', 't#1'),
      row(5, 'user', 'thanks', 't#5'),
      row(6, 'assistant', 'welcome', 't#5'),
    ];
    expect(turnReplyText(items, 't#1', 1)).toBe('Starting.\n\n```letibot-tool\n{}\n```\n\ndone');
  });
});

describe('a wake turn is not the prompt turn', () => {
  const tail = (turn: (seq: number) => string, wake: boolean) =>
    [
      row(10, 'user', 'touch scroll', 't#10'),
      row(11, 'tool', '```letibot-tool\n{}\n```', 't#10'),
      row(12, 'assistant', 'Touch scroll report.', 't#10'),
      row(13, 'notice', '[monitor] beyond the ask: wrote x.js', 't#10', undefined, 'monitor'),
      row(14, 'notice', '[restart] daemon restarted', turn(14), undefined, 'restart'),
      row(
        15,
        'notice',
        '[meanwhile] 2 room messages while you worked',
        turn(14),
        undefined,
        'meanwhile',
      ),
      row(16, 'assistant', 'Standing by.', turn(14)),
      row(17, 'notice', '#7305 [host] from a@b (s) to all\n> stack 8', turn(17), undefined, 'room'),
      row(18, 'assistant', 'Nothing pending.', turn(17)),
    ].map((item) =>
      wake && (item.seq === 14 || item.seq === 17) ? { ...item, wake: true as const } : item,
    );

  test('a head that marks wakes: the reply ends at the next turn id', () => {
    const text = turnReplyText(
      tail((seq) => `t#${seq}`, true),
      't#10',
      10,
    );
    expect(text).toContain('Touch scroll report.');
    expect(text).toContain('beyond the ask');
    expect(text).not.toContain('Standing by.');
    expect(text).not.toContain('restarted');
  });

  test('an older head gives wakes the prompt turn id: a delivery after the answer ends it', () => {
    const text = turnReplyText(
      tail(() => 't#10', false),
      't#10',
      10,
    );
    expect(text).toContain('Touch scroll report.');
    expect(text).toContain('beyond the ask');
    expect(text).not.toContain('restarted');
    expect(text).not.toContain('Standing by.');
    expect(text).not.toContain('Nothing pending.');
  });

  test('an older head: a delivery inside a running turn stays in it', () => {
    const items = [
      row(1, 'user', 'measure', 't#1'),
      row(2, 'assistant', 'Reading.', 't#1'),
      row(3, 'tool', '```letibot-tool\n{}\n```', 't#1'),
      row(4, 'notice', '#41 [host] from a@b (s) to all\n> gate green', 't#1'),
      row(5, 'assistant', 'Done.', 't#1'),
    ];
    expect(turnReplyText(items, 't#1', 1).split('\n\n')).toHaveLength(4);
  });
});

describe('notes the harness put in the session', () => {
  const MONITOR = '[monitor] beyond the ask: wrote /tmp/x.js outside the worktree';
  const ROOM = '#7448 [host] from letibot@staging (external) to all, announce';

  test('a notice row is a notice fence, never prose of the answer', () => {
    const items = [
      row(1, 'user', 'measure', 't#1'),
      row(2, 'notice', MONITOR, 't#1'),
      row(3, 'notice', ROOM, 't#1'),
      row(4, 'assistant', 'Measured: 52px.', 't#1'),
    ];
    const text = turnReplyText(items, 't#1', 1);
    const blocks = text.split('\n\n');
    expect(blocks[2]).toBe('Measured: 52px.');
    expect(blocks[0].startsWith('```letibot-notice\n')).toBe(true);
    expect(JSON.parse(blocks[0].split('\n')[1])).toEqual({
      version: 1,
      level: 'info',
      code: 'transcript_note',
      text: MONITOR,
      model: '',
      since_ms: 0,
    });
    expect(JSON.parse(blocks[1].split('\n')[1]).text).toBe(ROOM);
  });

  test("head-api's kind is the note's code when it names one this fork knows", () => {
    const at = (of?: string) =>
      JSON.parse(noteFence({ ...row(3, 'notice', ROOM, 't#1'), of }).split('\n')[1]).code;
    expect(at('room')).toBe('room');
    expect(at('monitor')).toBe('monitor');
    expect(at('elsewhere')).toBe('transcript_note');
    expect(at(undefined)).toBe('transcript_note');
  });
});

describe('recoveredMessage', () => {
  const tool = {
    version: 2,
    id: 'call_read_1',
    name: 'read',
    target: 'notes.txt',
    outcome: 'ok',
    summary: '1| one',
    output: '1| one\n',
  };
  const fence = '```letibot-tool\n' + JSON.stringify(tool) + '\n```';

  test('a tool fence in the history comes back as a tool_call part, not text', () => {
    const reply = recoveredMessage(`Reading.\n\n${fence}\n\nDone.`, { messageId: 'm-1' });
    const kinds = reply.content.map((part) => part.type);
    expect(kinds).toEqual(['text', 'tool_call', 'text']);
    expect(JSON.stringify(reply.content)).not.toContain('```letibot-tool');
    expect(reply.text).not.toContain('```letibot-tool');
    expect(reply.text).toContain('Reading.');
  });

  test('prose with no fence is kept as it is', () => {
    const reply = recoveredMessage('Just words.');
    expect(reply.content).toEqual([{ type: 'text', text: 'Just words.' }]);
    expect(reply.text).toBe('Just words.');
  });

  test('a note is a notice part after the prose; no fence is left in the text', () => {
    const note = noteFence(row(3, 'notice', '[monitor] x', 't#1'));
    const reply = recoveredMessage(`Done.\n\n${note}`);
    expect(reply.content.map((part) => part.type)).toEqual(['text', 'notice']);
    expect(reply.text).toBe('Done.');
    expect(JSON.stringify(reply.content)).not.toContain('letibot-notice');
  });
});
