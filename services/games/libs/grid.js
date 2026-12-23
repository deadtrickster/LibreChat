// Grid helpers for tile games: coordinates, seeded picks, paths.
// A cell is [row, col]. A board is `rows` x `cols`, both counted from 0.

function inside(rows, cols, at) {
  return at[0] >= 0 && at[0] < rows && at[1] >= 0 && at[1] < cols;
}

function same(a, b) {
  return a[0] === b[0] && a[1] === b[1];
}

function key(at) {
  return at[0] + ':' + at[1];
}

function unkey(text) {
  var parts = String(text).split(':');
  return [Number(parts[0]), Number(parts[1])];
}

function inBounds(rows, cols) {
  return function (at) { return inside(rows, cols, at); };
}

function step(at, d) {
  return [at[0] + d[0], at[1] + d[1]];
}

var ORTHO = [[-1, 0], [1, 0], [0, -1], [0, 1]];
var DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

function neighbors(rows, cols, at) {
  return ORTHO.map(function (d) { return step(at, d); }).filter(inBounds(rows, cols));
}

function diagonals(rows, cols, at) {
  return DIAG.map(function (d) { return step(at, d); }).filter(inBounds(rows, cols));
}

function manhattan(a, b) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
}

// Every cell on the straight line from a to b, both ends included. Null
// when the two cells are not on one row, column or diagonal.
function line(a, b) {
  var dr = Math.sign(b[0] - a[0]);
  var dc = Math.sign(b[1] - a[1]);
  if (dr !== 0 && dc !== 0 && Math.abs(b[0] - a[0]) !== Math.abs(b[1] - a[1])) return null;
  var dist = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
  var out = [];
  for (var i = 0; i <= dist; i++) out.push([a[0] + dr * i, a[1] + dc * i]);
  return out;
}

function cells(rows, cols) {
  var out = [];
  for (var r = 0; r < rows; r++) {
    for (var c = 0; c < cols; c++) out.push([r, c]);
  }
  return out;
}

// Fisher-Yates over a copy: the caller's list is left alone.
function shuffle(list, random) {
  var out = list.slice();
  for (var i = out.length - 1; i > 0; i--) {
    var j = Math.floor(random() * (i + 1));
    var t = out[i];
    out[i] = out[j];
    out[j] = t;
  }
  return out;
}

function pick(list, random) {
  if (!list.length) return null;
  return list[Math.floor(random() * list.length)];
}

// `count` distinct cells in a seeded order. Null when the board is too
// small to hold them, so a caller can refuse instead of looping forever.
function randomCells(rows, cols, count, random) {
  if (count > rows * cols) return null;
  return shuffle(cells(rows, cols), random).slice(0, count);
}

// Breadth-first walk from `start` through `passable(at)`, calling
// `visit(at, path)` for every reachable cell. Stops at the first cell where
// visit returns true and reports the path to it; null when none matches.
function search(start, passable, visit) {
  var seen = {};
  seen[key(start)] = true;
  var queue = [[start]];
  for (var head = 0; head < queue.length; head++) {
    var path = queue[head];
    var at = path[path.length - 1];
    if (visit(at, path) === true) return path;
    var around = ORTHO.map(function (d) { return step(at, d); });
    for (var i = 0; i < around.length; i++) {
      var next = around[i];
      var k = key(next);
      if (seen[k] === true || !passable(next)) continue;
      seen[k] = true;
      queue.push(path.concat([next]));
    }
  }
  return null;
}

// Shortest path from start to goal through `passable`, both ends included,
// or null when there is none.
function bfs(start, goal, passable) {
  return search(start, passable, function (at) { return same(at, goal); });
}

// Every cell `passable` reaches from start, as a map of "row:col" to true.
function flood(start, passable) {
  var reached = {};
  search(start, passable, function (at) { reached[key(at)] = true; return false; });
  return reached;
}

// Turn level art into a board. Each line of `lines` is one row and every
// character must appear in `legend`, which maps it to whatever the game
// wants. Returns { rows, cols, grid } with grid[r][c] read from the legend.
function parseAscii(lines, legend) {
  var rows = lines.length;
  var cols = 0;
  for (var r = 0; r < rows; r++) cols = Math.max(cols, lines[r].length);
  var grid = [];
  for (var r2 = 0; r2 < rows; r2++) {
    var row = [];
    for (var c = 0; c < cols; c++) {
      var ch = c < lines[r2].length ? lines[r2][c] : ' ';
      if (!(ch in legend)) {
        throw new Error('level row ' + r2 + ' has "' + ch + '", which the legend does not name');
      }
      row.push(legend[ch]);
    }
    grid.push(row);
  }
  return { rows: rows, cols: cols, grid: grid };
}

export const grid = {
  inside: inside,
  same: same,
  key: key,
  unkey: unkey,
  neighbors: neighbors,
  diagonals: diagonals,
  manhattan: manhattan,
  line: line,
  cells: cells,
  shuffle: shuffle,
  pick: pick,
  randomCells: randomCells,
  bfs: bfs,
  flood: flood,
  parseAscii: parseAscii
};
