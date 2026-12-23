/**
 * The image editor behind a region replace: the `imagegen` MCP server's masked edit. The parent
 * and the mask go up with `image_upload`, and `image_edit` repaints inside the mask. A server that
 * cannot be reached, or answers without a picture, is an ImageEditorError the card can retry.
 */
const { CacheKeys } = require('librechat-data-provider');

const EDITOR_TIMEOUT_MS = 300_000;

class ImageEditorError extends Error {
  constructor(message, { status = 502, unreachable = false } = {}) {
    super(message);
    this.status = status;
    this.unreachable = unreachable;
  }
}

const dataUrl = (png) => `data:image/png;base64,${png.toString('base64')}`;

/** The id an upload or an edit answered with: the JSON tail of an edit, else the first id named. */
function answeredId(text, preferAfterArrow = false) {
  const json = /\{[^{}]*"image_id"\s*:\s*"([^"]+)"[^{}]*\}\s*$/.exec(text);
  if (json) {
    return json[1];
  }
  if (preferAfterArrow) {
    const arrow = /(?:->|→|\bto)\s+(img-[\w-]+)/.exec(text);
    if (arrow) {
      return arrow[1];
    }
  }
  const any = /\b(img-[\w-]+)/.exec(text);
  return any ? any[1] : null;
}

/** The first picture of a formatted tool answer, as bytes. */
function firstImage(artifacts) {
  const parts = [...(artifacts?.content ?? []), ...(artifacts?.imageAttachments ?? [])];
  for (const part of parts) {
    const url = part?.image_url?.url ?? part?.image_url;
    if (typeof url === 'string' && url.startsWith('data:')) {
      return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
    }
  }
  return null;
}

function textOf(content) {
  if (typeof content === 'string') {
    return content;
  }
  return Array.isArray(content) ? content.map((part) => part?.text ?? '').join('\n') : '';
}

/**
 * An editor that calls tools through LibreChat's MCP manager as `user`. `call` may be given
 * instead, for tests: `(toolName, args) => [content, artifacts]`.
 */
function createImageEditor({ user, serverName, call } = {}) {
  const server = serverName || process.env.SELECTION_IMAGE_EDITOR_MCP || 'imagegen';
  const invoke =
    call ??
    (async (toolName, toolArguments) => {
      const { getMCPManager, getFlowStateManager } = require('~/config');
      const { getLogStores } = require('~/cache');
      const { findToken, createToken, updateToken, deleteTokens } = require('~/models');
      const manager = getMCPManager();
      if (!manager) {
        throw new ImageEditorError('the image editor is unreachable', { unreachable: true });
      }
      return manager.callTool({
        user,
        serverName: server,
        toolName,
        provider: 'openai',
        toolArguments,
        options: { signal: AbortSignal.timeout(EDITOR_TIMEOUT_MS) },
        flowManager: getFlowStateManager(getLogStores(CacheKeys.FLOWS)),
        tokenMethods: { findToken, createToken, updateToken, deleteTokens },
        unattended: true,
      });
    });

  const run = async (toolName, args) => {
    try {
      return await invoke(toolName, args);
    } catch (error) {
      if (error instanceof ImageEditorError) {
        throw error;
      }
      throw new ImageEditorError('the image editor is unreachable', { unreachable: true });
    }
  };

  const upload = async (png) => {
    const [content] = await run('image_upload', { url: dataUrl(png) });
    const id = answeredId(textOf(content));
    if (!id) {
      throw new ImageEditorError(`the image editor refused the upload: ${textOf(content)}`);
    }
    return id;
  };

  return {
    server,
    /** The parent repainted inside the mask: the editor's picture, at whatever size it answers. */
    async replace({ image, mask, instruction, imageId }) {
      const parentId = imageId ?? (await upload(image));
      const maskId = await upload(mask);
      const [content, artifacts] = await run('image_edit', {
        image_id: parentId,
        instruction,
        mask: maskId,
      });
      const picture = firstImage(artifacts);
      if (!picture) {
        throw new ImageEditorError(
          `the image editor did not return a picture: ${textOf(content).slice(0, 300)}`,
        );
      }
      return {
        png: picture,
        parentId,
        editorId: answeredId(textOf(content), true),
      };
    },
  };
}

module.exports = { createImageEditor, ImageEditorError, answeredId, firstImage };
