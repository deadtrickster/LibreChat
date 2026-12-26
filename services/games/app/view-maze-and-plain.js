/* Maze chase — the `realtime-maze` template, turn by turn.
 *
 * The tick is a later package: today every seat may move and the server
 * orders the moves, so a plain arrow pad is the honest view. `public.walls` is
 * a list of strings, `public.seats` maps a seat to its cell.
 */
renderers['realtime-maze'] = {
  title: 'Maze chase',
  draw: function (api, s) {
    var v = s.view || {};
    var p = v.public || {};
    var you = v.you;
    var walls = p.walls || [];
    var cols = walls.length ? walls[0].length : 0;
    var over = !!p.over;

    var b = api.board(p.maze_name || 'the maze', walls.length, cols, !over
      ? function (cell) {
          var at = (p.seats && p.seats[you]) || null;
          if (!at) {
            api.error('you hold no seat in this maze');
            return;
          }
          var dir = at[0] < cell[0] ? 'down' : at[0] > cell[0] ? 'up' : at[1] < cell[1] ? 'right' : at[1] > cell[1] ? 'left' : null;
          if (!dir) {
            return;
          }
          api.move('move', { dir: dir });
        }
      : null);
    for (var r = 0; r < walls.length; r++) {
      for (var c = 0; c < walls[r].length; c++) {
        if (walls[r].charAt(c) === '#') {
          b.put(r, c, 'wall');
        }
      }
    }
    if (p.goal) {
      b.put(p.goal[0], p.goal[1], 'goal', '\u2605');
    }
    Object.keys(p.seats || {}).forEach(function (seat) {
      var at = p.seats[seat];
      b.put(at[0], at[1], seat === you ? 'pick' : null, seat === you ? '\u263a' : '\u00b7', '#0b7285');
    });

    if (over) {
      api.status(p.winner === you ? 'you reached the star' : 'the round is over: ' + (p.winner || 'nobody') + ' won');
      return;
    }
    api.status('tap a cell next to you to step that way');
    [
      ['up', '\u2191'],
      ['down', '\u2193'],
      ['left', '\u2190'],
      ['right', '\u2192'],
    ].forEach(function (d) {
      api.button(d[1], function () {
        api.move('move', { dir: d[0] });
      }, 'game-move-' + d[0]);
    });
    api.button('quit', function () {
      api.move('quit', {});
    }, 'game-quit');
  },
};

/* The fallback for a game written from scratch: there is no board for it yet,
 * so the seat's own state is shown as it arrived and the moves the rules
 * declare are the only thing offered. A model that authored the game can read
 * this and know what to write next.
 */
renderers['plain'] = {
  title: 'Game',
  draw: function (api, s) {
    var v = s.view || {};
    var p = v.public || {};
    if (s.status === 'lobby') {
      api.status('the match is in the lobby: a seat is still open');
    } else if (p.over) {
      api.status('the match is over' + (p.winner ? ': ' + p.winner + ' won' : ''));
    } else if (p.turn) {
      api.status(p.turn === v.you ? 'your turn' : p.turn + ' is to move');
    } else {
      api.status('seq ' + (v.seq === undefined ? 0 : v.seq));
    }
    var pre = document.createElement('pre');
    pre.className = 'state';
    pre.setAttribute('data-testid', 'game-state');
    pre.textContent = JSON.stringify({ public: p, secret: v.secret || null }, null, 1);
    api.boards.appendChild(pre);
    api.button('refresh', function () {
      api.refresh();
    }, 'game-refresh');
  },
};
