// Tic-tac-toe, the smallest full game: two seats, one move, a win line.
// The server ends turns from `active`; the game only tracks the board.
const game = {
  name: 'Tic tac toe',
  players: { min: 2, max: 2 },

  setup: function (ctx) {
    return {
      public: {
        board: [null, null, null, null, null, null, null, null, null],
        turn: ctx.players[0],
        winner: null,
        over: false
      }
    };
  },

  active: function (state) {
    if (state.public.over) return [];
    return [state.public.turn];
  },

  moves: {
    play: {
      args: {
        type: 'object',
        properties: { cell: { type: 'integer', minimum: 0, maximum: 8 } },
        required: ['cell'],
        additionalProperties: false
      },
      run: function (state, ctx) {
        var p = state.public;
        if (p.over) return invalid('the game is over: press restart to play again');
        if (p.board[ctx.args.cell] !== null) {
          return invalid('cell ' + ctx.args.cell + ' already holds ' + p.board[ctx.args.cell] + ': pick an empty cell');
        }
        var mark = p.turn === 'p0' ? 'X' : 'O';
        p.board[ctx.args.cell] = mark;
        var win = winning_line(p.board);
        if (win) {
          p.winner = p.turn;
          p.over = true;
          p.line = win;
        } else if (p.board.every(function (c) { return c !== null; })) {
          p.winner = 'draw';
          p.over = true;
        } else {
          p.turn = p.turn === 'p0' ? 'p1' : 'p0';
        }
        return state;
      }
    }
  },

  // A plain bot: take the first empty cell. Levels 1-4 would deepen the
  // search; the shape is what the engine calls.
  bot: function (state, player, random, level) {
    for (var i = 0; i < 9; i++) {
      if (state.public.board[i] === null) return { move: 'play', args: { cell: i } };
    }
    return null;
  }
};

function winning_line(board) {
  var lines = [
    [0, 1, 2], [3, 4, 5], [6, 7, 8],
    [0, 3, 6], [1, 4, 7], [2, 5, 8],
    [0, 4, 8], [2, 4, 6]
  ];
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i];
    if (board[l[0]] && board[l[0]] === board[l[1]] && board[l[1]] === board[l[2]]) return l;
  }
  return null;
}
