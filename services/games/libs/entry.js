// The curated sandbox bundle: the one object rules files see as `lib`.
// Games never import anything; the service puts this file in front of them.
//
// The version constants are replaced by build.sh from libs/SOURCES, so the
// bundle reports what it was built from.
import { Chess } from 'chess.js';
import { Game, ai, moves, status, getFen } from 'js-chess-engine';
import { grid } from './grid.js';

globalThis.lib = {
  Chess: Chess,
  chessAI: { Game: Game, ai: ai, moves: moves, status: status, getFen: getFen },
  grid: grid,
  versions: { 'chess.js': __VERSION_CHESS_JS__, 'js-chess-engine': __VERSION_JS_CHESS_ENGINE__ }
};
