/**
 * The personal assistant.
 *
 * GET    /api/assistant/me                    profile, pinned chat, family view (creates them)
 * PUT    /api/assistant/me/name   {name}      rename one's own assistant (not kids)
 * PUT    /api/assistant/me/settings {newAfterMin}  when the next turn starts a new topic
 * GET    /api/assistant/context               the current topic and the default for the next turn
 * POST   /api/assistant/talk                  text (JSON) or audio (multipart `audio`): routes it,
 *                                             answers; SSE when the client accepts event-stream;
 *                                             adults capped per ASSISTANT_TALK_MAX/_WINDOW;
 *                                             context new|continue, contextId, contextBy, locked
 * GET    /api/assistant/reminders?owner=      reminders (own, or a guarded kid's)
 * POST   /api/assistant/reminders             create (forUserId: a guarded kid)
 * POST   /api/assistant/reminders/:id/snooze  {minutes?}
 * POST   /api/assistant/reminders/:id/done
 * DELETE /api/assistant/reminders/:id?all=0   cancel (all=0 skips one occurrence)
 * POST   /api/assistant/reminders/action      {token, action}: a notification button, no session
 * GET    /api/assistant/family                the family view
 * PUT    /api/assistant/family/:id/guardianship {guardians, ageBand}   ADMIN
 * PUT    /api/assistant/family/:id/settings   {level, overrides, allowedHours, dailyBudget}  guardian
 * PUT    /api/assistant/family/:id/assistant  {name}       guardian names a kid's assistant
 * GET    /api/assistant/family/:id/chat       the kid's Assistant chat, read-only   guardian
 * GET    /api/assistant/family/:id/searches   the kid's search and fetch log        guardian
 * GET    /api/assistant/handoffs              queued tier 2 work
 */
const fs = require('fs').promises;
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { configMiddleware } = require('~/server/middleware');
const requireJwtAuth = require('~/server/middleware/requireJwtAuth');
const createAssistantTalkLimiter = require('~/server/middleware/limiters/assistantTalkLimiter');
const Assistant = require('~/server/services/Assistant');

const router = express.Router();

const userIdOf = (req) => String(req.user?.id ?? req.user?._id ?? '');

function fail(res, error, what) {
  if (error?.status && error.status < 500) {
    return res
      .status(error.status)
      .json({ error: error.message, ...(error.code && { code: error.code }) });
  }
  logger.warn(`[assistant] ${what} failed`, error?.message);
  return res.status(500).json({ error: `Could not ${what}` });
}

const wrap = (what, handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    fail(res, error, what);
  }
};

router.use((req, res, next) => {
  if (!Assistant.isEnabled()) {
    return res.status(404).json({ error: 'The assistant is not configured on this server' });
  }
  next();
});

/* A notification button on a locked screen: the signed token is the only credential. */
router.post(
  '/reminders/action',
  express.json({ limit: '4kb' }),
  wrap('apply the action', async (req, res) => {
    const { token, action, minutes } = req.body ?? {};
    const claim = Assistant.readActionToken(token);
    if (!claim || !['snooze', 'done'].includes(action)) {
      return res.status(403).json({ error: 'This button has expired' });
    }
    const { service } = Assistant.get();
    const doc = await service.load(claim.reminderId);
    const owner = { id: doc.owner };
    const out =
      action === 'snooze'
        ? await service.snooze(owner, claim.reminderId, { minutes, occurrence: claim.occurrence })
        : await service.done(owner, claim.reminderId, { occurrence: claim.occurrence });
    res.json({ ok: true, reminder: out });
  }),
);

router.use(requireJwtAuth);

router.get(
  '/me',
  wrap('load the assistant', async (req, res) => {
    const userId = userIdOf(req);
    const { profile, tzChanged } = await Assistant.profiles.ensureProfile(userId, {
      tz: req.query.tz,
      lang: typeof req.query.lang === 'string' ? req.query.lang.slice(0, 5) : undefined,
    });
    if (tzChanged) {
      await Assistant.get().service.replanFloating(userId);
    }
    const family = await Assistant.family.familyView(req.user);
    res.json({
      enabled: true,
      profile: {
        name: profile.name,
        conversationId: profile.conversationId,
        personaId: profile.personaId ?? null,
        tz: profile.tz,
        namedBy: profile.namedBy ?? null,
        newAfterMin: profile.contextMinutes ?? Assistant.topics.DEFAULT_NEW_AFTER_MIN,
      },
      family,
      canRename: family.role !== 'kid',
    });
  }),
);

router.put(
  '/me/name',
  wrap('rename the assistant', async (req, res) => {
    if ((await Assistant.family.familyRole(req.user)) === 'kid') {
      return res.status(403).json({ error: 'A parent names your assistant' });
    }
    const profile = await Assistant.profiles.rename(userIdOf(req), req.body?.name, userIdOf(req));
    res.json({ name: profile.name });
  }),
);

