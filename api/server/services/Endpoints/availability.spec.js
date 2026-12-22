const {
  noteTurnFailure,
  noteTurnError,
  clearUnavailable: clear,
  getAvailabilityState: getState,
  getAvailabilityMap,
  reprobe,
  reprobeForAdmin,
  decorateEndpoints,
  startAutoReprobe,
  stopAutoReprobe,
  resetAvailability,
  DEFAULT_REPROBE_INTERVAL_MS,
  noteTurnSucceeded,
} = require('./availability');

/** The provider's answer, as a fetch response. */
function answer(status, body = {}) {
  return { status, json: async () => body, text: async () => JSON.stringify(body) };
}

const endpointsConfig = {
  Broke: { baseURL: 'http://mock:8000/broke/v1', apiKey: 'mock-key', models: ['broke-402'] },
  Airgapped: { apiKey: 'mock-key' },
  PerUser: { baseURL: 'http://mock:8000/peruser/v1', apiKey: 'user_provided' },
};

describe('endpoint availability', () => {
  beforeEach(() => {
    resetAvailability();
  });

  it('greys the endpoint a balance failure proved dead, with its reason and the moment', () => {
    const before = Date.now();
    expect(noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance' })).toBe(true);

    const state = getState('Broke');
    expect(state.unavailable).toBe(true);
    expect(state.reason).toBe('out_of_balance');
    expect(state.since).toBeGreaterThanOrEqual(before);
    expect(getAvailabilityMap()).toEqual({ Broke: state });
  });

  it('greys an endpoint whose deployment key the provider rejects', () => {
    noteTurnFailure({ endpoint: 'Broke', reason: 'invalid_key' });
    expect(getState('Broke').reason).toBe('invalid_key');
  });

  /** A rate limit or a 503 is a bad minute, not a dead provider; the picker stays usable. */
  it.each(['busy', 'provider_down', 'unreachable', 'unknown', undefined])(
    'leaves an endpoint selectable after a %s failure',
    (reason) => {
      expect(noteTurnFailure({ endpoint: 'Broke', reason })).toBe(false);
      expect(getState('Broke')).toBeUndefined();
      expect(getAvailabilityMap()).toEqual({});
    },
  );

  it('says nothing about an endpoint no turn has failed on', () => {
    expect(getState('Healthy')).toBeUndefined();
    expect(decorateEndpoints({ Healthy: { models: ['ok'] } })).toEqual({
      Healthy: { models: ['ok'] },
    });
  });

  it('carries the mark onto the endpoint config the picker reads', () => {
    noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance' });
    const decorated = decorateEndpoints(endpointsConfig);

    expect(decorated.Healthy).toBeUndefined();
    expect(decorated.Broke.baseURL).toBe(endpointsConfig.Broke.baseURL);
    expect(decorated.Broke.availability).toEqual({
      unavailable: true,
      reason: 'out_of_balance',
      since: getState('Broke').since,
    });
    expect(Object.keys(decorated.Broke.availability)).toEqual(['unavailable', 'reason', 'since']);
    expect(getState('Broke').since).toBeDefined();
  });

  describe('re-probing', () => {
    /** One token on the model that failed: the call that spends the balance, so the answer to it. */
    it('ungreys an endpoint whose API answers again', async () => {
      noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance', model: 'broke-402' });
      const fetchImpl = jest.fn().mockResolvedValue(answer(200, { choices: [] }));

      const summary = await reprobe({ endpointsConfig, fetchImpl });

      expect(summary).toEqual({ Broke: 'cleared' });
      expect(getState('Broke')).toBeUndefined();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe('http://mock:8000/broke/v1/chat/completions');
      expect(init.method).toBe('POST');
      expect(init.headers.Authorization).toBe('Bearer mock-key');
      expect(JSON.parse(init.body)).toMatchObject({ model: 'broke-402', max_tokens: 1 });
    });

    it('asks for the model the failed turn ran, not the first one listed', async () => {
      noteTurnFailure({ endpoint: 'Broke', reason: 'invalid_key', model: 'broke-402' });
      const fetchImpl = jest.fn().mockResolvedValue(answer(200));
      const listed = {
        Broke: { baseURL: 'http://mock:8000/broke/v1', apiKey: 'mock-key', models: ['broke-401'] },
      };

      await reprobe({ endpointsConfig: listed, fetchImpl });

      expect(JSON.parse(fetchImpl.mock.calls[0][1].body).model).toBe('broke-402');
    });

    /** The model list says 200 to a key that is out of balance: it is never what a probe reads. */
    it('does not consult the model list', async () => {
      noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance' });
      const fetchImpl = jest.fn().mockResolvedValue(answer(200));

      await reprobe({ endpointsConfig, fetchImpl });

      expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
        'http://mock:8000/broke/v1/chat/completions',
      ]);
    });

    /** The provider answered, but the account is still the problem: the reason follows the answer. */
    it('keeps the endpoint grey and updates the reason when the answer is still a 402', async () => {
      noteTurnFailure({ endpoint: 'Broke', reason: 'invalid_key' });
      const since = getState('Broke').since;
      const fetchImpl = jest.fn().mockResolvedValue(answer(402));

      expect(await reprobe({ endpointsConfig, fetchImpl })).toEqual({ Broke: 'kept' });
      expect(getState('Broke')).toMatchObject({ unavailable: true, reason: 'out_of_balance' });
      expect(getState('Broke').since).toBe(since);
    });

    it('keeps the endpoint grey when the API does not answer', async () => {
      noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance' });
      const fetchImpl = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));

      expect(await reprobe({ endpointsConfig, fetchImpl })).toEqual({ Broke: 'unreachable' });
      expect(getState('Broke').reason).toBe('out_of_balance');
    });

    /** A 429 or a 400 the probe's shape caused says nothing about the key or the balance. */
    it.each([[429], [500], [400], [404]])(
      'keeps the endpoint grey, reason and all, on a %s that names no dead class',
      async (status) => {
        noteTurnFailure({ endpoint: 'Broke', reason: 'invalid_key' });
        const fetchImpl = jest.fn().mockResolvedValue(answer(status));

        expect(await reprobe({ endpointsConfig, fetchImpl })).toEqual({ Broke: 'kept' });
        expect(getState('Broke').reason).toBe('invalid_key');
      },
    );

    it('skips an endpoint with no model to ask for', async () => {
      const fetchImpl = jest.fn();
      const bare = { Broke: { baseURL: 'http://mock:8000/broke/v1', apiKey: 'mock-key' } };
      noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance' });

      expect(await reprobe({ endpointsConfig: bare, fetchImpl })).toEqual({ Broke: 'skipped' });
      expect(getState('Broke')).toBeDefined();
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('probes nothing when nothing is marked', async () => {
      const fetchImpl = jest.fn();
      expect(await reprobe({ endpointsConfig, fetchImpl })).toEqual({});
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('skips an endpoint whose key only the user has', async () => {
      noteTurnFailure({ endpoint: 'PerUser', reason: 'invalid_key' });
      const fetchImpl = jest.fn();

      expect(await reprobe({ endpointsConfig, fetchImpl })).toEqual({ PerUser: 'skipped' });
      expect(getState('PerUser')).toBeDefined();
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('skips an endpoint with no address to reach', async () => {
      noteTurnFailure({ endpoint: 'Airgapped', reason: 'out_of_balance' });
      const fetchImpl = jest.fn();

      expect(await reprobe({ endpointsConfig, fetchImpl })).toEqual({ Airgapped: 'skipped' });
      expect(fetchImpl).not.toHaveBeenCalled();
    });
  });

  describe('who re-probes', () => {
    it('probes for an administrator and not for anyone else', async () => {
      noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance' });
      const fetchImpl = jest.fn().mockResolvedValue(answer(200));

      await reprobeForAdmin({ isAdmin: false, endpointsConfig, fetchImpl });
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(getState('Broke')).toBeDefined();

      await reprobeForAdmin({ isAdmin: true, endpointsConfig, fetchImpl });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(getState('Broke')).toBeUndefined();
    });

    it('does not run two probes at once for the same endpoint', async () => {
      noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance' });
      let resolveAnswer;
      const fetchImpl = jest.fn().mockReturnValue(
        new Promise((resolve) => {
          resolveAnswer = resolve;
        }),
      );

      const first = reprobe({ endpointsConfig, fetchImpl });
      const second = reprobe({ endpointsConfig, fetchImpl });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      resolveAnswer(answer(200));
      await expect(Promise.all([first, second])).resolves.toEqual([
        { Broke: 'cleared' },
        { Broke: 'cleared' },
      ]);
    });

    it('probes on its own every ten minutes', () => {
      jest.useFakeTimers();
      try {
        const probe = jest.fn().mockResolvedValue({});
        startAutoReprobe({ probe });
        expect(probe).not.toHaveBeenCalled();
        jest.advanceTimersByTime(DEFAULT_REPROBE_INTERVAL_MS - 1);
        expect(probe).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(probe).toHaveBeenCalledTimes(1);
        stopAutoReprobe();
        jest.advanceTimersByTime(DEFAULT_REPROBE_INTERVAL_MS * 2);
        expect(probe).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    /** Staging sets it short, so a spec can watch a provider come back without a ten-minute wait. */
    it('takes the interval from LETIBOT_REPROBE_INTERVAL_MS when it names one', () => {
      jest.useFakeTimers();
      const before = process.env.LETIBOT_REPROBE_INTERVAL_MS;
      process.env.LETIBOT_REPROBE_INTERVAL_MS = '20000';
      try {
        const probe = jest.fn().mockResolvedValue({});
        startAutoReprobe({ probe });
        jest.advanceTimersByTime(19_999);
        expect(probe).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(probe).toHaveBeenCalledTimes(1);
        stopAutoReprobe();
      } finally {
        if (before === undefined) {
          delete process.env.LETIBOT_REPROBE_INTERVAL_MS;
        } else {
          process.env.LETIBOT_REPROBE_INTERVAL_MS = before;
        }
        jest.useRealTimers();
      }
    });
  });

  it('drops a mark by hand when a turn succeeds on the endpoint', () => {
    noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance' });
    clear('Broke');
    expect(getState('Broke')).toBeUndefined();
  });

  /** A chat that stayed on a marked endpoint keeps sending; its next answer is proof enough. */
  describe('a turn that succeeded', () => {
    const text = { type: 'text', text: 'fine' };

    it('lifts the mark of the endpoint a whole turn answered on', () => {
      noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance' });
      expect(noteTurnSucceeded({ endpoint: 'Broke', contentParts: [text] })).toBe(true);
      expect(getState('Broke')).toBeUndefined();
    });

    it('keeps the mark of a turn that ended in an error part, or was stopped', () => {
      noteTurnFailure({ endpoint: 'Broke', reason: 'out_of_balance' });
      expect(
        noteTurnSucceeded({ endpoint: 'Broke', contentParts: [text, { type: 'error' }] }),
      ).toBe(false);
      expect(noteTurnSucceeded({ endpoint: 'Broke', contentParts: [text], aborted: true })).toBe(
        false,
      );
      expect(getState('Broke')).toMatchObject({ unavailable: true, reason: 'out_of_balance' });
    });

    it('says nothing of an endpoint that was never marked', () => {
      expect(noteTurnSucceeded({ endpoint: 'Broke', contentParts: [text] })).toBe(false);
      expect(getAvailabilityMap()).toEqual({});
    });
  });

  /** The error object a controller catches, not the class: this is the wiring the turn uses. */
  describe('a turn that failed', () => {
    it('greys the endpoint a 402 ended the turn on, with the class the error copy carries', () => {
      expect(
        noteTurnError({
          endpoint: 'Broke',
          model: 'broke-402',
          error: { message: '402 Insufficient Balance', response: { status: 402 } },
        }),
      ).toBe(true);
      expect(getState('Broke')).toMatchObject({
        unavailable: true,
        reason: 'out_of_balance',
        model: 'broke-402',
      });
    });

    it('greys an endpoint a 401 ended the turn on', () => {
      noteTurnError({ endpoint: 'Broke', error: { status: 401 } });
      expect(getState('Broke')?.reason).toBe('invalid_key');
    });

    /** The same line R701's copy is written from: a grey appears exactly where the sentence says
     *  the provider is out, and nowhere else. */
    it.each([
      ['a rate limit', { status: 429 }],
      ['a provider that is down for a minute', { status: 503 }],
      ['a refused connection', { message: 'Connection error.', code: 'ECONNREFUSED' }],
      ['a bad request', { status: 400 }],
    ])('leaves the endpoint selectable after %s', (_label, error) => {
      expect(noteTurnError({ endpoint: 'Broke', error })).toBe(false);
      expect(getState('Broke')).toBeUndefined();
    });

    it('marks nothing when the turn names no endpoint', () => {
      expect(noteTurnError({ error: { status: 402 } })).toBe(false);
      expect(getAvailabilityMap()).toEqual({});
    });
  });
});
