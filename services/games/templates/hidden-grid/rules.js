// hidden-grid: two fleets on a grid, each fleet visible only to its own
// seat. This is the shape that proves the server hides what it must: a
// ship's cells become public at the moment it is sunk and never before, so
// no byte the service sends can carry the other fleet.
//
// The board size and the fleet are lobby options, so "10x10 with five
// ships" is an option and not a rewrite. The schema keeps the arguments
// inside the largest board this game allows; the sentence that names the
// board you are actually playing on comes from here.
//
// The coin that picks the first shooter comes from the seeded random, so a
// match replays from its move log.

var DEFAULT_SHIPS = [4, 3, 3, 2, 2];
var MAX_SHIPS = 10;
var MAX_SIZE = 12;

const game = {
  name: 'Sea battle',
  players: { min: 2, max: 2 },

  options: {
    type: 'object',
    properties: {
      size: {
        type: 'integer',
        minimum: 6,
        maximum: 12,
        description: 'the board is size x size; 8 unless the lobby says otherwise'
      },
      ships: {
        type: 'array',
        items: { type: 'integer', minimum: 1, maximum: 12 },
        minItems: 1,
        maxItems: MAX_SHIPS,
        description: 'ship lengths, one entry per ship; the classic five unless the lobby says otherwise'
      }
    },
    additionalProperties: false
  },

  setup: function (ctx) {
    var size = ctx.options && ctx.options.size ? ctx.options.size : 8;
    var lengths = ctx.options && ctx.options.ships ? ctx.options.ships : DEFAULT_SHIPS;
    var bad = check_fleet(size, lengths);
    if (bad) return invalid(bad);

    var players = ctx.players;
    var ships_left = {};
    var hits = {};
    var sunk = {};
    var secret = {};
    for (var i = 0; i < players.length; i++) {
      var who = players[i];
      ships_left[who] = lengths.length;
      hits[who] = [];
      sunk[who] = [];
      secret[who] = { fleet: lengths.map(function () { return null; }) };
    }
    // The coin: who shoots first. Seeded, so a replay draws the same one.
    var first = ctx.random() < 0.5 ? players[0] : players[1];
    return {
      public: {
        size: size,
        ships: lengths,
        players: players,
        phase: 'place',
        ships_left: ships_left,
        hits: hits,
        sunk: sunk,
        first: first,
        turn: first,
        winner: null,
        over: false
      },
      secret: secret,
      hidden: { dice: ctx.random() }
    };
  },

  active: function (state) {
    var p = state.public;
    if (p.over) return [];
    if (p.phase === 'place') {
      return p.players.filter(function (who) { return p.ships_left[who] > 0; });
    }
    return [p.turn];
  },

  moves: {
    place: {
      args: {
        type: 'object',
        properties: {
          ship: { type: 'integer', minimum: 0, maximum: MAX_SHIPS - 1 },
          row: { type: 'integer', minimum: 0, maximum: MAX_SIZE - 1 },
          col: { type: 'integer', minimum: 0, maximum: MAX_SIZE - 1 },
          dir: { type: 'string', enum: ['h', 'v'] }
        },
        required: ['ship', 'row', 'col', 'dir'],
        additionalProperties: false
      },
      run: function (state, ctx) {
        var p = state.public;
        var size = p.size;
        if (p.phase !== 'place') {
          return invalid('the battle has begun: fire with move "fire"');
        }
        var me = ctx.player;
        if (p.ships_left[me] === 0) {
          return invalid('all your ships are placed: fire with move "fire"');
        }
        var fleet = state.secret[me].fleet;
        var ship = ctx.args.ship;
        if (ship >= fleet.length) {
          return invalid('this fleet has ' + fleet.length + ' ships, numbered 0-' +
            (fleet.length - 1) + ': ship ' + ship + ' is not one of them');
        }
        if (fleet[ship] !== null) {
          return invalid('ship ' + ship + ' is already placed: place ship ' + next_ship(fleet) + ' or fire');
        }
        var cells = ship_cells(ctx.args.row, ctx.args.col, ctx.args.dir, p.ships[ship], size);
        if (!cells) {
          return invalid('ship ' + ship + ' (length ' + p.ships[ship] + ') at row ' + ctx.args.row +
            ', col ' + ctx.args.col + ' pointing ' + ctx.args.dir +
            ' runs off the ' + size + 'x' + size + ' board: keep it inside rows and columns 0-' +
            (size - 1));
        }
        for (var i = 0; i < fleet.length; i++) {
          if (!fleet[i]) continue;
          for (var a = 0; a < cells.length; a++) {
            for (var b = 0; b < fleet[i].length; b++) {
              if (lib.grid.same(cells[a], fleet[i][b])) {
                return invalid('ship ' + ship + ' overlaps ship ' + i + ': place it on free water');
              }
            }
          }
        }
        fleet[ship] = cells;
        p.ships_left[me] = p.ships_left[me] - 1;
        var done = p.players.every(function (who) { return p.ships_left[who] === 0; });
        if (done) {
          p.phase = 'battle';
          p.turn = p.first;
        }
        return state;
      }
    },

    fire: {
      args: {
        type: 'object',
        properties: {
          row: { type: 'integer', minimum: 0, maximum: MAX_SIZE - 1 },
          col: { type: 'integer', minimum: 0, maximum: MAX_SIZE - 1 }
        },
        required: ['row', 'col'],
        additionalProperties: false
      },
      run: function (state, ctx) {
        var p = state.public;
        if (p.phase !== 'battle') {
          return invalid('place your ' + p.ships.length + ' ships first: move "place" with ship, row, col, dir');
        }
        var me = ctx.player;
        var foe = other(p.players, me);
        var cell = [ctx.args.row, ctx.args.col];
        if (!lib.grid.inside(p.size, p.size, cell)) {
          return invalid('row ' + cell[0] + ', col ' + cell[1] + ' is off the ' + p.size + 'x' +
            p.size + ' board: rows and columns run 0-' + (p.size - 1));
        }
        var already = p.hits[me].some(function (c) { return lib.grid.same(c, cell); });
        if (already) {
          return invalid('you already fired at row ' + cell[0] + ', col ' + cell[1] +
            ': pick water you have not shot');
        }
        p.hits[me].push(cell);
        var fleet = state.secret[foe].fleet;
        var hit_ship = -1;
        for (var i = 0; i < fleet.length; i++) {
          if (!fleet[i]) continue;
          if (fleet[i].some(function (c) { return lib.grid.same(c, cell); })) {
            hit_ship = i;
            break;
          }
        }
        if (hit_ship < 0) {
          p.turn = foe; // miss: the shot passes
          return state;
        }
        // A sunk ship's cells are public from here on, and only from here.
        var ship = fleet[hit_ship];
        var sunk_now = ship.every(function (c) {
          return p.hits[me].some(function (h) { return lib.grid.same(h, c); });
        });
        if (sunk_now) {
          p.sunk[me].push({ ship: hit_ship, cells: ship });
          if (p.sunk[me].length === p.ships.length) {
            p.winner = me;
            p.over = true;
          }
        }
        return state; // hit: the shooter fires again
      }
    }
  },

  // A plain bot: place the fleet along the top rows, then sweep every cell
  // in order that has not been shot yet.
  bot: function (state, player, random, level) {
    var p = state.public;
    if (p.over) return null;
    if (p.phase === 'place') {
      var fleet = state.secret[player].fleet;
      for (var i = 0; i < fleet.length; i++) {
        if (fleet[i] === null) {
          return { move: 'place', args: { ship: i, row: i, col: 0, dir: 'h' } };
        }
      }
      return null;
    }
    var shot = {};
    p.hits[player].forEach(function (c) { shot[lib.grid.key(c)] = true; });
    for (var r = 0; r < p.size; r++) {
      for (var c = 0; c < p.size; c++) {
        if (!shot[lib.grid.key([r, c])]) return { move: 'fire', args: { row: r, col: c } };
      }
    }
    return null;
  }
};

