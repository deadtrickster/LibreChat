/* Chess — the `chess` template.
 *
 * The position is one FEN in `public.fen`, so this frame draws it and nothing
 * else: legality is chess.js on the server and every refusal it makes comes
 * back as the sentence the model or the player reads. Tap a piece, tap a
 * square. A pawn that reaches the last rank uses the promotion the selector
 * says, defaulting to a queen.
 */
var CHESS_GLYPH = {
  k: '\u265a',
  q: '\u265b',
  r: '\u265c',
  b: '\u265d',
  n: '\u265e',
  p: '\u265f',
};

function fen_board(fen) {
  var rows = [[], [], [], [], [], [], [], []];
  var place = (fen || '').split(' ')[0] || '';
  var r = 0;
  var c = 0;
  for (var i = 0; i < place.length && r < 8; i++) {
    var ch = place.charAt(i);
    if (ch === '/') {
      r += 1;
      c = 0;
    } else if (ch >= '1' && ch <= '8') {
      c += Number(ch);
    } else {
      rows[r][c] = ch;
      c += 1;
    }
  }
  return rows;
}

function square(cell) {
  return String.fromCharCode(97 + cell[1]) + String(8 - cell[0]);
}

renderers['chess'] = {
  title: 'Chess',
  pick: null,
  promotion: 'q',
  draw: function (api, s) {
    var self = this;
    var v = s.view || {};
    var p = v.public || {};
    var you = v.you;
    var over = !!p.over;
    var as = p.turn === 'w' ? 'p0' : 'p1';
    var mine_turn = as === you;
    var rows = fen_board(p.fen);

    function tap(cell) {
      if (self.pick) {
        var from = self.pick;
        self.pick = null;
        var args = { from: square(from), to: square(cell) };
        // Only a pawn that reaches the last rank takes a promotion; sending
        // one anywhere else is a move the rules would have to refuse.
        var piece = rows[from[0]][from[1]];
        if (piece === 'P' && cell[0] === 7) {
          args.promotion = self.promotion;
        }
        api.move('move', args);
        return;
      }
      if (!rows[cell[0]][cell[1]]) {
        api.error('that square is empty: tap one of your pieces first');
        return;
      }
      self.pick = cell;
      api.redraw();
    }

    var b = api.board(null, 8, 8, !over && (mine_turn || you === null) ? tap : null);
    for (var r = 0; r < 8; r++) {
      for (var c = 0; c < 8; c++) {
        var ch = rows[r][c];
        b.put(r, c, (r + c) % 2 ? 'wall' : null, ch ? CHESS_GLYPH[ch.toLowerCase()] : '', ch && ch === ch.toLowerCase() ? '#212529' : '#f8f9fa');
      }
    }
    if (self.pick) {
      b.put(self.pick[0], self.pick[1], 'pick');
    }
    if (over) {
      api.status('over: ' + (p.result || 'the game ended'));
      return;
    }
    if (p.check) {
      api.status(as + ' is in check');
    } else {
      api.status(mine_turn ? 'your move: tap a piece, then its square' : as + ' is to move');
    }
    if (mine_turn) {
      api.choose('promote to %s', ['q', 'r', 'b', 'n'], 'game-promotion', function (value) {
        self.promotion = value;
      });
      api.button('resign', function () {
        api.move('resign', {});
      }, 'game-resign');
    }
  },
};