router.put(
  '/me/settings',
  wrap('save the settings', async (req, res) => {
    const profile = await Assistant.profiles.setContextMinutes(
      userIdOf(req),
      req.body?.newAfterMin,
    );
    res.json({ newAfterMin: profile.contextMinutes });
  }),
);

/* What the sheet shows before anyone speaks: "Continuing: <topic>" or "New topic". */
router.get(
  '/context',
  wrap('load the context', async (req, res) => {
    const { profile } = await Assistant.profiles.ensureProfile(userIdOf(req));
    const rows = await Assistant.chat.transcript(profile);
    const current = Assistant.topics.currentTopic(rows);
    const newAfterMin = profile.contextMinutes ?? Assistant.topics.DEFAULT_NEW_AFTER_MIN;
    res.json({
      current,
      newAfterMin,
      defaultMode: Assistant.topics.defaultMode(current, Date.now(), newAfterMin),
    });
  }),
);

let upload = null;
async function audioUpload(req, res, next) {
  if (!req.is('multipart/form-data')) {
    return next();
  }
  try {
    if (!upload) {
      const { createMulterInstance } = require('./files/multer');
      upload = await createMulterInstance();
    }
  } catch (error) {
    return fail(res, error, 'accept the audio');
  }
  return upload.single('audio')(req, res, next);
}

async function transcribe(req) {
  const { STTService } = require('~/server/services/Files/Audio/STTService');
  const { configuredRequestBudget } = require('@librechat/api');
  const stt = await STTService.getInstance();
  try {
    const audioBuffer = await fs.readFile(req.file.path);
    const [provider, schema, allowed] = await stt.getProviderSchema(req);
    return await stt.sttRequest(
      provider,
      schema,
      {
        audioBuffer,
        audioFile: {
          originalname: req.file.originalname,
          mimetype: req.file.mimetype,
          size: req.file.size,
        },
        language: req.body?.language || '',
        prompt: req.body?.prompt,
      },
      allowed,
      configuredRequestBudget(req.config, 'speechMs'),
    );
  } finally {
    await fs.unlink(req.file.path).catch(() => {});
  }
}

async function speak(req, text) {
  const { TTSService } = require('~/server/services/Files/Audio/TTSService');
  const appConfig = req.config;
  if (!appConfig?.speech?.tts) {
    return null;
  }
  const tts = await TTSService.getInstance();
  const provider = tts.getProvider(appConfig);
  const schema = appConfig.speech.tts[provider];
  const voice = await tts.getVoice(schema, req.body?.voice);
  const response = await tts.ttsRequest(
    provider,
    schema,
    { input: String(text).slice(0, 1000), voice, stream: false },
    appConfig.speech.tts.allowedAddresses,
  );
  const mime = response.headers?.['content-type'] || 'audio/mpeg';
  return { mime, data: Buffer.from(response.data).toString('base64') };
}

/* Before the upload, so a capped request never reaches STT or the model. */
const talkLimiter = createAssistantTalkLimiter({ isKid: (user) => Assistant.family.isKid(user) });

