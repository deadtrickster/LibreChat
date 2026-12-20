const { FileContext } = require('librechat-data-provider');
const {
  saveMcpResourceFile,
  fetchMcpResourceBytes,
  MAX_MCP_RESOURCE_FILE_BYTES,
} = require('@librechat/api');
const { getRetentionExpiry } = require('./retention');
const { getStrategyFunctions } = require('./strategies');
const db = require('~/models');

/**
 * Saves one file an MCP tool returned as a resource (an STL, its editable
 * source) as a File record of the message the tool call belongs to. All
 * behaviour lives in `@librechat/api`; this only supplies the app's storage,
 * database method and retention.
 */
async function saveMcpResourceAttachment({ req, resource }) {
  const source = req.config.fileStrategy;
  const { saveBuffer } = getStrategyFunctions(source);
  if (!saveBuffer) {
    return null;
  }
  const retention = await getRetentionExpiry(req);
  return saveMcpResourceFile(resource, {
    userId: req.user.id,
    tenantId: req.user.tenantId,
    source,
    context: FileContext.message_attachment,
    retention,
    saveBuffer,
    createFile: (file, noUpdate) => db.createFile(file, noUpdate),
    fetchBytes: (uri) => fetchMcpResourceBytes(uri, { maxBytes: MAX_MCP_RESOURCE_FILE_BYTES }),
  });
}

module.exports = { saveMcpResourceAttachment };
