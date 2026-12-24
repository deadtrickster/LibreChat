/**
 * The fork's client for cad-mcp: the bearer-protected per-version artifacts (topology.json and
 * view.bin) and the MCP tools the server's selection half calls (`cad_topology`, `cad_edit`,
 * `cad_history`, `cad_revert`). Read from CAD_MCP_URL and CAD_MCP_TOKEN; unset, every call
 * refuses with 503 and the card says cad-mcp is not reachable.
 */
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const {
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

class CadMcpError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

/** `{url, token}` from the environment, or null when cad-mcp is not configured here. */
function cadConfig() {
  const url = String(process.env.CAD_MCP_URL ?? '')
    .trim()
    .replace(/\/+$/, '');
  const token = String(process.env.CAD_MCP_TOKEN ?? '').trim();
  return url && token ? { url, token } : null;
}

function requireConfig() {
  const config = cadConfig();
  if (!config) {
    throw new CadMcpError('cad-mcp is not configured here (CAD_MCP_URL, CAD_MCP_TOKEN)', 503);
  }
  return config;
}

const isConfigured = () => cadConfig() != null;

/** The model id is a path segment we build into a URL: only its own alphabet crosses. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

function assertModelId(modelId) {
  if (typeof modelId !== 'string' || !MODEL_ID.test(modelId)) {
    throw new CadMcpError('bad cad model id', 400);
  }
  return modelId;
}

/** `4`, `'4'`, `'v4'` -> 4; refuses anything else. */
function versionNumber(version) {
  const match = /^v?(\d+)$/i.exec(String(version ?? '').trim());
  const n = match ? Number(match[1]) : NaN;
  if (!Number.isInteger(n) || n < 1) {
    throw new CadMcpError('bad cad version', 400);
  }
  return n;
}

const ARTIFACTS = new Set(['topology.json', 'view.bin']);

/** One version's artifact bytes, streamed through with the MCP bearer token. */
async function fetchArtifact(modelId, version, name) {
  if (!ARTIFACTS.has(name)) {
    throw new CadMcpError('unknown cad artifact', 400);
  }
  const { url, token } = requireConfig();
  const n = versionNumber(version);
  const target = `${url}/models/${assertModelId(modelId)}/v${n}/${name}`;
  let res;
  try {
    res = await fetch(target, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
    });
  } catch (error) {
    throw new CadMcpError(`cad-mcp is unreachable: ${error?.message ?? 'fetch failed'}`, 502);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const body = await res.json();
      detail = typeof body?.error === 'string' ? `: ${body.error}` : '';
    } catch {
      /* a refusal without JSON still has its status */
    }
    throw new CadMcpError(
      `cad-mcp answered ${res.status} for ${modelId} v${n} ${name}${detail}`,
      res.status === 404 ? 404 : 502,
    );
  }
  return Buffer.from(await res.arrayBuffer());
}

const fetchTopologyBytes = (modelId, version) => fetchArtifact(modelId, version, 'topology.json');
const fetchViewBytes = (modelId, version) => fetchArtifact(modelId, version, 'view.bin');

let connection = null;

async function connect() {
  if (connection) {
    return connection;
  }
  const { url, token } = requireConfig();
  const transport = new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'librechat-selection', version: '1.0.0' });
  await client.connect(transport);
  connection = { client, transport };
  return connection;
}

/** Calls one cad-mcp tool; one retry after a dropped session, because streamable HTTP sessions expire. */
async function callTool(name, args) {
  requireConfig();
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { client } = await connect();
      return await client.callTool({ name, arguments: args });
    } catch (error) {
      lastError = error;
      connection = null;
    }
  }
  throw new CadMcpError(`cad-mcp ${name} failed: ${lastError?.message ?? 'unknown error'}`, 502);
}

/** The JSON payload of a tool result, or a thrown CadMcpError carrying the server's own words. */
function payloadOf(result, tool) {
  const item = (result?.content ?? []).find((entry) => entry && entry.type === 'text');
  const text = typeof item?.text === 'string' ? item.text : '';
  if (result?.isError) {
    throw new CadMcpError(text || `cad-mcp ${tool} failed`, 400);
  }
  if (!text) {
    throw new CadMcpError(`cad-mcp ${tool} answered no text`, 502);
  }
  try {
    return JSON.parse(text);
  } catch {
    /* A clarify answer or a plain sentence is the tool's own answer, not a crash. */
    return { ok: false, message: text };
  }
}

async function callJson(name, args) {
  return payloadOf(await callTool(name, args), name);
}

const cadTopology = (args) => callJson('cad_topology', args);
const cadEdit = (args) => callJson('cad_edit', args);
const cadHistory = (modelId) => callJson('cad_history', { model_id: assertModelId(modelId) });
const cadRevert = (modelId, version) =>
  callJson('cad_revert', {
    model_id: assertModelId(modelId),
    version: `v${versionNumber(version)}`,
  });

/** Test seam: forget the cached MCP session. */
function resetConnection() {
  connection = null;
}

module.exports = {
  CadMcpError,
  cadConfig,
  isConfigured,
  assertModelId,
  versionNumber,
  fetchArtifact,
  fetchTopologyBytes,
  fetchViewBytes,
  callTool,
  callJson,
  cadTopology,
  cadEdit,
  cadHistory,
  cadRevert,
  resetConnection,
};
