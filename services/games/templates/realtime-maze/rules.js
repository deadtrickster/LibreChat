// realtime-maze: the shape of a realtime game, without the realtime.
//
// WP9 adds the tick: `realtime: { hz, tick }` on the game, input moves
// arriving at any moment, and the server driving the clock. The engine has
// no caller for a tick yet, so this file declares the shape, plays the
// walkable part of it now (any seat may move at any moment, which is what a
// tick game looks like from a client), and says so where it matters.
//
// What is real here: the maze, the seats, the collision rules, the goal.
// What is not: `hz` (nothing schedules a tick), the chase (no tick means no
// mover that moves on its own) and the client-side interpolation.

var DIRS = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] };
var LEGEND = { '#': 1, '.': 0, 'x': 2, 'g': 3 };

// Two mazes, ours. '#' wall, '.' floor, 'x' a start, 'g' the goal.
var MAZES = [
  {
    name: 'two-rooms',
    art: [
      '#######',
      '#x..#g#',
      '#.#.#.#',
      '#.#.#.#',
      '#x....#',
      '#######'
    ]
  },
  {
    name: 'spiral',
    art: [
      '#########',
      '#g......#',
      '#.#####.#',
      '#.#...#.#',
      '#.#.#.#.#',
      '#.#.#.#.#',
      '#.#...#.#',
      '#......x#',
      '#########'
    ]
  }
];

const game = {
  name: 'Maze chase',
  players: { min: 1, max: 4 },

  realtime: { hz: 8 },

  options: {
    type: 'object',
    properties: {
      maze: {
        type: 'integer',
        minimum: 0,
        maximum: MAZES.length - 1,
        description: 'which maze to open on'
      }
    },
    additionalProperties: false
  },

  setup: function (ctx) {
    var at = ctx.options && ctx.options.maze ? ctx.options.maze : 0;
    var maze = parse(MAZES[at]);
    var seats = {};
    for (var i = 0; i < ctx.players.length; i++) {
      if (i >= maze.starts.length) {
        return invalid('maze "' + MAZES[at].name + '" has ' + maze.starts.length +
          ' start cells, so it takes at most ' + maze.starts.length + ' seats');
      }
      seats[ctx.players[i]] = maze.starts[i];
    }
    return {
      public: {
        maze: at,
        maze_name: MAZES[at].name,
        walls: maze.walls,
        goal: maze.goal,
        seats: seats,
        // No tick means no chase: the mover that moves itself arrives with
        // WP9. Until then every seat is a runner and the goal is a race.
        chaser: null,
        ticks: 0,
        winner: null,
        over: false
      }
    };
  },

  // Realtime games have no turn order: everyone may act, and the server
  // orders the moves. An empty answer here ends the match.
  active: function (state) {
    var p = state.public;
    if (p.over) return [];
    return Object.keys(p.seats);
  },

  moves: {
    move: {
      args: {
        type: 'object',
        properties: { dir: { type: 'string', enum: ['up', 'down', 'left', 'right'] } },
        required: ['dir'],
        additionalProperties: false
      },
      run: function (state, ctx) {
        var p = state.public;
        if (p.over) return invalid('the round is over: start a new match to run it again');
        var d = DIRS[ctx.args.dir];
        var from = p.seats[ctx.player];
        var to = [from[0] + d[0], from[1] + d[1]];
        var rows = p.walls.length;
        var cols = p.walls[0].length;
        if (!lib.grid.inside(rows, cols, to)) {
          return invalid('row ' + to[0] + ', col ' + to[1] + ' is off the maze: it is ' +
            rows + ' rows by ' + cols + ' columns');
        }
        if (p.walls[to[0]].charAt(to[1]) === '#') {
          return invalid('a wall is at row ' + to[0] + ', col ' + to[1] + ': turn at the next corner');
        }
        p.seats[ctx.player] = to;
        if (lib.grid.same(to, p.goal)) {
          p.over = true;
          p.winner = ctx.player;
        }
        return state;
      }
    },

    quit: {
      args: { type: 'object', properties: {}, additionalProperties: false },
      run: function (state, ctx) {
        var p = state.public;
        if (p.over) return invalid('the round is already over');
        delete p.seats[ctx.player];
        if (!Object.keys(p.seats).length) {
          p.over = true;
          p.winner = 'draw';
        }
        return state;
      }
    }
  }
};

function parse(maze) {
  var parsed = lib.grid.parseAscii(maze.art, LEGEND);
  var walls = [];
  var starts = [];
  var goal = null;
  for (var r = 0; r < parsed.rows; r++) {
    var row = '';
    for (var c = 0; c < parsed.cols; c++) {
      var cell = parsed.grid[r][c];
      if (cell === 1) row += '#';
      else if (cell === 2) { row += '.'; starts.push([r, c]); }
      else if (cell === 3) { row += '.'; goal = [r, c]; }
      else row += '.';
    }
    walls.push(row);
  }
  return { walls: walls, starts: starts, goal: goal };
}
