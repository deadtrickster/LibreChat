/** LETIBOT_NOTIFY_USERS maps head-api token labels to accounts; a label may itself hold colons. */
const mongoose = require('mongoose');
const { createModels, logger } = require('@librechat/data-schemas');
createModels(mongoose);

const { parseUsers } = require('./letibot');

const ID = '64b7f0c2a1b2c3d4e5f60718';
const OTHER = '64b7f0c2a1b2c3d4e5f60719';

describe('parseUsers', () => {
  let warn;
  beforeEach(() => {
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  test('a label with colons maps whole, split on the last colon', () => {
    expect(parseUsers(`librechat:dead:${ID}`)).toEqual(new Map([['librechat:dead', ID]]));
  });

  test('a plain label still maps, beside one with colons', () => {
    expect(parseUsers(`operator:${ID}, librechat:dead:${OTHER}`)).toEqual(
      new Map([
        ['operator', ID],
        ['librechat:dead', OTHER],
      ]),
    );
    expect(warn).not.toHaveBeenCalled();
  });

  test('a malformed entry is ignored with a log line, the rest kept', () => {
    expect(parseUsers(`nocolon,:${ID},label:,operator:${ID}`)).toEqual(new Map([['operator', ID]]));
    expect(warn).toHaveBeenCalledTimes(3);
  });

  test('nothing set is an empty map, with no log line', () => {
    expect(parseUsers(undefined)).toEqual(new Map());
    expect(parseUsers('')).toEqual(new Map());
    expect(warn).not.toHaveBeenCalled();
  });
});