// The lobby's options have to describe a fleet that fits the board, and the
// sentence has to say what to change rather than only that something is wrong.
function check_fleet(size, lengths) {
  if (!(lengths instanceof Array) || !lengths.length) {
    return 'options.ships must be a list of ship lengths, e.g. [4, 3, 3, 2, 2]';
  }
  if (lengths.length > MAX_SHIPS) {
    return 'options.ships lists ' + lengths.length + ' ships; this game takes at most ' + MAX_SHIPS;
  }
  var cells = 0;
  for (var i = 0; i < lengths.length; i++) {
    var n = lengths[i];
    if (!(n >= 1) || n !== Math.floor(n)) {
      return 'options.ships[' + i + '] is ' + n + ': a ship is a whole number of cells, 1 or more';
    }
    if (n > size) {
      return 'options.ships[' + i + '] is a ship of ' + n + ' cells on a ' + size + 'x' + size +
        ' board: no ship may be longer than the board';
    }
    cells += n;
  }
  if (cells > size * size) {
    return 'the fleet needs ' + cells + ' cells and a ' + size + 'x' + size + ' board has ' +
      size * size + ': shorten a ship or grow the board';
  }
  return null;
}

function ship_cells(row, col, dir, len, size) {
  var cells = [];
  for (var i = 0; i < len; i++) {
    var r = dir === 'v' ? row + i : row;
    var c = dir === 'h' ? col + i : col;
    if (!lib.grid.inside(size, size, [r, c])) return null;
    cells.push([r, c]);
  }
  return cells;
}

function next_ship(fleet) {
  for (var i = 0; i < fleet.length; i++) {
    if (fleet[i] === null) return i;
  }
  return -1;
}

function other(players, me) {
  return players[0] === me ? players[1] : players[0];
}