router.post(
  '/talk',
  talkLimiter,
  configMiddleware,
  audioUpload,
  express.json({ limit: '32kb' }),
  async (req, res) => {
    const wantsStream = String(req.headers.accept ?? '').includes('text/event-stream');
    const send = (type, data) => {
      if (wantsStream) {
        res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };
    const started = Date.now();
    try {
      let text = typeof req.body?.text === 'string' ? req.body.text : '';
      let msStt = null;
      if (wantsStream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
      }
      if (req.file) {
        const t = Date.now();
        text = await transcribe(req);
        msStt = Date.now() - t;
        send('transcript', { text, ms: msStt });
      }
      if (!text.trim()) {
        if (wantsStream) {
          send('error', { error: 'Nothing was said' });
          return res.end();
        }
        return res.status(400).json({ error: 'Nothing was said' });
      }
      let via = req.file ? 'talk' : 'chat';
      if (['talk', 'quick', 'chat', 'tui'].includes(req.body?.via)) {
        via = req.body.via;
      }
      const result = await Assistant.get().router.handle({
        user: req.user,
        text,
        via,
        tz: req.body?.tz,
        lang: ['en', 'ru', 'de'].includes(req.body?.lang) ? req.body.lang : undefined,
        target: req.body?.target,
        context: ['new', 'continue'].includes(req.body?.context) ? req.body.context : undefined,
        contextId: typeof req.body?.contextId === 'string' ? req.body.contextId : undefined,
        contextBy: req.body?.contextBy === 'tap' ? 'tap' : 'default',
        locked: req.body?.locked === true || req.body?.locked === 'true',
        askMessageId: req.body?.messageId,
        parentMessageId: req.body?.parentMessageId,
        msStt,
      });
      send('route', { ...result.route });
      send('context', { ...result.context, next: result.next });
      send('delta', { text: result.text });
      for (const action of result.actions) {
        send('action', action);
      }
      for (const card of result.cards) {
        send('card', card);
      }
      const wantSpeech = req.body?.speak === true || req.body?.speak === 'true';
      let audio = null;
      if (wantSpeech && result.text) {
        const t = Date.now();
        audio = await speak(req, result.text).catch((error) => {
          logger.warn('[assistant] speech failed', error?.message);
          return null;
        });
        result.timings.msTts = Date.now() - t;
        if (audio) {
          send('audio', audio);
        }
      }
      const body = {
        transcript: req.file ? text : undefined,
        route: result.route,
        text: result.text,
        actions: result.actions,
        cards: result.cards,
        ask: result.ask,
        answer: result.answer,
        context: result.context,
        next: result.next,
        timings: { ...result.timings, msServer: Date.now() - started },
        ...(audio && !wantsStream && { audio }),
      };
      if (wantsStream) {
        send('done', { ask: result.ask, answer: result.answer, timings: body.timings });
        return res.end();
      }
      return res.json(body);
    } catch (error) {
      if (wantsStream) {
        send('error', {
          error: error?.status && error.status < 500 ? error.message : 'The assistant failed',
        });
        logger.warn('[assistant] talk failed', error?.message);
        return res.end();
      }
      return fail(res, error, 'answer');
    }
  },
);

router.get(
  '/reminders',
  wrap('list reminders', async (req, res) => {
    const out = await Assistant.get().service.list(req.user, {
      owner: typeof req.query.owner === 'string' ? req.query.owner : undefined,
      include: req.query.include === 'all' ? 'all' : 'live',
    });
    res.json(out);
  }),
);

router.post(
  '/reminders',
  wrap('create the reminder', async (req, res) => {
    const b = req.body ?? {};
    const reminder = await Assistant.get().service.create(
      req.user,
      {
        text: b.text,
        kind: b.kind,
        inSeconds: b.inSeconds,
        inMinutes: b.inMinutes,
        inHours: b.inHours,
        at: b.at,
        rrule: b.rrule,
        dtstart: b.dtstart,
        tzMode: b.tzMode,
        forUserId: b.forUserId,
        maxSnoozes: b.maxSnoozes,
        ownerMayCancel: b.ownerMayCancel,
        escalateAfterMin: b.escalateAfterMin,
        speak: b.speak,
      },
      { tz: b.tz, via: b.via === 'chat' ? 'chat' : 'panel' },
    );
    res.status(201).json(reminder);
  }),
);

router.post(
  '/reminders/:id/snooze',
  wrap('snooze the reminder', async (req, res) => {
    res.json(
      await Assistant.get().service.snooze(req.user, req.params.id, { minutes: req.body?.minutes }),
    );
  }),
);

router.post(
  '/reminders/:id/done',
  wrap('finish the reminder', async (req, res) => {
    res.json(await Assistant.get().service.done(req.user, req.params.id));
  }),
);

router.delete(
  '/reminders/:id',
  wrap('cancel the reminder', async (req, res) => {
    res.json(
      await Assistant.get().service.cancel(req.user, req.params.id, { all: req.query.all !== '0' }),
    );
  }),
);

router.get(
  '/family',
  wrap('load the family', async (req, res) => {
    res.json(await Assistant.family.familyView(req.user));
  }),
);

router.put(
  '/family/:id/guardianship',
  wrap('set guardians', async (req, res) => {
    const row = await Assistant.family.setGuardianship(req.user, req.params.id, req.body ?? {});
    res.json({ userId: row.user, guardians: row.guardians, ageBand: row.ageBand });
  }),
);

router.put(
  '/family/:id/settings',
  wrap('save the kid settings', async (req, res) => {
    await Assistant.family.setKidSettings(req.user, req.params.id, req.body ?? {});
    const view = await Assistant.family.familyView(req.user);
    res.json(view.kids.find((k) => k.userId === req.params.id) ?? null);
  }),
);

router.put(
  '/family/:id/assistant',
  wrap('name the assistant', async (req, res) => {
    await Assistant.family.assertGuardian(userIdOf(req), req.params.id);
    const profile = await Assistant.profiles.rename(req.params.id, req.body?.name, userIdOf(req));
    res.json({ name: profile.name });
  }),
);

router.get(
  '/family/:id/chat',
  wrap('load the kid chat', async (req, res) => {
    await Assistant.family.assertGuardian(userIdOf(req), req.params.id);
    const { profile } = await Assistant.profiles.ensureProfile(req.params.id);
    res.json({
      readOnly: true,
      name: profile.name,
      messages: await Assistant.chat.transcript(profile),
    });
  }),
);

router.get(
  '/family/:id/searches',
  wrap('load the search log', async (req, res) => {
    await Assistant.family.assertGuardian(userIdOf(req), req.params.id);
    res.json({ entries: await Assistant.logs.kidLog(req.params.id) });
  }),
);

router.get(
  '/handoffs',
  wrap('list handoffs', async (req, res) => {
    res.json({ handoffs: await Assistant.handoffs.list(userIdOf(req)) });
  }),
);

module.exports = router;
