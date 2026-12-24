import { findPromptRow, turnReplyText } from '../recover';
import type { LetibotHistoryItem } from '../recover';

const AT = 1_800_000_000_000;
const row = (seq: number, role: string, text: string, turn: string | null, ts = AT + seq * 1000) =>
  ({ seq, role, text, ts, turn_id: turn }) as LetibotHistoryItem;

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
