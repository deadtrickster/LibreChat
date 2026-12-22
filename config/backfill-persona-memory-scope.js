require('dotenv').config();
const path = require('path');
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const PersonaMemory = require('~/server/services/PersonaMemory');
const { askQuestion } = require('./helpers');

/**
 * Gives persona facts and messages written before audience scopes their scope, from the
 * membership of their source conversation at the time
 * (api/server/services/PersonaMemory/backfill.js).
 *
 * Usage:
 *   node config/backfill-persona-memory-scope.js                 # dry run: counts only
 *   node config/backfill-persona-memory-scope.js --persona <id>  # one persona only
 *   node config/backfill-persona-memory-scope.js --apply         # write, after a confirmation
 */
(async () => {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const at = argv.indexOf('--persona');
  const personaId = at >= 0 ? argv[at + 1] : null;

  try {
    if (!PersonaMemory.isEnabled()) {
      return silentExit(1, 'ARANGO_URL is not set: the persona memory graph is off.');
    }
    if (at >= 0 && !personaId) {
      return silentExit(1, '--persona needs an id.');
    }
    console.purple('--------------------------');
    console.purple('Persona memory: backfill audience scopes');
    console.purple('--------------------------');

    const dry = await PersonaMemory.backfillScope({ dryRun: true, personaId });
    console.log(JSON.stringify(dry, null, 2));
    if (!apply) {
      console.yellow('Dry run: nothing was written. Run again with --apply to set these scopes.');
      return silentExit(0);
    }
    const confirm = await askQuestion(
      'Set these scopes (owner and source too)? Facts already scoped are left alone. (y/n): ',
    );
    if (confirm.toLowerCase() !== 'y') {
      console.yellow('Operation cancelled.');
      return silentExit(0);
    }
    const applied = await PersonaMemory.backfillScope({ dryRun: false, personaId });
    console.green(
      `Scoped ${applied.facts.updated} fact(s) and ${applied.messages.updated} message(s).`,
    );
    return silentExit(0);
  } catch (error) {
    return silentExit(1, `Backfill failed: ${error.message}`);
  }
})();

/** Says `message` in red, then exits with `code`: the graph client would hold the loop open. */
function silentExit(code, message) {
  if (message) {
    console.red(message);
  }
  process.exit(code);
}
