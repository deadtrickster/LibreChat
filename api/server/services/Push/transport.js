/**
 * The one outbound call web push makes: POST the encrypted body to the subscription's endpoint.
 * A push endpoint comes from the browser, so the request goes through the same SSRF guard the
 * rest of the app uses — no redirects, and no private address unless an operator listed it.
 */
const axios = require('axios');
const { applySSRFSafeAgentIfDirect } = require('@librechat/api');

const PUSH_TIMEOUT_MS = 15000;

/**
 * @returns {Promise<{ status: number, error?: string }>} status 0 when it never reached the push
 *   service; the caller treats 404/410 as "this device is gone".
 */
async function sendPush({ endpoint, headers, body }, { allowedAddresses = [] } = {}) {
  const config = {
    method: 'post',
    url: endpoint,
    data: body,
    headers,
    timeout: PUSH_TIMEOUT_MS,
    responseType: 'text',
    /* Every status is an answer the caller maps; axios must not throw on 404 or 410. */
    validateStatus: () => true,
  };
  applySSRFSafeAgentIfDirect(config, endpoint, allowedAddresses);
  try {
    const response = await axios.request(config);
    const ok = response.status >= 200 && response.status < 300;
    /* A refusal's body says why; the caller caps it before logging. */
    const body =
      !ok && typeof response.data === 'string' ? response.data.slice(0, 1000) : undefined;
    return { status: response.status, body };
  } catch (error) {
    return { status: 0, error: error?.code ?? error?.message };
  }
}

module.exports = { sendPush, PUSH_TIMEOUT_MS };
