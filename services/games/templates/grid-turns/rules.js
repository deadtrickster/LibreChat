// grid-turns: checkers on an 8x8, the two-player shape every tile game of
// this family shares - a board, a turn, a piece count and a winner.
//
// English draughts, with the three rules a kid meets first: a man steps one
// diagonal forward, a jump takes the piece it lands over and a jump chain
// must be finished with the same piece, and a capture is forced while one is
// on. `force_capture: false` turns the last of those off for a gentler game.
//
// A chain is a sequence of `move` calls by the same seat: while the jumping
// piece has another jump, public.must_from names it and nothing else may
// move. That keeps one turn many small logged moves, which is what makes a
// match replayable and a refusal specific.

// The pieces are small integers and the arg schemas name the board cells, so
// both are declared above `game`: the schemas are read while that object is
// being built, and below they would still be undefined at that moment.
var LIGHT_MAN = 1;
var LIGHT_KING = 2;
var DARK_MAN = -1;
var DARK_KING = -2;
var MAN = 1;
var KING = 2;

var CELL = {
  type: 'array',
  items: { type: 'integer', minimum: 0, maximum: 7 },
  minItems: 2,
  maxItems: 2
};

var ALL_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

const game = {
  name: 'Checkers',
  players: { min: 2, max: 2 },

  options: {
    type: 'object',
    properties: {
      force_capture: {
        type: 'boolean',
        description: 'a jump must be taken while one is on; true unless the lobby says otherwise'
      }
    },
    additionalProperties: false
  },

  setup: function (ctx) {
    var force = !(ctx.options && ctx.options.force_capture === false);
    var board = [[], [], [], [], [], [], [], []];
    for (var r = 0; r < 8; r++) {
      for (var c = 0; c < 8; c++) {
        var v = 0;
        if (is_dark(r, c)) {
          if (r >= 5) v = LIGHT_MAN;
          else if (r <= 2) v = DARK_MAN;
        }
        board[r][c] = v;
      }
    }
    return {
      public: {
        size: 8,
        board: board,
        turn: 'p0',
        must_from: null,
        force_capture: force,
        counts: { p0: 12, p1: 12 },
        kings: { p0: 0, p1: 0 },
        ply: 0,
        winner: null,
        over: false,
        result: null
      }
    };
  },

  active: function (state) {
    var p = state.public;
    return p.over ? [] : [p.turn];
  },

  moves: {
    move: {
      args: {
        type: 'object',
        properties: {
          from: CELL,
          to: CELL
        },
        required: ['from', 'to'],
        additionalProperties: false
      },
      run: function (state, ctx) {
        var p = state.public;
        if (p.over) {
          return invalid('the game is over (' + p.result + '): start a new match to play again');
        }
        var me = ctx.player;
        var from = ctx.args.from;
        var to = ctx.args.to;
        if (!lib.grid.inside(8, 8, from) || !lib.grid.inside(8, 8, to)) {
          return invalid('rows and columns run 0-7: ' + where(from) + ' and ' + where(to) +
            ' have to be inside the board');
        }
        var v = p.board[from[0]][from[1]];
        if (owner(v) !== me) {
          return invalid(what(v) + ' is on ' + where(from) + ': move one of your own pieces');
        }
        if (p.must_from && !lib.grid.same(p.must_from, from)) {
          return invalid('the piece that jumped must go on from ' + where(p.must_from) +
            ': finish the jump chain before moving anything else');
        }
        var jumps = jumps_for(p.board, from);
        var simple = simples_for(p.board, from);
        var hit = jumps.filter(function (j) { return lib.grid.same(j.to, to); });
        var step = simple.filter(function (s) { return lib.grid.same(s, to); });
        // A capture is owed by the turn, not by the piece named: any move that
        // takes nothing is refused while one is on, wherever it sits.
        if (!hit.length && p.force_capture && !p.must_from) {
          var forced = jumps_for_player(p.board, me);
          if (forced.length) {
            var first = forced[0];
            return invalid('a capture is on from ' + where(first.from) + ' to ' + where(first.to) +
              ': jumps are forced in this game (option force_capture)');
          }
        }
        if (!hit.length && !step.length) {
          var legal = jumps.concat(simple).map(function (m) { return m.to || m; });
          if (legal.length) {
            return invalid(where(from) + ' can go to ' + legal.map(where).join(', ') +
              ': pick one of those');
          }
          return invalid(where(from) + ' has nowhere to go: pick a piece that can move');
        }

        var mv = hit.length ? hit[0] : null;
        if (mv) {
          var taken = p.board[mv.captured[0]][mv.captured[1]];
          p.board[mv.captured[0]][mv.captured[1]] = 0;
          p.counts[other(me)] = p.counts[other(me)] - 1;
          if (Math.abs(taken) === KING) p.kings[other(me)] = p.kings[other(me)] - 1;
        }
        p.board[to[0]][to[1]] = v;
        p.board[from[0]][from[1]] = 0;
        p.ply = p.ply + 1;

        var promoted = false;
        if (Math.abs(v) === MAN && to[0] === last_row(me)) {
          p.board[to[0]][to[1]] = v > 0 ? LIGHT_KING : DARK_KING;
          p.kings[me] = p.kings[me] + 1;
          promoted = true;
        }

        // A man that did not become a king keeps jumping while it can.
        if (!promoted && mv && jumps_for(p.board, to).length) {
          p.must_from = to;
          return state;
        }
        p.must_from = null;
        p.turn = other(me);
        if (!player_has_moves(p.board, p.turn)) {
          p.over = true;
          p.winner = me;
          p.result = p.counts[p.turn] === 0 ? 'every piece of ' + p.turn + ' is taken'
            : p.turn + ' has no legal move';
        } else if (p.counts[me] === 0) {
          p.over = true;
          p.winner = other(me);
          p.result = 'every piece of ' + me + ' is taken';
        }
        return state;
      }
    },

    resign: {
      args: { type: 'object', properties: {}, additionalProperties: false },
      run: function (state, ctx) {
        var p = state.public;
        if (p.over) return invalid('the game is already over (' + p.result + ')');
        p.over = true;
        p.winner = other(ctx.player);
        p.result = ctx.player + ' resigned';
        return state;
      }
    }
  },

  bot: function (state, player, random, level) {
    var p = state.public;
    if (p.over) return null;
    var legal = legal_moves(p.board, p.must_from, player, p.force_capture);
    if (!legal.length) return null;
    var first;
    if (!level || level <= 1) {
      first = lib.grid.pick(legal, random);
    } else if (level === 2) {
      first = lib.grid.pick(prefer_captures(legal), random);
    } else {
      first = best_first_hop(p.board, p.must_from, player, level >= 4 ? 2 : 1);
      if (!first) first = lib.grid.pick(legal, random);
    }
    return { move: 'move', args: { from: first.from, to: first.to } };
  }
};

