// The maze view: the corridors, each runner, four arrows.
//
// Written against the gamekit contract (plan section 3): game.view,
// game.seats, game.onChange, game.move, grid(), ui, sfx. No imports, no
// network.
//
// The realtime part is not here because the engine does not run a tick yet:
// this draws what a tick game looks like from a client - every seat free to
// move at any moment - and the interpolation and the chaser arrive with WP9,
// along with `animate` to smooth the steps between server positions.

var board = null;

function build(n) {
  if (board) return;
  board = grid({ cols: n, rows: n, checker: ['#eceff1', '#cfd8dc'] });
  board.onTap(step_to);
}

function draw(v) {
  var p = v.public;
  build(p.walls[0].length);
  board.clear();
  for (var r = 0; r < p.walls.length; r++) {
    for (var c = 0; c < p.walls[r].length; c++) {
      if (p.walls[r].charAt(c) === '#') board.piece([r, c], 'wall');
    }
  }
  board.mark(p.goal, 'ring', '#00b894');
  var ids = Object.keys(p.seats);
  for (var i = 0; i < ids.length; i++) {
    board.piece(p.seats[ids[i]], ids[i] === v.you ? '●' : '○', {
      color: ids[i] === v.you ? '#0984e3' : '#2d3436'
    });
  }
  if (p.over) {
    ui.status(p.winner === 'draw' ? 'nobody is left in the maze' : p.winner + ' reached the goal');
    sfx(p.winner === v.you ? 'win' : 'lose');
    return;
  }
  ui.status('"' + p.maze_name + '" - ' + ids.length + ' runner' + (ids.length === 1 ? '' : 's') +
    ', tap a floor or press an arrow');
}

function step(dir) {
  game.move('move', { dir: dir }).then(function (r) {
    if (r && r.error) ui.toast(r.error);
  });
}

// A tap on a neighbour cell is the same request as an arrow; anything else
// is refused by the service, which is the only thing that knows the walls.
function step_to(at) {
  var v = game.view;
  var here = v.public.seats[v.you];
  if (!here) return;
  var dr = at[0] - here[0];
  var dc = at[1] - here[1];
  if (Math.abs(dr) + Math.abs(dc) !== 1) {
    ui.toast('one step at a time: tap a cell next to you');
    return;
  }
  step(dr === -1 ? 'up' : dr === 1 ? 'down' : dc === -1 ? 'left' : 'right');
}

['up', 'down', 'left', 'right'].forEach(function (dir) {
  ui.button(dir, function () {
    step(dir);
  });
});

ui.button('quit', function () {
  game.move('quit').then(function (r) {
    if (r && r.error) ui.toast(r.error);
  });
});

game.onChange(function (v, prev) {
  if (prev && v.public.over && !prev.public.over) sfx('win');
  draw(v);
});
