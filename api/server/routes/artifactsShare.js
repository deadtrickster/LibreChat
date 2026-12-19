/**
 * Publish an artifact panel's content to artifactd (a local self-hosted
 * artifact host) so the user can open it on any device.
 *
 * POST /api/artifacts/share { title, type, content, identifier, conversationId, messageId }
 * -> { url }
 *
 * The artifactd token never leaves the server: only ARTIFACTD_URL (a boolean)
 * is exposed through the startup config so the client knows to show the button.
 * A successful share is recorded (services/Artifacts/shareUpdates) so later
 * edits of the same artifact in a saved message are republished there.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { getConvo } = require('~/models');
const {
  MAX_CONTENT_BYTES,
  normalizeType,
  artifactFiles,
  buildArtifactId,
  conversationToken,
  buildPublishMeta,
  publishToArtifactd,
  renderReactHtml,
  renderMermaidHtml,
  inlineUiImports,
} = require('~/server/services/Artifacts/publish');
const { recordShare } = require('~/server/services/Artifacts/shareUpdates');

const router = express.Router();

async function conversationTags(userId, conversationId) {
  if (!userId || !conversationId) {
    return [];
  }
  try {
    const convo = await getConvo(userId, conversationId);
    return Array.isArray(convo?.tags) ? convo.tags : [];
  } catch (error) {
    logger.warn('[artifactsShare] could not read conversation tags', error);
    return [];
  }
}

router.post('/share', requireJwtAuth, async (req, res) => {
  const baseUrl = process.env.ARTIFACTD_URL?.trim();
  const token = process.env.ARTIFACTD_TOKEN?.trim();
  if (!baseUrl || !token) {
    return res.status(503).json({ error: 'artifactd is not configured on this server' });
  }

  const { title, type, content, identifier, conversationId, messageId } = req.body ?? {};
  if (typeof content !== 'string' || content.trim() === '') {
    return res.status(400).json({ error: 'content is required' });
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) {
    return res.status(413).json({ error: 'artifact is too large to share' });
  }

  try {
    const userId = req.user?.id ?? req.user?._id?.toString();
    const tags = await conversationTags(userId, conversationId);
    const files = artifactFiles(type, content, title);
    const meta = buildPublishMeta({
      title,
      identifier: identifier || messageId,
      conversationId,
      tags,
      files,
      hashSource: `${title ?? ''}\n${content}`,
    });
    const published = await publishToArtifactd({ baseUrl, token, meta, files });
    await recordShare({
      artifactdId: published.id ?? meta.id,
      conversationId,
      identifier: identifier ?? '',
      user: userId,
      title,
      type,
      content,
      version: published.version,
    });
    return res.status(200).json({
      url: published.url,
      raw_url: published.raw_url,
      id: published.id,
      version: published.version,
      kind: published.kind,
    });
  } catch (error) {
    logger.error('[artifactsShare] failed to publish artifact', error);
    return res.status(502).json({ error: error?.message ?? 'artifactd publish failed' });
  }
});

module.exports = router;
module.exports.normalizeType = normalizeType;
module.exports.artifactFiles = artifactFiles;
module.exports.buildArtifactId = buildArtifactId;
module.exports.conversationToken = conversationToken;
module.exports.buildPublishMeta = buildPublishMeta;
module.exports.publishToArtifactd = publishToArtifactd;
module.exports.renderReactHtml = renderReactHtml;
module.exports.renderMermaidHtml = renderMermaidHtml;
module.exports.inlineUiImports = inlineUiImports;
