/* Grid push — the `grid-push` template, in 2D.
 *
 * The 3D dino scene (three.js, an orbit camera, the covered nest) is a later
 * package and plugs in as another renderer under a new `view_kind`; this one
 * draws the same `public` state from above so the game is playable today. The
 * arrows live outside the board because a phone needs them whatever the
 * pixels look like.
 */
renderers['grid-push'] = {
  title: 'Grid push',
  draw: function (api, s) {
    var v = s.view || {};
    var p = v.public || {};
    var rows = p.board || [];
    var cols = rows.length ? rows[0].length : 0;
    var b = api.board(p.level_name || 'level ' + ((p.level || 0) + 1), rows.length, cols, null);
    for (var r = 0; r < rows.length; r++) {
      for (var c = 0; c < rows[r].length; c++) {
        var ch = rows[r].charAt(c);
        if (ch === '#') {
          b.put(r, c, 'wall');
        } else if (ch === 'o') {
          b.put(r, c, 'goal', '\u25cb');
        }
      }
    }
    (p.boxes || []).forEach(function (box) {
      var on = rows[box[0]] && rows[box[0]].charAt(box[1]) === 'o';
      b.put(box[0], box[1], on ? 'hit' : null, on ? '\u25cf' : '\u25a0', on ? '#e17055' : '#495057');
    });
    if (p.player) {
      b.put(p.player[0], p.player[1], 'pick', '\u263a', '#0b7285');
    }

    if (p.finished) {
      var total = (p.records || []).reduce(function (n, rec) {
        return n + (rec.pushes || 0);
      }, 0);
      api.status('all ' + (p.records || []).length + ' levels solved in ' + total + ' pushes');
      return;
    }
    if (p.solved) {
      api.status('level solved with ' + p.pushes + ' pushes: take `next`');
      api.button('next level', function () {
        api.move('next', {});
      }, 'game-next');
      return;
    }
    api.status('level ' + ((p.level || 0) + 1) + ': ' + (p.on_goal || 0) + ' of ' + (p.goals || []).length + ' boxes on their rings, ' + (p.pushes || 0) + ' pushes');
    [
      ['up', '\u2191'],
      ['down', '\u2193'],
      ['left', '\u2190'],
      ['right', '\u2192'],
    ].forEach(function (d) {
      api.button(d[1] + ' ' + d[0], function () {
        api.move('step', { dir: d[0] });
      }, 'game-step-' + d[0]);
    });
    api.button('undo', function () {
      api.move('undo', {});
    }, 'game-undo');
    api.button('restart', function () {
      api.move('restart', {});
    }, 'game-restart');
  },
};
