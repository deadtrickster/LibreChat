// grid-push: single-player box pushing, server-validated.
//
// One seat, five levels. Every direction the view asks for is checked here,
// so a level cannot be won from a browser: the service says whether the box
// moved and why not. Undo and restart are moves too, so they land in the log
// like anything else, and the level is replayed from its start on an undo
// instead of carrying a stack of snapshots.
//
// A solved level records its counts and its time. The sandbox has no clock:
// `ctx.at` is the service's own time for the move, so the duration runs from
// the level's first step to the solving one and no client supplies it.
//
// The theme lives in the view. Here a box is a box and a goal is a goal.

// u, d, l, r: the alphabet the step trail is written in.
var DIRS = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] };
var STEP_LIMIT = 4000;

// Five levels, ours. Art: '#' wall, '.' floor, 'o' goal, '$' box, 'x' start.
// Each is solved by the trail in services/games/tests/grid_push_solves.rs,
// which plays it through the service rather than trusting this comment.
var LEVELS = [
  {
    name: 'first-box',
    art: ['#####', '#.$o#', '#x..#', '#...#', '#####']
  },
  {
    name: 'two-nests',
    art: ['######', '#....#', '#.$o.#', '#.x..#', '#.$o.#', '######']
  },
  {
    name: 'the-bend',
    art: ['#######', '#x....#', '#..$..#', '#.#...#', '#....o#', '#######']
  },
  {
    name: 'three-boxes',
    art: ['#######', '#..o..#', '#.$.$.#', '#..x..#', '#.$...#', '#..o.o#', '#######']
  },
  {
    name: 'the-long-push',
    art: ['########', '#x.....#', '#..$#..#', '#.....$#', '#o....o#', '########']
  }
];

var LEGEND = { '#': 1, '.': 0, 'o': 2, '$': 3, 'x': 4 };

const game = {
  name: 'Grid push',
  players: { min: 1, max: 1 },

  options: {
    type: 'object',
    properties: {
      level: {
        type: 'integer',
        minimum: 0,
        maximum: LEVELS.length - 1,
        description: 'which level to open on; the rest follow it in order'
      }
    },
    additionalProperties: false
  },

  setup: function (ctx) {
    var at = ctx.options && ctx.options.level ? ctx.options.level : 0;
    var state = { public: {} };
    open_level(state.public, at);
    return state;
  },

  // Still p0 while a level is solved but the set is not: `next` is a move
  // like any other, and an empty answer here ends the match.
  active: function (state) {
    return state.public.finished ? [] : ['p0'];
  },

  moves: {
    step: {
      args: {
        type: 'object',
        properties: { dir: { type: 'string', enum: ['up', 'down', 'left', 'right'] } },
        required: ['dir'],
        additionalProperties: false
      },
      run: function (state, ctx) {
        var p = state.public;
        if (p.finished) {
          return invalid('every level is solved: start a new match to play again');
        }
        if (p.solved) {
          return invalid('level ' + (p.level + 1) + ' is solved: move "next" for the next one');
        }
        if (p.steps.length >= STEP_LIMIT) {
          return invalid(
            'this level has ' + STEP_LIMIT + ' steps in it and no result: move "restart"'
          );
        }
        var d = DIRS[ctx.args.dir];
        var to = [p.player[0] + d[0], p.player[1] + d[1]];
        var rows = p.board.length;
        var cols = p.board[0].length;
        if (!lib.grid.inside(rows, cols, to)) {
          return invalid('row ' + to[0] + ', col ' + to[1] + ' is off the board: the level is ' +
            rows + ' rows by ' + cols + ' columns');
        }
        if (wall(p, to)) {
          return invalid('a wall is at row ' + to[0] + ', col ' + to[1] + ': go around it');
        }
        var box = box_at(p.boxes, to);
        if (box >= 0) {
          var beyond = [to[0] + d[0], to[1] + d[1]];
          if (!lib.grid.inside(rows, cols, beyond)) {
            return invalid('the box on row ' + to[0] + ', col ' + to[1] +
              ' has the edge of the board behind it: push it another way');
          }
          if (wall(p, beyond)) {
            return invalid('the box on row ' + to[0] + ', col ' + to[1] +
              ' would go into the wall at row ' + beyond[0] + ', col ' + beyond[1] +
              ': push it another way');
          }
          if (box_at(p.boxes, beyond) >= 0) {
            return invalid('two boxes would end up on row ' + beyond[0] + ', col ' + beyond[1] +
              ': they cannot push each other');
          }
          p.boxes.splice(box, 1);
          p.boxes.push(beyond);
          p.boxes.sort(by_cell);
          p.pushes = p.pushes + 1;
        }
        p.player = to;
        p.steps = p.steps + ctx.args.dir[0];
        if (p.started_at === null && typeof ctx.at === 'number') p.started_at = ctx.at;
        p.on_goal = count_on_goal(p.boxes, p.goals);
        if (p.on_goal === p.goals.length) {
          p.solved = true;
          p.records.push(record(p, ctx.at));
          if (p.level === LEVELS.length - 1) {
            p.finished = true;
            p.over = true;
            p.winner = 'p0';
          }
        }
        return state;
      }
    },

    undo: {
      args: { type: 'object', properties: {}, additionalProperties: false },
      run: function (state) {
        var p = state.public;
        if (p.finished) {
          return invalid('the set is finished: start a new match to play again');
        }
        if (!p.steps.length) {
          return invalid('nothing to undo: level ' + (p.level + 1) + ' is at its start');
        }
        p.undos = p.undos + 1;
        // An undo that unsolves a level takes its record back with it: the
        // record list is the set of levels actually finished.
        var unsolved = p.solved;
        replay(p, p.steps.slice(0, p.steps.length - 1));
        if (unsolved) p.records.pop();
        return state;
      }
    },

    restart: {
      args: { type: 'object', properties: {}, additionalProperties: false },
      run: function (state) {
        var p = state.public;
        if (p.finished) {
          return invalid('the set is finished: start a new match to play again');
        }
        if (!p.steps.length && p.restarts === 0) {
          return invalid('level ' + (p.level + 1) + ' is already at its start');
        }
        var restarts = p.restarts + 1;
        var started = p.started_at;
        open_level(p, p.level);
        p.restarts = restarts;
        p.started_at = started;
        return state;
      }
    },

    next: {
      args: { type: 'object', properties: {}, additionalProperties: false },
      run: function (state) {
        var p = state.public;
        if (!p.solved) {
          return invalid(
            'level ' + (p.level + 1) + ' is not solved: ' + p.on_goal + ' of ' + p.goals.length + ' boxes are on goals'
          );
        }
        if (p.level === LEVELS.length - 1) {
          return invalid('level ' + (p.level + 1) + ' was the last one: the set is finished');
        }
        open_level(p, p.level + 1);
        return state;
      }
    }
  }
};

