// chess: the rules are chess.js, the bot is js-chess-engine.
//
// p0 plays white, p1 plays black. The position lives in one field, the FEN,
// and every move is validated against it by chess.js rather than by a chess
// rule written here. The SAN history travels in public so a view, a replay
// and a PGN all read the same game.
//
// The bot's search level is clamped to BOT_LEVEL_MAX: the sandbox gives a
// call two seconds and a fixed transposition table, and the table in
// services/games/tests/chess_bot_latency.rs is what picks the cap. The
// search is deterministic, so a match replays from its move log.
const game = {
  name: 'Chess',
  players: { min: 2, max: 2 },

  options: {
    type: 'object',
    properties: {
      fen: {
        type: 'string',
        description: 'a position to open on, in FEN; the standard start when it is left out'
      }
    },
    additionalProperties: false
  },

  setup: function (ctx) {
    var fen = (ctx.options && ctx.options.fen) || DEFAULT_FEN;
    var c = open(fen);
    if (c.error) return invalid(c.error);
    return { public: snapshot(fen) };
  },

  active: function (state) {
    var p = state.public;
    if (p.over) return [];
    return [p.turn === 'w' ? 'p0' : 'p1'];
  },

  moves: {
    move: {
      args: {
        type: 'object',
        properties: {
          from: { type: 'string', pattern: '^[a-h][1-8]$' },
          to: { type: 'string', pattern: '^[a-h][1-8]$' },
          promotion: { type: 'string', enum: ['q', 'r', 'b', 'n'] }
        },
        required: ['from', 'to'],
        additionalProperties: false
      },
      run: function (state, ctx) {
        var p = state.public;
        if (p.over) {
          return invalid('the game is over (' + p.result + '): start a new match to play again');
        }
        var c = open(p.fen);
        if (c.error) return invalid(c.error);
        var from = ctx.args.from.toLowerCase();
        var to = ctx.args.to.toLowerCase();
        var legal = c.moves({ square: from, verbose: true });
        var match = legal.filter(function (m) { return m.to === to; });
        if (!match.length) {
          var dests = {};
          legal.forEach(function (m) { dests[m.to] = true; });
          var list = Object.keys(dests).sort();
          return invalid(
            list.length
              ? from + ' can go to ' + list.join(', ') + ': pick one of those'
              : 'nothing of ' + ctx.player + "'s can move from " + from +
                ': pick a square with one of your pieces on it'
          );
        }
        var promotion = ctx.args.promotion;
        if (match[0].promotion) {
          // js-chess-engine's public move form drops the promotion piece,
          // so a bot arrives with none: a pawn reaching the last rank
          // promotes to a queen unless the caller says otherwise.
          if (!promotion) promotion = 'q';
          var exact = match.filter(function (m) { return m.promotion === promotion; });
          if (!exact.length) {
            return invalid(
              'on ' + to + ' chess allows promotion to ' +
              match.map(function (m) { return m.promotion; }).join(', ') +
              ': promotion is one of q, r, b, n'
            );
          }
        }
        var played = c.move({ from: from, to: to, promotion: promotion });
        if (!played) return invalid('"' + from + to + '" is not a legal move in this position');
        p.fen = c.fen();
        p.turn = c.turn();
        p.san.push(played.san);
        p.last = played.san;
        p.captured = played.captured || null;
        p.check = c.inCheck();
        p.ply = c.history().length;
        if (c.isCheckmate()) {
          p.over = true;
          p.winner = ctx.player;
          p.result = 'checkmate by ' + colour(ctx.player);
        } else if (c.isStalemate()) {
          close_draw(p, 'stalemate');
        } else if (c.isInsufficientMaterial()) {
          close_draw(p, 'insufficient material');
        } else if (c.isThreefoldRepetition()) {
          close_draw(p, 'threefold repetition');
        } else if (c.isDrawByFiftyMoves()) {
          close_draw(p, 'fifty moves without a capture or a pawn move');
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
        p.winner = ctx.player === 'p0' ? 'p1' : 'p0';
        p.result = ctx.player + ' resigned';
        return state;
      }
    }
  },

  bot: function (state, player, random, level) {
    var p = state.public;
    if (p.over) return null;
    var wanted = level ? level : BOT_LEVEL_MAX;
    var lv = Math.max(1, Math.min(BOT_LEVEL_MAX, wanted));
    var out;
    try {
      out = lib.chessAI.ai(p.fen, { level: lv, play: false, ttSizeMB: TT_MB });
    } catch (e) {
      // No legal move means the position is finished; anything else is the
      // search's own problem. Either way the seat keeps its turn.
      return null;
    }
    var from = Object.keys(out.move)[0];
    if (!from) return null;
    return {
      move: 'move',
      args: { from: from.toLowerCase(), to: out.move[from].toLowerCase() }
    };
  }
};

var DEFAULT_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// Measured in tests/chess_bot_latency.rs on twenty midgame positions, debug
// profile, one sandbox call each: level 4 is 660 ms at p95 and 878 ms at the
// worst, inside the 2 s bot deadline. Level 5 missed it in seventeen of the
// twenty. The transposition table is pinned small because the library's own
// size for level 4 is 8 MB and for level 5 is 20 MB, which does not fit the
// 32 MB heap that already holds the bundle.
var BOT_LEVEL_MAX = 4;
var TT_MB = 0.5;

function open(fen) {
  try {
    return new lib.Chess(fen);
  } catch (e) {
    return { error: 'that is not a position chess.js can read: ' + e.message };
  }
}

function snapshot(fen) {
  var c = open(fen);
  return {
    fen: c.fen(),
    turn: c.turn(),
    check: c.inCheck(),
    san: [],
    last: null,
    captured: null,
    ply: 0,
    // The lobby offers a level up to this one: above it the search leaves
    // the sandbox deadline, which is a stuck seat rather than a hard bot.
    bot_levels: BOT_LEVEL_MAX,
    winner: null,
    over: false,
    result: null
  };
}

function close_draw(p, why) {
  p.over = true;
  p.winner = 'draw';
  p.result = 'draw, ' + why;
}

function colour(player) {
  return player === 'p0' ? 'white' : 'black';
}
