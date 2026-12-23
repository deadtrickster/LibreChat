// The sea battle view: your water on the left, the water you shoot at on the
// right.
//
// Written against the gamekit contract (plan section 3): game.view,
// game.seats, game.onChange, game.move, grid(), ui, sfx. No imports, no
// network.
//
// `game.view.secret` holds your own fleet and nothing else: the service
// never sends the other fleet, so this file has nothing to hide and nothing
// to leak. A sunk ship appears in public at the moment it goes down, which
// is why the right-hand board can mark it without knowing anything else.

// The boards are built once the first view says how big the water is: a
// match never changes size, and a board keeps the taps bound to it.
var own_water = null;
var target = null;
var horizontal = true;

function build_boards(n) {
  if (own_water) return;
  own_water = grid({ cols: n, rows: n, into: 'main', checker: ['#cfe9f3', '#a9d3e5'] });
  target = grid({ cols: n, rows: n, into: 'side', checker: ['#dfe9ef', '#b8c9d4'] });
  own_water.onTap(place_or_toast);
  target.onTap(fire_or_toast);
}

function next_ship(v) {
  var fleet = v.secret ? v.secret.fleet : [];
  for (var i = 0; i < fleet.length; i++) {
    if (fleet[i] === null) return i;
  }
  return -1;
}

function draw(v) {
  var p = v.public;
  build_boards(p.size);
  own_water.clear();
  target.clear();

  if (v.secret) {
    for (var i = 0; i < v.secret.fleet.length; i++) {
      var ship = v.secret.fleet[i];
      if (!ship) continue;
      for (var c = 0; c < ship.length; c++) own_water.piece(ship[c], 'ship');
    }
  }
  // Your own shots, on the water you are aiming at.
  var mine = v.you ? p.hits[v.you] : [];
  for (var h = 0; h < mine.length; h++) {
    own_water.mark(mine[h], 'dot', '#d63031');
  }
  var sunk = v.you ? p.sunk[v.you] : [];
  for (var s = 0; s < sunk.length; s++) {
    for (var k = 0; k < sunk[s].cells.length; k++) {
      target.piece(sunk[s].cells[k], 'ship', { color: '#2d3436' });
    }
  }
  for (var m = 0; m < mine.length; m++) target.mark(mine[m], 'cross', '#636e72');

  if (p.over) {
    ui.status(p.winner === v.you ? 'you won the battle' : 'your fleet is at the bottom');
    sfx(p.winner === v.you ? 'win' : 'lose');
    return;
  }
  if (p.phase === 'place') {
    var which = next_ship(v);
    ui.status(
      which >= 0
        ? 'place ship ' + (which + 1) + ' of ' + p.ships.length + ' (length ' + p.ships[which] +
          ') - tap your water, ' + (horizontal ? 'flat' : 'upright')
        : 'your fleet is in the water - tap the other board to fire'
    );
  } else {
    ui.status(p.turn === v.you ? 'your shot - tap the other board' : 'waiting for their shot');
  }
}

function send(move, args) {
  game.move(move, args).then(function (r) {
    if (r && r.error) ui.toast(r.error);
  });
}

function place_or_toast(at) {
  var v = game.view;
  if (v.public.phase !== 'place') {
    ui.toast('the battle has begun: fire at the other board');
    return;
  }
  var which = next_ship(v);
  if (which < 0) {
    ui.toast('your fleet is in the water: fire at the other board');
    return;
  }
  send('place', { ship: which, row: at[0], col: at[1], dir: horizontal ? 'h' : 'v' });
}

function fire_or_toast(at) {
  var v = game.view;
  if (v.public.phase !== 'battle') {
    ui.toast('place your fleet first');
    return;
  }
  if (v.public.turn !== v.you) {
    ui.toast('not your shot yet');
    return;
  }
  send('fire', { row: at[0], col: at[1] });
}

ui.button('turn', function () {
  horizontal = !horizontal;
  draw(game.view);
});

game.onChange(function (v, prev) {
  if (prev && v.public.sunk && v.you && v.public.sunk[v.you].length > prev.public.sunk[v.you].length) {
    sfx('win');
  }
  draw(v);
});
