/* Checkers — the `grid-turns` template.
 *
 * The board is `public.board`, 8 rows of 8 small integers: 1 light man,
 * 2 light king, -1 dark man, -2 dark king, 0 water. A chain is many logged
 * moves, so while `public.must_from` names a cell only that cell may move and
 * this frame only offers its destinations.
 */
renderers['grid-turns'] = {
  title: 'Checkers',
  pick: null,
  draw: function (api, s) {
    var self = this;
    var v = s.view || {};
    var p = v.public || {};
    var you = v.you;
    var rows = p.board || [];
    var cols = rows.length ? rows[0].length : 0;
    var over = !!p.over;
    var mine_turn = p.turn === you;
    var must = p.must_from || null;

    function tap(cell) {
      if (must) {
        api.move('move', { from: must, to: cell });
        self.pick = null;
        return;
      }
      if (self.pick) {
        var from = self.pick;
        self.pick = null;
        api.move('move', { from: from, to: cell });
        return;
      }
      self.pick = cell;
      api.redraw();
    }

    var b = api.board(must ? 'chain: finish with the marked piece' : null, rows.length, cols, !over && mine_turn ? tap : null);
    for (var r = 0; r < rows.length; r++) {
      for (var c = 0; c < rows[r].length; c++) {
        var piece = rows[r][c];
        if (!piece) {
          continue;
        }
        var light = piece > 0;
        var king = Math.abs(piece) === 2;
        b.put(
          r,
          c,
          null,
          king ? (light ? '\u265a' : '\u265b') : light ? '\u25cb' : '\u25cf',
          light ? '#0b7285' : '#212529'
        );
      }
    }
    if (self.pick && !over) {
      b.put(self.pick[0], self.pick[1], 'pick');
    }
    if (must) {
      b.put(must[0], must[1], 'pick');
    }

    if (over) {
      api.status(
        p.result
          ? 'over: ' + p.result
          : p.winner === you
            ? 'you took the board'
            : 'the board is lost'
      );
      return;
    }
    api.status(
      mine_turn
        ? must
          ? 'this piece must jump again: tap where it lands'
          : 'your turn: tap a piece, then where it goes'
        : (p.counts && p.counts[you] !== undefined ? 'you hold ' + p.counts[you] + ' pieces — ' : '') + 'the other seat is moving'
    );
    if (mine_turn) {
      api.button('resign', function () {
        api.move('resign', {});
      }, 'game-resign');
    }
  },
};