function is_dark(r, c) {
  return (r + c) % 2 === 1;
}

function owner(v) {
  return v > 0 ? 'p0' : v < 0 ? 'p1' : null;
}

function what(v) {
  if (v === 0) return 'an empty square';
  return (v > 0 ? 'a light ' : 'a dark ') + (Math.abs(v) === KING ? 'king' : 'man');
}

function where(at) {
  return 'row ' + at[0] + ', col ' + at[1];
}

function other(player) {
  return player === 'p0' ? 'p1' : 'p0';
}

// p0 starts at the bottom and climbs to row 0; p1 descends to row 7.
function last_row(player) {
  return player === 'p0' ? 0 : 7;
}

function dirs_for(v) {
  if (Math.abs(v) === KING) return ALL_DIRS;
  return v > 0 ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]];
}

function empty_at(board, at) {
  return board[at[0]][at[1]] === 0;
}

function simples_for(board, at) {
  var out = [];
  dirs_for(board[at[0]][at[1]]).forEach(function (d) {
    var to = [at[0] + d[0], at[1] + d[1]];
    if (lib.grid.inside(8, 8, to) && is_dark(to[0], to[1]) && empty_at(board, to)) out.push(to);
  });
  return out;
}

// A man jumps both forwards and backwards; a king jumps any way it steps.
function jumps_for(board, at) {
  var v = board[at[0]][at[1]];
  var out = [];
  if (v === 0) return out;
  ALL_DIRS.forEach(function (d) {
    var mid = [at[0] + d[0], at[1] + d[1]];
    var land = [at[0] + 2 * d[0], at[1] + 2 * d[1]];
    if (!lib.grid.inside(8, 8, land) || !is_dark(land[0], land[1])) return;
    var over = board[mid[0]][mid[1]];
    if (over === 0 || owner(over) === owner(v)) return;
    if (!empty_at(board, land)) return;
    out.push({ to: land, captured: mid });
  });
  return out;
}

function moves_of_piece(board, at) {
  var jumps = jumps_for(board, at);
  var simple = simples_for(board, at);
  return jumps.concat(simple);
}

function jumps_for_player(board, player) {
  var out = [];
  each_piece(board, player, function (at) {
    jumps_for(board, at).forEach(function (j) {
      out.push({ from: at, to: j.to, captured: j.captured });
    });
  });
  return out;
}

