/* Sea battle — the `hidden-grid` template.
 *
 * The fleet this frame draws is the reader's own: `view.secret` carries it and
 * nothing else's. The other fleet never reaches this document, so a sunk
 * ship's cells are the only thing that can turn a square into a hit.
 */
renderers['hidden-grid'] = {
  title: 'Sea battle',
  pick: null,
  draw: function (api, s) {
    var self = this;
    var v = s.view || {};
    var p = v.public || {};
    var you = v.you;
    var size = p.size || 8;
    var lengths = p.ships || [];
    var fleet = (v.secret && v.secret.fleet) || [];
    var phase = p.phase || 'place';
    var over = !!p.over;
    var mine_turn = p.turn === you;
    var next = null;
    for (var i = 0; i < fleet.length; i++) {
      if (!fleet[i]) {
        next = i;
        break;
      }
    }
    var placing = !over && phase === 'place' && next !== null;

    function place(dir) {
      var at = self.pick;
      self.pick = null;
      api.move('place', { ship: next, row: at[0], col: at[1], dir: dir });
    }

    // Your own fleet, and the cell you are standing the next ship on.
    var mine = api.board(
      placing ? 'your fleet — tap where ship ' + next + ' starts' : 'your fleet',
      size,
      size,
      placing
        ? function (cell) {
            self.pick = cell;
            api.redraw();
          }
        : null
    );
    for (var f = 0; f < fleet.length; f++) {
      (fleet[f] || []).forEach(function (c) {
        mine.put(c[0], c[1], 'ship', '\u25a0');
      });
    }
    if (placing && self.pick) {
      mine.put(self.pick[0], self.pick[1], 'pick', '\u25a1');
    }

    // The water you shoot at: the marks are what the server said came back.
    var shots = api.board(
      phase === 'place' ? 'the water you will shoot at' : 'your shots — tap to fire',
      size,
      size,
      !over && phase === 'battle' && mine_turn
        ? function (cell) {
            api.move('fire', { row: cell[0], col: cell[1] });
          }
        : null
    );
    var marked = {};
    ((p.sunk && p.sunk[you]) || []).forEach(function (gone) {
      (gone.cells || []).forEach(function (c) {
        marked[c[0] + '-' + c[1]] = 'hit';
      });
    });
    ((p.hits && p.hits[you]) || []).forEach(function (c) {
      var k = c[0] + '-' + c[1];
      if (!marked[k]) {
        marked[k] = 'miss';
      }
    });
    Object.keys(marked).forEach(function (k) {
      var rc = k.split('-');
      shots.put(+rc[0], +rc[1], marked[k], marked[k] === 'hit' ? '\u2715' : '\u00b7');
    });

    if (over) {
      api.status(p.winner === you ? 'you sank the last ship' : 'your last ship is gone');
      return;
    }
    if (placing) {
      api.status('place ship ' + next + ' (length ' + (lengths[next] || 1) + '): tap a cell, then a direction');
      if (self.pick) {
        api.button('horizontal', function () {
          place('h');
        }, 'game-place-h');
        api.button('vertical', function () {
          place('v');
        }, 'game-place-v');
        api.button('cancel', function () {
          self.pick = null;
          api.redraw();
        });
      } else {
        api.note('rows and columns run 0-' + (size - 1));
      }
      return;
    }
    if (phase === 'place') {
      api.status('waiting for the other seat to finish placing');
      return;
    }
    api.status(mine_turn ? 'your turn: tap water you have not shot' : 'the other seat is shooting');
  },
};
