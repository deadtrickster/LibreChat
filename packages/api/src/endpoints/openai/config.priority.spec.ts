import { getOpenAIConfig } from './config';

/**
 * The custom-endpoint client turns the `background` flag into the `X-Llama-Priority: batch`
 * header, and only for a self-hosted base URL. These run the real `getOpenAIConfig` so the
 * header placement in the resulting configuration is the one a title, memory or summary
 * client is built from.
 */
describe('getOpenAIConfig background priority', () => {
  const selfHosted = 'http://10.0.0.7:8090/v1';
  const cloud = 'https://api.deepseek.com/v1';

  it('marks a background call to a self-hosted endpoint', () => {
    const { configOptions } = getOpenAIConfig('local-key', {
      reverseProxyUrl: selfHosted,
      background: true,
    });
    expect(configOptions?.defaultHeaders).toEqual({ 'X-Llama-Priority': 'batch' });
  });

  it('keeps the configured headers alongside the mark', () => {
    const { configOptions } = getOpenAIConfig('local-key', {
      reverseProxyUrl: selfHosted,
      headers: { 'X-Custom': 'value' },
      background: true,
    });
    expect(configOptions?.defaultHeaders).toEqual({
      'X-Custom': 'value',
      'X-Llama-Priority': 'batch',
    });
  });

  it('keeps a priority the endpoint config states over the background mark', () => {
    const { configOptions } = getOpenAIConfig('local-key', {
      reverseProxyUrl: selfHosted,
      headers: { 'x-llama-priority': 'interactive' },
      background: true,
    });
    expect(configOptions?.defaultHeaders).toEqual({ 'x-llama-priority': 'interactive' });
  });

  it('leaves an interactive call to a self-hosted endpoint unmarked', () => {
    const { configOptions } = getOpenAIConfig('local-key', {
      reverseProxyUrl: selfHosted,
      headers: { 'X-Custom': 'value' },
    });
    expect(configOptions?.defaultHeaders).toEqual({ 'X-Custom': 'value' });
    const headers = configOptions?.defaultHeaders as Record<string, string> | undefined;
    expect(headers?.['X-Llama-Priority']).toBeUndefined();
  });

  it('never marks a background call to a cloud endpoint', () => {
    const { configOptions } = getOpenAIConfig('cloud-key', {
      reverseProxyUrl: cloud,
      headers: { 'X-Custom': 'value' },
      background: true,
    });
    expect(configOptions?.defaultHeaders).toEqual({ 'X-Custom': 'value' });
    const headers = configOptions?.defaultHeaders as Record<string, string> | undefined;
    expect(headers?.['X-Llama-Priority']).toBeUndefined();
  });
});
