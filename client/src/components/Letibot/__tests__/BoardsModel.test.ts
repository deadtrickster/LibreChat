import type { LetibotSeat, LetibotSeatTodo } from '~/data-provider/Letibot/seats';
import { boardDetail, boardSections, operatorRows } from '../Boards/model';

const row = (over: Partial<LetibotSeatTodo> = {}): LetibotSeatTodo => ({
  content: 'a row',
  status: 'pending',
  by: 'model',
  when: null,
  needs: [],
  ...over,
});
const ask = row({ needs: [{ kind: 'operator', content: '' }] });

function seat(id: string, over: Partial<LetibotSeat> = {}): LetibotSeat {
  const box = id.split('/')[0];
  return {
    id,
    name: `${id.split('/')[1]}@${box}`,
    kind: id.includes('/cc-') ? 'cc-seat' : 'session',
    box,
    live: true,
    who: '',
    open_rows: [],
    last_activity_ms: null,
    ...over,
  };
}

test('operator waits rank before plain open rows, then row count', () => {
  const s = boardSections([
    seat('a/s-one', { open_rows: [row(), row(), row()] }),
    seat('a/s-two', { open_rows: [ask] }),
    seat('a/cc-three', { open_rows: [row()] }),
  ]);
  expect(s.open.map((x) => x.id)).toEqual(['a/s-two', 'a/s-one', 'a/cc-three']);
  expect(operatorRows(s.open[0])).toBe(1);
});

test('this box first, Claude Code before sessions; other boxes by box; plumbing apart', () => {
  const s = boardSections([
    seat('a/s-b'),
    seat('a/cc-z'),
    seat('c/s-far', { open_rows: null }),
    seat('b/cc-far', { open_rows: null }),
    seat('a/s-gatekeeper-0a1b2c3d'),
    seat('b/s-room-b-5e1f', { open_rows: null }),
  ]);
  expect(s.here.map((x) => x.id)).toEqual(['a/cc-z', 'a/s-b']);
  expect(s.elsewhere.map((g) => g.box)).toEqual(['b', 'c']);
  expect(s.infra.map((x) => x.id)).toEqual(['a/s-gatekeeper-0a1b2c3d', 'b/s-room-b-5e1f']);
});

test('a plumbing seat waiting on the operator is not folded away', () => {
  const s = boardSections([seat('a/s-gatekeeper-0a1b', { open_rows: [ask] })]);
  expect(s.open).toHaveLength(1);
  expect(s.infra).toHaveLength(0);
});

test('the detail line drops the handle and the no-facts sentence', () => {
  expect(boardDetail(seat('a/s-x', { name: 'x@a', who: 'x@a · the gate' }))).toBe('the gate');
  expect(boardDetail(seat('a/s-x', { name: 'x@a', who: 'x@a' }))).toBe('');
  expect(
    boardDetail(seat('a/s-x', { name: 'x@a', who: 'x@a · unknown: its daemon reports no facts' })),
  ).toBe('');
  expect(
    boardDetail(
      seat('a/s-x', {
        name: 'x@a',
        who: 'x@a · facts 5m old',
        state: 'unknown',
        says: 'facts 5m old',
      }),
    ),
  ).toBe('');
});
