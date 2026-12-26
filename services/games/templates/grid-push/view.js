// The grid-push view: the level from above, four big arrows for a phone, and
// undo, restart and next.
//
// Written against the gamekit contract (plan section 3): game.view,
// game.seats, game.onChange, game.move, grid(), ui, sfx. It imports nothing
// and touches no network.
//
// A renderer draws one state: { draw(view), resize(width, height),
// camera('orbit'|'chase') }. `grid2d` below is the one that exists today and
// it is enough to play. The dino 3D view - three.js, orbit and chase cameras,
// a covered nest that is plainly visible - is a later work package, and it
// plugs in by putting itself in `renderers.scene`; the frame then picks which
// one runs. Nothing else here changes: the 3D view reads the same public
// state, so the level, the rules and the log are unaffected by the choice of
// pixels. The arrows and the status line live outside the renderer because a
// phone needs them either way.

var renderers = {};

renderers.grid2d = {
  // The board is built at the level's size the first time there is a level
  // to draw; a match never changes it, so the taps stay bound.
  board: null,
  build: function (rows, cols) {
    if (this.board) return this.board;
    var b = grid({ cols: cols, rows: rows, checker: ['#efe3c8', '#d9c39a'] });
    b.onTap(step_towards);
    this.board = b;
    return b;
  },
  draw: function (v) {
    var p = v.public;
    var b = this.build(p.board.length, p.board[0].length);
    b.clear();
    for (var r = 0; r < p.board.length; r++) {
      for (var c = 0; c < p.board[r].length; c++) {
        var ch = p.board[r].charAt(c);
        if (ch === '#') b.piece([r, c], 'wall');
        else if (ch === 'o') b.mark([r, c], 'ring', '#e17055');
      }
    }
    for (var i = 0; i < p.boxes.length; i++) {
      var box = p.boxes[i];
      var on = p.board[box[0]].charAt(box[1]) === 'o';
      b.piece(box, on ? 'star' : 'disc', on ? { color: '#e17055' } : undefined);
    }
    b.piece(p.player, '●', { color: '#0984e3' });
  },
  resize: function () {},
  camera: function () {}
};

var renderer = renderers.grid2d;

function status_line(v) {
  var p = v.public;
  if (p.finished) {
    var total = p.records.reduce(function (n, r) { return n + r.pushes; }, 0);
    return 'all ' + p.records.length + ' levels solved, ' + total + ' pushes';
  }
  if (p.solved) {
    return 'level ' + (p.level + 1) + ' solved in ' + p.steps.length + ' steps - press next';
  }
  return 'level ' + (p.level + 1) + ' "' + p.level_name + '" - ' + p.on_goal + ' of ' +
    p.goals.length + ' on goals, ' + p.steps.length + ' steps';
}

function draw(v) {
  renderer.draw(v);
  ui.status(status_line(v));
}

function ask(move, args) {
  game.move(move, args || {}).then(function (r) {
    if (r && r.error) ui.toast(r.error);
  });
}

// Touch controls: 44 px or more on a phone, so four arrows rather than a
// keyboard. A wall or a jammed box is refused by the service and the
// sentence comes back as a toast; the board does not move first.
['up', 'down', 'left', 'right'].forEach(function (dir) {
  ui.button(dir, function () {
    ask('step', { dir: dir });
  });
});

// Tapping a cell beside the player is the same request as the arrow that
// points at it; anything further away is a toast, not a move.
function step_towards(at) {
  var p = game.view.public;
  var dr = at[0] - p.player[0];
  var dc = at[1] - p.player[1];
  if (Math.abs(dr) + Math.abs(dc) !== 1) {
    ui.toast('tap a cell next to the player: one step at a time');
    return;
  }
  ask('step', { dir: dr === -1 ? 'up' : dr === 1 ? 'down' : dc === -1 ? 'left' : 'right' });
}

ui.button('undo', function () {
  ask('undo');
});

ui.button('restart', function () {
  ask('restart');
});

// Only useful once a level is solved; the refusal sentence says so otherwise.
ui.button('next', function () {
  ask('next');
});

if (renderers.scene) {
  ui.button('3d', function () {
    renderer = renderers.scene;
    renderer.camera('orbit');
    draw(game.view);
  });
}

game.onChange(function (v, prev) {
  if (prev && v.public.solved && !prev.public.solved) sfx('win');
  else if (prev && v.public.pushes > prev.public.pushes) sfx('move');
  draw(v);
});
