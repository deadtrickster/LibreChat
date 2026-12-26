// The chess view: a board, the last move, and the game's own refusal
// sentences on the way back.
//
// Written against the gamekit contract (plan section 3), which the frame
// provides: game.view, game.seats, game.onChange, game.move, grid(), ui,
// sfx. This file imports nothing and reaches no network: the frame runs it
// with `connect-src 'none'`, so the only way anything leaves it is game.move.
//
// The view does not know chess. It draws the FEN, sends the square pair it
// was tapped for, and shows what the service said. That is the whole design:
// a view cannot cheat because it cannot decide.

var board = grid({
  cols: 8,
  rows: 8,
  labels: 'chess',
  checker: ['#f0d9b5', '#b58863']
});

// FEN reads top rank first; the board draws row 0 as rank 8.
var GLYPH = {
  K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
  k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟'
};

var selected = null;
var last = null;

function squares(fen) {
  var rows = fen.split(' ')[0].split('/');
  var out = [];
  for (var r = 0; r < rows.length; r++) {
    var row = [];
    for (var i = 0; i < rows[r].length; i++) {
      var ch = rows[r][i];
      if (ch >= '1' && ch <= '8') {
        for (var k = 0; k < Number(ch); k++) row.push(null);
      } else {
        row.push(ch);
      }
    }
    out.push(row);
  }
  return out;
}

function name(at) {
  return 'abcdefgh'[at[1]] + String(8 - at[0]);
}

function draw(v) {
  var p = v.public;
  var squares_of = squares(p.fen);
  board.clear();
  for (var r = 0; r < 8; r++) {
    for (var c = 0; c < 8; c++) {
      if (squares_of[r][c]) board.piece([r, c], GLYPH[squares_of[r][c]]);
    }
  }
  if (last) board.highlight([last[0], last[1]], '#f6e58d');
  if (selected) board.highlight([selected], '#7bed9f');
  if (p.over) {
    ui.status(p.result + (v.you && p.winner === v.you ? ' - you won' : ''));
    sfx(p.winner === 'draw' ? 'error' : 'win');
  } else {
    ui.status(
      (p.turn === 'w' ? 'white' : 'black') + ' to move' + (p.check ? ', in check' : '') +
      (p.san.length ? ' - last move ' + p.last : '')
    );
  }
}

function send(from, to, promotion) {
  var args = { from: name(from), to: name(to) };
  if (promotion) args.promotion = promotion;
  game.move('move', args).then(function (r) {
    if (r && r.error) {
      ui.toast(r.error);
      return;
    }
    last = [from, to];
  });
}

function tap(at, v) {
  var p = v.public;
  if (p.over) {
    ui.toast('the game is over: ' + p.result);
    return;
  }
  if (!selected) {
    if (!squares(p.fen)[at[0]][at[1]]) {
      ui.toast('nothing is on ' + name(at) + ': pick one of your pieces');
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
  var is_pawn = squares(p.fen)[selected[0]][selected[1]];
  var to_last_rank = is_pawn && (at[0] === 0 || at[0] === 7);
  if (to_last_rank) {
    ui.choose('promote to', ['queen', 'rook', 'bishop', 'knight']).then(function (n) {
      send(selected, at, ['q', 'r', 'b', 'n'][n] || 'q');
      selected = null;
    });
    return;
  }
  var from = selected;
  selected = null;
  send(from, at);
}

board.onTap(function (at) {
  tap(at, game.view);
});

// The frame replays the current view on load, so a view never has to ask.
game.onChange(function (v) {
  if (v.public.ply) sfx(v.public.captured ? 'capture' : 'move');
  draw(v);
});
