import {
  BACKGROUND_PRIORITY_HEADER,
  BACKGROUND_PRIORITY_VALUE,
  isSelfHostedBaseURL,
  backgroundPriorityHeaders,
  withBackgroundPriority,
  backgroundPriorityConfiguration,
} from './priority';

describe('isSelfHostedBaseURL', () => {
  it.each([
    ['http://10.0.0.7:8090/v1', 'a private class-A address'],
    ['http://172.20.1.5:8080/v1', 'a private class-B address'],
    ['http://10.1.2.3:18091/v1', 'a private class-A address on another port'],
    ['http://127.0.0.1:11434/v1', 'loopback'],
    ['http://localhost:11434/v1', 'localhost'],
    ['http://llama-server:8080/v1', 'a compose service name'],
    ['http://models.local/v1', 'a local suffix'],
    ['http://[::1]:8080/v1', 'an IPv6 loopback'],
  ])('is true for %s (%s)', (baseURL: string, _why: string) => {
    expect(isSelfHostedBaseURL(baseURL)).toBe(true);
  });

  it.each([
    ['https://api.deepseek.com/v1', 'a public API host'],
    ['https://api.z.ai/api/coding/paas/v4', 'a public gateway'],
    ['https://api.openai.com/v1', 'the OpenAI cloud'],
    ['http://8.8.8.8:8080/v1', 'a public literal address'],
    ['', 'an empty string'],
    [undefined, 'undefined'],
    [null, 'null'],
    ['not a url', 'something unparsable'],
  ])('is false for %s (%s)', (baseURL: string | null | undefined, _why: string) => {
    expect(isSelfHostedBaseURL(baseURL)).toBe(false);
  });
});

describe('backgroundPriorityHeaders', () => {
  it('carries the batch mark for a self-hosted server', () => {
    expect(backgroundPriorityHeaders('http://10.0.0.7:8090/v1')).toEqual({
      [BACKGROUND_PRIORITY_HEADER]: BACKGROUND_PRIORITY_VALUE,
    });
    expect(BACKGROUND_PRIORITY_HEADER).toBe('X-Llama-Priority');
    expect(BACKGROUND_PRIORITY_VALUE).toBe('batch');
  });

  it('is undefined for a cloud endpoint', () => {
    expect(backgroundPriorityHeaders('https://api.deepseek.com/v1')).toBeUndefined();
  });
});

describe('withBackgroundPriority', () => {
  it('adds the mark beside the endpoint headers of a background call', () => {
    expect(
      withBackgroundPriority({
        baseURL: 'http://10.0.0.7:8090/v1',
        headers: { Authorization: 'Bearer x' },
        background: true,
      }),
    ).toEqual({
      Authorization: 'Bearer x',
      [BACKGROUND_PRIORITY_HEADER]: BACKGROUND_PRIORITY_VALUE,
    });
  });

  it('leaves an interactive call untouched', () => {
    const headers = { Authorization: 'Bearer x' };
    expect(withBackgroundPriority({ baseURL: 'http://10.0.0.7:8090/v1', headers })).toBe(headers);
  });

  it('leaves a background call to a cloud endpoint untouched', () => {
    const headers = { Authorization: 'Bearer x' };
    expect(
      withBackgroundPriority({
        baseURL: 'https://api.deepseek.com/v1',
        headers,
        background: true,
      }),
    ).toEqual({ Authorization: 'Bearer x' });
  });
});

describe('backgroundPriorityConfiguration', () => {
  it('copies a self-hosted configuration with the mark, without mutating the source', () => {
    const source = {
      baseURL: 'http://10.0.0.7:8090/v1',
      defaultHeaders: { 'X-Custom': 'value' },
    };
    const marked = backgroundPriorityConfiguration(source);
    expect(marked).toEqual({
      baseURL: 'http://10.0.0.7:8090/v1',
      defaultHeaders: {
        'X-Custom': 'value',
        [BACKGROUND_PRIORITY_HEADER]: BACKGROUND_PRIORITY_VALUE,
      },
    });
    expect(source.defaultHeaders).toEqual({ 'X-Custom': 'value' });
    expect(marked).not.toBe(source);
  });

  it('is undefined for a cloud configuration or a configuration with no base URL', () => {
    expect(
      backgroundPriorityConfiguration({ baseURL: 'https://api.deepseek.com/v1' }),
    ).toBeUndefined();
    expect(
      backgroundPriorityConfiguration({ defaultHeaders: { 'X-Custom': 'value' } }),
    ).toBeUndefined();
  });

  it('takes the resolved URL the caller passes over the configuration\u2019s own', () => {
    expect(
      backgroundPriorityConfiguration(
        { baseURL: 'http://10.0.0.7:8090/v1', defaultHeaders: { 'X-Custom': 'value' } },
        'https://api.deepseek.com/v1',
      ),
    ).toBeUndefined();
    expect(backgroundPriorityConfiguration({}, 'http://10.0.0.7:8090/v1')).toEqual({
      defaultHeaders: { [BACKGROUND_PRIORITY_HEADER]: BACKGROUND_PRIORITY_VALUE },
    });
  });
});
