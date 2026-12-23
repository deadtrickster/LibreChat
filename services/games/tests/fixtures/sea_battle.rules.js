// Sea battle: two fleets of five ships on an 8x8 grid. Each player's
// fleet lives only in their own `secret` entry; a ship's cells become
// public at the moment it is sunk, and never before. The coin that picks
// the first shooter comes from the seeded random, so the match replays.
const game = {
  name: 'Sea battle',
  players: { min: 2, max: 2 },

  setup: function (ctx) {
    var players = ctx.players;
    var ships_left = {};
    var hits = {};
    var sunk = {};
    var secret = {};
    for (var i = 0; i < players.length; i++) {
      ships_left[players[i]] = SHIPS.length;
      hits[players[i]] = [];
      sunk[players[i]] = [];
      secret[players[i]] = { fleet: [null, null, null, null, null] };
    }
    // The coin: who shoots first. Seeded, so a replay draws the same one.
    var first = ctx.random() < 0.5 ? players[0] : players[1];
    return {
      public: {
        size: 8,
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
          ship: { type: 'integer', minimum: 0, maximum: 4 },
          row: { type: 'integer', minimum: 0, maximum: 7 },
          col: { type: 'integer', minimum: 0, maximum: 7 },
          dir: { type: 'string', enum: ['h', 'v'] }
        },
        required: ['ship', 'row', 'col', 'dir'],
        additionalProperties: false
      },
      run: function (state, ctx) {
        var p = state.public;
        if (p.phase !== 'place') {
          return invalid('the battle has begun: fire with move "fire"');
        }
        var me = ctx.player;
        if (p.ships_left[me] === 0) {
          return invalid('all your ships are placed: fire with move "fire"');
        }
        var fleet = state.secret[me].fleet;
        var ship = ctx.args.ship;
        if (fleet[ship] !== null) {
          return invalid('ship ' + ship + ' is already placed: place ship ' + next_ship(fleet) + ' or fire');
        }
        var cells = ship_cells(ctx.args.row, ctx.args.col, ctx.args.dir, SHIPS[ship]);
        if (!cells) {
          return invalid('ship ' + ship + ' (length ' + SHIPS[ship] + ') at row ' + ctx.args.row +
            ', col ' + ctx.args.col + ' pointing ' + ctx.args.dir +
            ' runs off the 8x8 board: keep it inside rows and columns 0-7');
        }
        for (var i = 0; i < fleet.length; i++) {
          if (!fleet[i]) continue;
          for (var a = 0; a < cells.length; a++) {
            for (var b = 0; b < fleet[i].length; b++) {
              if (same_cell(cells[a], fleet[i][b])) {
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
          row: { type: 'integer', minimum: 0, maximum: 7 },
          col: { type: 'integer', minimum: 0, maximum: 7 }
        },
        required: ['row', 'col'],
        additionalProperties: false
      },
      run: function (state, ctx) {
        var p = state.public;
        if (p.phase !== 'battle') {
          return invalid('place your five ships first: move "place" with ship, row, col, dir');
        }
        var me = ctx.player;
        var foe = other(p.players, me);
        var cell = [ctx.args.row, ctx.args.col];
        var already = p.hits[me].some(function (c) { return same_cell(c, cell); });
        if (already) {
          return invalid('you already fired at row ' + cell[0] + ', col ' + cell[1] + ': pick water you have not shot');
        }
        p.hits[me].push(cell);
        var fleet = state.secret[foe].fleet;
        var hit_ship = -1;
        for (var i = 0; i < fleet.length; i++) {
          if (!fleet[i]) continue;
          if (fleet[i].some(function (c) { return same_cell(c, cell); })) { hit_ship = i; break; }
        }
        if (hit_ship < 0) {
          p.turn = foe; // miss: the shot passes
          return state;
        }
        // A sunk ship's cells are public from here on, and only from here.
        var ship = fleet[hit_ship];
        var sunk_now = ship.every(function (c) {
          return p.hits[me].some(function (h) { return same_cell(h, c); });
        });
        if (sunk_now) {
          p.sunk[me].push({ ship: hit_ship, cells: ship });
          if (p.sunk[me].length === SHIPS.length) {
            p.winner = me;
            p.over = true;
          }
        }
        return state; // hit: the shooter fires again
      }
    }
  },

  // A plain bot: place the fleet along the top rows, then sweep every
  // cell in order that has not been shot yet.
  bot: function (state, player, random, level) {
    var p = state.public;
    if (p.over) return null;
    if (p.phase === 'place') {
      var fleet = state.secret[player].fleet;
      for (var i = 0; i < fleet.length; i++) {
        if (fleet[i] === null) return { move: 'place', args: { ship: i, row: i, col: 0, dir: 'h' } };
      }
      return null;
    }
    var shot = {};
    p.hits[player].forEach(function (c) { shot[c[0] + ':' + c[1]] = true; });
    for (var r = 0; r < p.size; r++) {
      for (var c = 0; c < p.size; c++) {
        if (!shot[r + ':' + c]) return { move: 'fire', args: { row: r, col: c } };
      }
    }
    return null;
  }
};

var SHIPS = [4, 3, 3, 2, 2];

function ship_cells(row, col, dir, len) {
  var cells = [];
  for (var i = 0; i < len; i++) {
    var r = dir === 'v' ? row + i : row;
    var c = dir === 'h' ? col + i : col;
    if (r > 7 || c > 7) return null;
    cells.push([r, c]);
  }
  return cells;
}

function same_cell(a, b) {
  return a[0] === b[0] && a[1] === b[1];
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