function parse_level(level) {
  var parsed = lib.grid.parseAscii(level.art, LEGEND);
  var board = [];
  var goals = [];
  var boxes = [];
  var player = null;
  for (var r = 0; r < parsed.rows; r++) {
    var row = '';
    for (var c = 0; c < parsed.cols; c++) {
      var cell = parsed.grid[r][c];
      if (cell === 1) row += '#';
      else if (cell === 2) { row += 'o'; goals.push([r, c]); }
      else { row += '.'; }
      if (cell === 3) boxes.push([r, c]);
      if (cell === 4) player = [r, c];
    }
    board.push(row);
  }
  boxes.sort(by_cell);
  return { name: level.name, board: board, goals: goals, boxes: boxes, player: player };
}

// Put `p` at the start of level `at`, counting nothing that came before.
function open_level(p, at) {
  var lv = parse_level(LEVELS[at]);
  p.level = at;
  p.level_name = lv.name;
  p.board = lv.board;
  p.goals = lv.goals;
  p.boxes = lv.boxes;
  p.player = lv.player;
  p.steps = '';
  p.pushes = 0;
  p.undos = 0;
  p.restarts = p.restarts || 0;
  p.on_goal = 0;
  p.started_at = null;
  p.solved = false;
  p.finished = false;
  p.winner = null;
  p.over = false;
  if (!p.records) p.records = [];
}

// Walk the trail from the level start. Every step in it was validated when
// it was played, so a step that fails here is a bug, not a player error.
function replay(p, trail) {
  var fresh = {};
  open_level(fresh, p.level);
  for (var i = 0; i < trail.length; i++) {
    var name = { u: 'up', d: 'down', l: 'left', r: 'right' }[trail[i]];
    var d = DIRS[name];
    var to = [fresh.player[0] + d[0], fresh.player[1] + d[1]];
    var box = box_at(fresh.boxes, to);
    if (box >= 0) {
      var beyond = [to[0] + d[0], to[1] + d[1]];
      fresh.boxes.splice(box, 1);
      fresh.boxes.push(beyond);
      fresh.boxes.sort(by_cell);
      fresh.pushes = fresh.pushes + 1;
    }
    fresh.player = to;
  }
  var records = p.records;
  var undos = p.undos;
  var restarts = p.restarts;
  var started = p.started_at;
  copy_state(p, fresh);
  p.started_at = started;
  p.records = records;
  p.undos = undos;
  p.restarts = restarts;
  p.steps = trail;
  p.on_goal = count_on_goal(p.boxes, p.goals);
  if (p.on_goal === p.goals.length) p.solved = true;
}

function copy_state(into, from) {
  for (var k in into) delete into[k];
  for (var k2 in from) into[k2] = from[k2];
}

// `ms` is null only when the move came without the service's clock.
function record(p, at) {
  return {
    level: p.level,
    name: p.level_name,
    steps: p.steps.length,
    pushes: p.pushes,
    undos: p.undos,
    restarts: p.restarts,
    ms: typeof at === 'number' && p.started_at !== null ? at - p.started_at : null
  };
}

function wall(p, at) {
  return p.board[at[0]].charAt(at[1]) === '#';
}

function box_at(boxes, at) {
  for (var i = 0; i < boxes.length; i++) {
    if (boxes[i][0] === at[0] && boxes[i][1] === at[1]) return i;
  }
  return -1;
}

function count_on_goal(boxes, goals) {
  var n = 0;
  for (var i = 0; i < boxes.length; i++) {
    if (box_at(goals, boxes[i]) >= 0) n = n + 1;
  }
  return n;
}

function by_cell(a, b) {
  return a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1];
}