function legal_moves(board, must_from, player, force_capture) {
  if (must_from) {
    return jumps_for(board, must_from).map(function (j) {
      return { from: must_from, to: j.to, captured: j.captured };
    });
  }
  var jumps = jumps_for_player(board, player);
  if (force_capture && jumps.length) return jumps;
  var simple = [];
  each_piece(board, player, function (at) {
    simples_for(board, at).forEach(function (to) {
      simple.push({ from: at, to: to, captured: null });
    });
  });
  return jumps.concat(simple);
}

function player_has_moves(board, player) {
  return each_piece(board, player, function (at) {
    return moves_of_piece(board, at).length > 0;
  });
}

// Calls fn for every piece of `player`; returns true as soon as one of them
// says so, which is what player_has_moves wants.
function each_piece(board, player, fn) {
  for (var r = 0; r < 8; r++) {
    for (var c = 0; c < 8; c++) {
      var v = board[r][c];
      if (owner(v) !== player) continue;
      if (fn([r, c]) === true) return true;
    }
  }
  return false;
}

function prefer_captures(legal) {
  var jumps = legal.filter(function (m) { return m.captured; });
  return jumps.length ? jumps : legal;
}

// A material count: a man is one, a king three. Positive means light ahead.
function score(board) {
  var s = 0;
  for (var r = 0; r < 8; r++) {
    for (var c = 0; c < 8; c++) {
      var v = board[r][c];
      if (v > 0) s += v === KING ? 3 : 1;
      else if (v < 0) s -= Math.abs(v) === KING ? 3 : 1;
    }
  }
  return s;
}

function applies(board, mv) {
  var next = board.map(function (row) { return row.slice(); });
  var v = next[mv.from[0]][mv.from[1]];
  next[mv.from[0]][mv.from[1]] = 0;
  if (mv.captured) next[mv.captured[0]][mv.captured[1]] = 0;
  next[mv.to[0]][mv.to[1]] = v;
  if (Math.abs(v) === MAN && mv.to[0] === last_row(owner(v))) {
    next[mv.to[0]][mv.to[1]] = v > 0 ? LIGHT_KING : DARK_KING;
  }
  return next;
}

function apply_path(board, path) {
  var b = board;
  for (var i = 0; i < path.length; i++) b = applies(b, path[i]);
  return b;
}

// Every move the seat can make, with a jump chain folded into one entry
// whose `path` is its hops in order. The bot weighs a whole chain, then
// plays only its first hop: the service calls the bot again for the next.
function plans(board, must_from, player, force_capture) {
  if (must_from) return chains_from(board, must_from);
  var out = [];
  each_piece(board, player, function (at) {
    out = out.concat(chains_from(board, at));
  });
  if (force_capture) {
    var jumping = out.filter(function (pl) { return pl.path[0].captured; });
    if (jumping.length) return jumping;
  }
  return out;
}

function chains_from(board, at) {
  var jumps = jumps_for(board, at);
  if (!jumps.length) {
    return simples_for(board, at).map(function (to) {
      return { from: at, path: [{ from: at, to: to, captured: null }] };
    });
  }
  var out = [];
  walk(board, at, jumps, []);
  function walk(b, here, options, sofar) {
    for (var i = 0; i < options.length; i++) {
      // jumps_for names the landing and the victim; the hop needs the square
      // it left from before applies can put the piece down.
      var hop = { from: here, to: options[i].to, captured: options[i].captured };
      var after = applies(b, hop);
      var v = after[hop.to[0]][hop.to[1]];
      // A man promoted in mid-chain ends the turn where it stands.
      if (Math.abs(v) === KING) {
        out.push({ from: at, path: sofar.concat([hop]) });
        continue;
      }
      var more = jumps_for(after, hop.to);
      if (more.length) walk(after, hop.to, more, sofar.concat([hop]));
      else out.push({ from: at, path: sofar.concat([hop]) });
    }
  }
  return out;
}

// Value of a position for the side to move: material when the look-ahead is
// used up, the best of what it can do while it has any, and a loss when it
// has nothing.
function value_for(board, player, depth) {
  var moves = legal_moves(board, null, player, true);
  if (!moves.length) return -100;
  var mine = score(board);
  var stand = player === 'p0' ? mine : -mine;
  if (depth <= 0) return stand;
  var best = -1000;
  for (var i = 0; i < moves.length; i++) {
    var v = -value_for(applies(board, moves[i]), other(player), depth - 1);
    if (v > best) best = v;
  }
  return best;
}

function best_first_hop(board, must_from, player, depth) {
  var every = plans(board, must_from, player, true);
  var best = null;
  for (var i = 0; i < every.length; i++) {
    var pl = every[i];
    var after = apply_path(board, pl.path);
    var v = -value_for(after, other(player), depth - 1);
    if (best === null || v > best.value) best = { hop: pl.path[0], value: v };
  }
  return best ? best.hop : null;
}
