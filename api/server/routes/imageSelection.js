/**
 * Image selection REST API, mounted at /api/image-selection/:conversationId. A person stores
 * region masks and pictures, reads them back, lists the conversation's image versions, and
 * replaces a region through the image editor. Only in a conversation they can open; only their own.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { IMAGE_SELECTION_LIMITS } = require('librechat-data-provider');
const { requireJwtAuth } = require('~/server/middleware');
const Collab = require('~/server/services/Collab');
const ImageSelection = require('~/server/services/Selection/image');

const router = express.Router({ mergeParams: true });
router.use(requireJwtAuth);

const userIdOf = (req) => String(req.user.id ?? req.user._id);

router.use('/:conversationId', async (req, res, next) => {
  try {
    const access = await Collab.resolveAccess(req.params.conversationId, userIdOf(req));
    if (access.role == null) {
      return res.status(404).json({ error: 'conversation not found' });
    }
    next();
  } catch (error) {
    logger.error('[image-selection] access check failed', error);
    res.status(500).json({ error: 'image selection request failed' });
  }
});

const fail = (res, error) => {
  if (error instanceof ImageSelection.ImageEditorError) {
    return res
      .status(error.status)
      .json({ error: error.message, editor: error.unreachable ? 'unreachable' : 'failed' });
  }
  if (
    error instanceof ImageSelection.ImageSelectionError ||
    error instanceof ImageSelection.SegmentRequestError
  ) {
    return res.status(error.status).json({ error: error.message });
  }
  logger.error('[image-selection] request failed', error);
  res.status(500).json({ error: 'image selection request failed' });
};

/** The PNG is the raw body; `kind`, `key` and a mask's `meta` (JSON) ride in the query. */
router.post(
  '/:conversationId/blobs',
  express.raw({ type: 'image/png', limit: IMAGE_SELECTION_LIMITS.pngBytes }),
  async (req, res) => {
    try {
      let meta;
      if (typeof req.query.meta === 'string') {
        try {
          meta = JSON.parse(req.query.meta);
        } catch {
          return res.status(400).json({ error: 'meta is not JSON' });
        }
      }
      const png = Buffer.isBuffer(req.body) ? req.body : null;
      res.json(
        await ImageSelection.putBlob(userIdOf(req), req.params.conversationId, {
          kind: req.query.kind,
          key: req.query.key,
          meta,
          png,
        }),
      );
    } catch (error) {
      fail(res, error);
    }
  },
);

router.get('/:conversationId/blobs/:sha', async (req, res) => {
  try {
    const blob = await ImageSelection.getBlob(
      userIdOf(req),
      req.params.conversationId,
      req.params.sha,
    );
    if (!blob) {
      return res.status(404).json({ error: 'not found' });
    }
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    res.send(ImageSelection.bytesOf(blob.png));
  } catch (error) {
    fail(res, error);
  }
});

router.get('/:conversationId/versions', async (req, res) => {
  try {
    res.json(await ImageSelection.getVersions(userIdOf(req), req.params.conversationId));
  } catch (error) {
    fail(res, error);
  }
});

/** The image type's `apply`: `{ ref, base_version, op: 'replace', args: { instruction } }`. */
router.post('/:conversationId/apply', async (req, res) => {
  const { ref, base_version, op, args } = req.body ?? {};
  if (op !== 'replace') {
    return res.status(400).json({ error: `image does not accept op ${op}; it accepts replace` });
  }
  try {
    const result = await ImageSelection.applyReplace({
      userId: userIdOf(req),
      conversationId: req.params.conversationId,
      ref,
      base_version,
      instruction: args?.instruction,
      editor: ImageSelection.createImageEditor({ user: req.user }),
    });
    Collab.publish(req.params.conversationId, {
      type: 'image_version',
      userId: userIdOf(req),
      key: result.key,
      version: result.version.version,
    });
    res.json(result);
  } catch (error) {
    fail(res, error);
  }
});

/** A person's own edit as the next version: the PNG is the body; `key`, `base_version`, `edit` ride in the query. */
router.post(
  '/:conversationId/versions',
  express.raw({ type: 'image/png', limit: IMAGE_SELECTION_LIMITS.pngBytes }),
  async (req, res) => {
    try {
      const result = await ImageSelection.saveVersion({
        userId: userIdOf(req),
        conversationId: req.params.conversationId,
        key: req.query.key,
        base_version: req.query.base_version,
        edit: req.query.edit,
        png: Buffer.isBuffer(req.body) ? req.body : null,
      });
      Collab.publish(req.params.conversationId, {
        type: 'image_version',
        userId: userIdOf(req),
        key: result.key,
        version: result.version.version,
      });
      res.json(result);
    } catch (error) {
      fail(res, error);
    }
  },
);

/* Taps per person per minute; a tap is one SAM pass on a shared GPU. */
const SEGMENT_PER_MINUTE = 90;
const segmentTaps = new Map();

function segmentAllowed(userId, now = Date.now()) {
  const recent = (segmentTaps.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= SEGMENT_PER_MINUTE) {
    segmentTaps.set(userId, recent);
    return false;
  }
  recent.push(now);
  segmentTaps.set(userId, recent);
  return true;
}

/**
 * The object under click points: `{ points: [{x, y, positive}], image | ref }`. Answers NDJSON,
 * progress lines then the mask; 404 `{ resend: true }` when the editor no longer has the ref.
 */
router.post('/:conversationId/segment', async (req, res) => {
  let request;
  try {
    request = ImageSelection.checkSegmentRequest(req.body);
  } catch (error) {
    return fail(res, error);
  }
  if (!segmentAllowed(userIdOf(req))) {
    return res.status(429).json({ error: 'too many taps; wait a moment' });
  }
  const aborted = new AbortController();
  res.on('close', () => aborted.abort());
  try {
    const answer = await ImageSelection.segment({
      user: req.user,
      request,
      signal: aborted.signal,
    });
    if (answer.status === 404) {
      return res.status(404).json({ error: 'unknown ref', resend: true });
    }
    if (answer.status !== 200) {
      return res.status(answer.status).json({ error: answer.error, editor: 'failed' });
    }
    res.status(200);
    res.set({
      'Content-Type': 'application/x-ndjson',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    for await (const line of answer.events) {
      res.write(`${JSON.stringify(line)}\n`);
      res.flush?.();
    }
    res.end();
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    fail(res, error);
  }
});

/** Accept or reject a model edit offered as a proposal: `{ key }`. */
const answerProposal = (answer) => async (req, res) => {
  try {
    const input = {
      userId: userIdOf(req),
      conversationId: req.params.conversationId,
      key: req.body?.key,
      id: req.params.id,
    };
    if (answer === 'reject') {
      return res.json(await ImageSelection.rejectProposal(input));
    }
    const result = await ImageSelection.acceptProposal(input);
    Collab.publish(req.params.conversationId, {
      type: 'image_version',
      userId: userIdOf(req),
      key: result.key,
      version: result.version.version,
    });
    res.json(result);
  } catch (error) {
    fail(res, error);
  }
};
router.post('/:conversationId/proposals/:id/accept', answerProposal('accept'));
router.post('/:conversationId/proposals/:id/reject', answerProposal('reject'));

/* A body over the cap is refused by the raw parser before the handler runs. */
router.use((error, _req, res, next) => {
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'png is too large' });
  }
  next(error);
});

module.exports = router;
