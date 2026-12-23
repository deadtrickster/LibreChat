// The checkers view: one board, tap a piece then tap where it goes.
//
// Written against the gamekit contract (plan section 3): game.view,
// game.seats, game.onChange, game.move, grid(), ui, sfx. No imports, no
// network: game.move is the only way out of the frame.
//
// The view has no rule book. It offers the squares the player tapped and
// shows the sentence the service sends back, which is also what tells a kid
// why a jump was forced.

var board = grid({
  cols: 8,
  rows: 8,
  checker: ['#efe0c4', '#9c6b3f'],
  // p1 sits at the top of the data and at the bottom of their own screen.
  flip: false
});

var selected = null;

function is_own(v, at) {
  var piece = v.public.board[at[0]][at[1]];
  if (v.you === 'p1') return piece < 0;
  return piece > 0;
}

function draw(v) {
  var p = v.public;
  board.clear();
  for (var r = 0; r < 8; r++) {
    for (var c = 0; c < 8; c++) {
      var piece = p.board[r][c];
      if (!piece) continue;
      var king = Math.abs(piece) === 2;
      board.piece([r, c], king ? 'king-disc' : 'disc', {
        color: piece > 0 ? '#f5f0e6' : '#2d3436'
      });
    }
  }
  if (selected) board.highlight([selected], '#7bed9f');
  if (p.must_from) board.highlight([p.must_from], '#fab1a0');

  if (p.over) {
    ui.status(p.winner === 'draw' ? 'a draw' : (p.winner === v.you ? 'you won - ' : '') + p.result);
    sfx(p.winner === v.you ? 'win' : 'lose');
    return;
  }
  var mine = v.you ? p.counts[v.you] : p.counts.p0;
  var theirs = v.you ? p.counts[v.you === 'p0' ? 'p1' : 'p0'] : p.counts.p1;
  ui.status(
    (p.turn === v.you ? 'your move' : 'waiting for the other seat') +
    ' - you have ' + mine + ', they have ' + theirs +
    (p.must_from ? ' - finish the jump' : '') +
    (p.force_capture ? '' : ' - captures are optional in this game')
  );
}

board.onTap(function (at) {
  var v = game.view;
  var p = v.public;
  if (p.over) {
    ui.toast('the game is over: ' + p.result);
    return;
  }
  if (!selected) {
    if (!is_own(v, at)) {
      ui.toast('that is not one of your pieces');
      return;
    }
    selected = at;
    draw(v);
    return;
  }
  if (selected[0] === at[0] && selected[1] === at[1]) {
    selected = null;
    draw(v);
    return;
  }
  var from = selected;
  selected = null;
  game.move('move', { from: from, to: at }).then(function (r) {
    if (r && r.error) ui.toast(r.error);
  });
});

ui.button('resign', function () {
  game.move('resign').then(function (r) {
    if (r && r.error) ui.toast(r.error);
  });
});

game.onChange(function (v, prev) {
  if (prev && v.public.ply > prev.public.ply) sfx('move');
  draw(v);
});
