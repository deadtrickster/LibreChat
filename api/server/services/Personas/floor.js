const { v4: uuidv4 } = require('uuid');
const { logger } = require('@librechat/data-schemas');
const { addressedPersona, detectLanguage } = require('librechat-data-provider');
const {
  messageText,
  personaIdOf,
  authorOf,
  mentionedPersonas,
  addressedPersonas,
  buildReplyPrompt,
  buildDecisionPrompt,
  parseDecision,
} = require('./context');
const { cardPart, cardText } = require('./cards');

const DEFAULT_SETTINGS = Object.freeze({
  paused: false,
  threshold: 0.55,
  budget: 6,
  cooldownMs: 20000,
  minDelayMs: 1500,
  maxDelayMs: 6000,
  decider: null,
});

function defaultSettings() {
  const decider =
    process.env.PERSONA_DECIDER_ENDPOINT && process.env.PERSONA_DECIDER_MODEL
      ? { endpoint: process.env.PERSONA_DECIDER_ENDPOINT, model: process.env.PERSONA_DECIDER_MODEL }
      : null;
  return { ...DEFAULT_SETTINGS, decider };
}

function clampSettings(input = {}) {
  const out = {};
  const num = (v, lo, hi) =>
    Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : undefined;
  if (input.paused !== undefined) {
    out.paused = input.paused === true;
  }
  if (input.threshold !== undefined) {
    out.threshold = num(input.threshold, 0, 1);
  }
  if (input.budget !== undefined) {
    out.budget = num(Math.round(input.budget), 0, 50);
  }
  if (input.cooldownMs !== undefined) {
    out.cooldownMs = num(input.cooldownMs, 0, 3600000);
  }
  if (input.minDelayMs !== undefined) {
    out.minDelayMs = num(input.minDelayMs, 0, 60000);
  }
  if (input.maxDelayMs !== undefined) {
    out.maxDelayMs = num(input.maxDelayMs, 0, 120000);
  }
  if (input.decider !== undefined) {
    out.decider =
      input.decider && input.decider.endpoint && input.decider.model
        ? { endpoint: String(input.decider.endpoint), model: String(input.decider.model) }
        : null;
  }
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) {
      delete out[key];
    }
  }
  return out;
}

function defaultDeps() {
  const db = () => require('~/models');
  return {
    getMessages: (filter) => db().getMessages(filter),
    saveMessage: (ctx, message, meta) => db().saveMessage(ctx, message, meta),
    getUserById: (id) => db().getUserById(id),
    isBusy: async (conversationId) => {
      const { GenerationJobManager } = require('@librechat/api');
      const status = await GenerationJobManager.getJobStatus(conversationId);
      return status === 'running' || status === 'requires_action';
    },
    publish: (conversationId, event) => collab()?.publish(conversationId, event),
    subscribe: (conversationId, listener) =>
      collab()?.subscribe(conversationId, listener) ?? (() => {}),
    /* Who the AI answers in a shared chat: `mentions` silences autonomous rounds. */
    repliesMode: async (conversationId) => {
      try {
        return (await collab()?.getRepliesMode?.(conversationId)) ?? 'always';
      } catch (error) {
        logger.warn('[Personas] replies mode unavailable', error?.message);
        return 'always';
      }
    },
    acquireFloor: async (conversationId, holder, onPreempt) => {
      const c = collab();
      return c ? c.tryAcquireFloor(conversationId, holder, { onPreempt }) : 'local';
    },
    releaseFloor: (conversationId, token) => collab()?.releaseFloor(conversationId, token),
  };
}

/** An answer to a persona's card names that persona in `metadata.addressedPersonaId`. */
function addressedBy(message, personas) {
  const id = message?.metadata?.addressedPersonaId;
  const persona = id ? personas.find((p) => p.personaId === id) : null;
  return persona ? { persona, reason: 'reply' } : null;
}

function extractorTarget() {
  const endpoint = process.env.PERSONA_MEMORY_EXTRACTOR_ENDPOINT;
  const model = process.env.PERSONA_MEMORY_EXTRACTOR_MODEL;
  return endpoint && model ? { endpoint, model } : null;
}

/** The shared-conversation live layer: events, typing and the one-speaker floor. */
function collab() {
  try {
    return require('~/server/services/Collab');
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND') {
      logger.warn('[Personas] live layer unavailable', error?.message);
    }
    return null;
  }
}

/**
 * Per-conversation floor: after each message every persona present decides whether to speak,
 * the most urgent one over the threshold gets the floor after a short random delay.
 * Timers and in-flight runs live in this process; settings, the autonomous-turn count and
 * cooldowns are persisted, so a restart loses only the queued turn.
 */
function createFloor({
  service,
  generator,
  memory,
  cards,
  deps = {},
  now = Date.now,
  random = Math.random,
} = {}) {
  const d = { ...defaultDeps(), ...deps };
  const timers = { set: deps.setTimeout ?? setTimeout, clear: deps.clearTimeout ?? clearTimeout };
  const state = new Map();
  const seen = new Map();

  const convState = (conversationId) => {
    let s = state.get(conversationId);
    if (!s) {
      s = {
        epoch: 0,
        roundSeq: 0,
        timer: null,
        abort: null,
        running: false,
        deciding: false,
        forced: [],
        addressed: null,
      };
      state.set(conversationId, s);
    }
    return s;
  };

  async function loadFloor(conversationId) {
    const doc = (await service.getFloor(conversationId)) ?? {};
    return {
      settings: { ...defaultSettings(), ...(doc.settings ?? {}) },
      autonomousTurns: doc.autonomousTurns ?? 0,
      lastSpokeAt: doc.lastSpokeAt ?? {},
      owner: doc.owner,
    };
  }

  /** Cancels the queued turn and any decision or generation in flight. */
  function preempt(conversationId) {
    const s = convState(conversationId);
    s.epoch += 1;
    if (s.timer) {
      timers.clear(s.timer);
      s.timer = null;
    }
    if (s.abort) {
      s.abort.abort();
      s.abort = null;
    }
    s.running = false;
    s.deciding = false;
    s.unsubscribe?.();
    s.unsubscribe = null;
    return s.epoch;
  }

  function markSeen(message) {
    const id = message?.messageId;
    if (!id) {
      return false;
    }
    if (seen.has(id)) {
      return true;
    }
    seen.set(id, true);
    if (seen.size > 5000) {
      seen.delete(seen.keys().next().value);
    }
    return false;
  }

  async function onMessage(message) {
    const conversationId = message?.conversationId;
    if (!conversationId || message.unfinished === true || message.error === true) {
      return;
    }
    if (!messageText(message) || markSeen(message)) {
      return;
    }
    const personas = await service.personasIn(conversationId);
    if (personas.length === 0) {
      const home = await service.personaByHome?.(conversationId);
      /* The assistant's chat is not mined for facts: it writes memory only when asked. */
      if (home && !home.assistant) {
        observe(conversationId, message, [home], home.owner);
      }
      return;
    }
    /** A settings line in the chat is a human-side row no persona round reads. */
    if (message.metadata?.collabSystem != null) {
      return null;
    }
    observe(conversationId, message, personas);
    if (message.metadata?.interrupted === true) {
      return null;
    }
    /** A message meant for people only: pre-empt as a human post, but no round runs. */
    if (message.metadata?.humanOnly === true) {
      if (message.isCreatedByUser) {
        preempt(conversationId);
        await service.setFloor(conversationId, { autonomousTurns: 0, lastHumanAt: now() });
      }
      return null;
    }
    const mode = await d.repliesMode(conversationId);
    const s = convState(conversationId);
    let epoch = s.epoch;
    if (message.isCreatedByUser) {
      epoch = preempt(conversationId);
      const text = messageText(message);
      s.forced = mentionedPersonas(text, personas).map((p) => p.personaId);
      const hit =
        addressedBy(message, personas) ?? addressedPersona(text, personas, { conversationId });
      /** In `mentions` mode only an explicit address (an @mention, the name, or an answer to
       *  its card) brings a persona in: a question to the only persona present does not. */
      const explicit =
        mode === 'mentions'
          ? hit != null &&
            (hit.reason === 'mention' || hit.reason === 'name' || hit.reason === 'reply')
          : hit != null;
      s.addressed = explicit
        ? { personaId: hit.persona.personaId, reason: hit.reason, messageId: message.messageId }
        : null;
      await service.setFloor(conversationId, { autonomousTurns: 0, lastHumanAt: now() });
    }
    if (mode === 'mentions' && !message.isCreatedByUser) {
      return null;
    }
    return round(conversationId, epoch, message, personas, mode);
  }

  /** Every persona present remembers what it saw, off the reply path. */
  function observe(conversationId, message, personas, payerId) {
    if (!memory?.observe) {
      return;
    }
    const run = async () => {
      const groupMessages = (await d.getMessages({ conversationId })).filter(
        (m) => m?.metadata?.collabSystem == null,
      );
      const user = payerId
        ? await payer(conversationId, { owner: payerId })
        : await payer(conversationId, {});
      const target = extractorTarget();
      await Promise.all(
        personas.map((persona) =>
          memory.observe({
            persona,
            conversationId,
            message,
            groupMessages,
            personas,
            complete: (prompt) =>
              generator.complete({
                persona,
                user,
                prompt,
                target,
                runId: uuidv4(),
                conversationId,
              }),
          }),
        ),
      );
    };
    run().catch((error) => logger.warn('[Personas] memory observe failed', error?.message));
  }

  /**
   * A human typing delays the floor: a queued turn or a pending decision is dropped and
   * re-decided on their post. A persona already speaking finishes; only a post stops it.
   */
  function onHumanTyping(conversationId) {
    const s = state.get(conversationId);
    if (s && (s.timer || s.deciding)) {
      preempt(conversationId);
    }
  }

  const current = (conversationId, epoch, seq) => {
    const s = convState(conversationId);
    return s.epoch === epoch && (seq === undefined || s.roundSeq === seq);
  };

  async function waitIdle(conversationId, epoch) {
    for (let i = 0; i < 240; i++) {
      if (!current(conversationId, epoch)) {
        return false;
      }
      if (!(await d.isBusy(conversationId))) {
        return true;
      }
      await new Promise((resolve) => timers.set(resolve, 500));
    }
    return false;
  }

  /** Newer rounds supersede older ones; a human post also bumps the epoch. */
  async function round(conversationId, epoch, trigger, personas, mode = 'always') {
    const s = convState(conversationId);
    const seq = ++s.roundSeq;
    const floor = await loadFloor(conversationId);
    const { settings } = floor;
    if (settings.paused || !(await waitIdle(conversationId, epoch))) {
      return null;
    }
    if (!current(conversationId, epoch, seq) || s.running || s.timer) {
      return null;
    }
    const direct = s.addressed?.messageId === trigger.messageId ? s.addressed : null;
    const addressee = direct && personas.find((p) => p.personaId === direct.personaId);
    if (addressee) {
      s.addressed = null;
      const turn = runTurn(conversationId, epoch, addressee, 0, { addressed: true }).catch(
        (error) => {
          logger.error('[Personas] persona turn failed', error);
          return null;
        },
      );
      return {
        persona: addressee,
        urgency: 1,
        reason: direct.reason,
        forced: true,
        addressed: true,
        delay: 0,
        turn,
      };
    }
    /** `mentions` mode has no autonomous rounds and makes no speak decisions: only a direct
     *  address (handled above) brings a persona in. */
    if (mode === 'mentions') {
      return null;
    }
    const authorPersona = personaIdOf(trigger);
    const budgetLeft = floor.autonomousTurns < settings.budget;
    const humanForced = personas.filter((p) => s.forced.includes(p.personaId));
    const mentioned = mentionedPersonas(messageText(trigger), personas).filter(
      (p) => p.personaId !== authorPersona,
    );

    let chosen = null;
    if (humanForced.length > 0) {
      chosen = { persona: humanForced[0], urgency: 1, reason: 'mentioned', forced: true };
    } else if (mentioned.length > 0 && budgetLeft) {
      chosen = { persona: mentioned[0], urgency: 1, reason: 'mentioned', forced: true };
    } else if (budgetLeft) {
      chosen = await decide(conversationId, epoch, floor, personas, authorPersona);
    }
    if (!chosen || !current(conversationId, epoch, seq) || s.running || s.timer) {
      return null;
    }
    const min = chosen.forced ? Math.min(settings.minDelayMs, 800) : settings.minDelayMs;
    const max = Math.max(
      min,
      chosen.forced ? Math.min(settings.maxDelayMs, 2500) : settings.maxDelayMs,
    );
    const delay = Math.round(min + random() * (max - min));
    queueTurn(conversationId, epoch, chosen.persona, delay);
    return { ...chosen, delay };
  }

  /** Queues a turn; a human typing meanwhile drops it. */
  function queueTurn(conversationId, epoch, persona, delay, attempt = 0, opts = {}) {
    const s = convState(conversationId);
    if (!s.unsubscribe) {
      s.unsubscribe = d.subscribe(conversationId, (event) => {
        if (event?.type === 'typing' && event.actor?.kind === 'user') {
          onHumanTyping(conversationId);
        }
      });
    }
    s.timer = timers.set(() => {
      s.timer = null;
      return runTurn(conversationId, epoch, persona, attempt, opts).catch((error) =>
        logger.error('[Personas] persona turn failed', error),
      );
    }, delay);
  }

  async function decide(conversationId, epoch, floor, personas, authorPersona) {
    const t = now();
    const candidates = personas.filter(
      (p) =>
        p.personaId !== authorPersona &&
        t - (floor.lastSpokeAt[p.personaId] ?? 0) >= floor.settings.cooldownMs,
    );
    if (candidates.length === 0) {
      return null;
    }
    const s = convState(conversationId);
    const controller = new AbortController();
    s.abort = controller;
    s.deciding = true;
    const messages = (await d.getMessages({ conversationId })).filter(
      (m) => m?.metadata?.collabSystem == null,
    );
    const user = await payer(conversationId, floor);
    const ownerName = displayNameOf(user);
    const people = participants(messages, personas, ownerName);
    const decisions = await Promise.all(
      candidates.map(async (persona) => {
        const prompt = buildDecisionPrompt({
          persona,
          groupMessages: messages,
          people,
          ownerName,
        });
        const text = await generator.decide({
          persona,
          user,
          prompt,
          decider: floor.settings.decider,
          conversationId,
          runId: uuidv4(),
          signal: controller.signal,
        });
        return { persona, ...parseDecision(text) };
      }),
    );
    if (s.abort === controller) {
      s.abort = null;
      s.deciding = false;
    }
    if (!current(conversationId, epoch)) {
      return null;
    }
    const best = decisions
      .filter((x) => x.speak && x.urgency >= floor.settings.threshold)
      .sort((a, b) => b.urgency - a.urgency)[0];
    return best ?? null;
  }

  function participants(messages, personas, ownerName) {
    const names = new Set();
    for (const m of messages) {
      names.add(authorOf(m, ownerName));
    }
    for (const p of personas) {
      names.add(p.name);
    }
    return [...names];
  }

  /** What the prompts call the person who writes the chat; `User` is only the stored sender. */
  function displayNameOf(user) {
    return user?.name || user?.username || null;
  }

  async function payer(conversationId, floor) {
    const owner = floor.owner ?? (await service.conversationOwner(conversationId));
    const user = owner ? await d.getUserById(owner) : null;
    if (!user) {
      throw new Error(`No owner for conversation ${conversationId}`);
    }
    return { ...user, id: String(user._id ?? user.id ?? owner) };
  }

  /**
   * One persona turn: tokens go out live to every participant as they come, the reply is saved
   * once. A human post mid-stream keeps what was already said, marked interrupted: listeners
   * already show it and the next human message hangs off it.
   */
  async function runTurn(conversationId, epoch, persona, attempt = 0, opts = {}) {
    if (!current(conversationId, epoch)) {
      return null;
    }
    const s = convState(conversationId);
    const holder = { kind: 'persona', id: persona.personaId, name: persona.name };
    const token = await d.acquireFloor(conversationId, holder, () => preempt(conversationId));
    if (!token) {
      if (attempt < 30 && current(conversationId, epoch)) {
        queueTurn(conversationId, epoch, persona, opts.addressed ? 250 : 2000, attempt + 1, opts);
      }
      return null;
    }
    s.forced = s.forced.filter((id) => id !== persona.personaId);
    const controller = new AbortController();
    s.abort = controller;
    s.running = true;
    const messageId = uuidv4();
    let streamed = '';
    try {
      const groupRead = d
        .getMessages({ conversationId })
        .then((rows) => rows.filter((m) => m?.metadata?.collabSystem == null));
      const [floor, groupMessages, homeMessages, personas] = await Promise.all([
        loadFloor(conversationId),
        groupRead,
        d.getMessages({ conversationId: persona.homeConversationId, user: persona.owner }),
        service.personasIn(conversationId),
      ]);
      if (floor.settings.paused) {
        return null;
      }
      const turn = { persona, conversationId, messageId, groupMessages, personas };
      const [user, recall, tools, cardTools, hearsHome] = await Promise.all([
        payer(conversationId, floor),
        memory ? memory.recallFor(turn) : '',
        memory ? memory.toolsFor(turn) : [],
        cards ? cards.toolsFor(turn) : null,
        /* The home chat is the owner's private talk: it stays out of a chat others can read. */
        memory?.hearsHome ? memory.hearsHome({ persona, conversationId }) : true,
      ]);
      const ownerName = displayNameOf(user);
      const people = participants(groupMessages, personas, ownerName);
      const lastHuman = [...groupMessages].reverse().find((m) => m.isCreatedByUser);
      const language = lastHuman ? detectLanguage(messageText(lastHuman)) : null;
      const prompt = buildReplyPrompt({
        persona,
        homeMessages: hearsHome ? homeMessages : [],
        groupMessages,
        people,
        recall,
        language,
        ownerName,
      });
      const text = reply?.trim() ?? '';
      const posted = cardTools?.take() ?? [];
      if (!current(conversationId, epoch) || (!text && posted.length === 0)) {
        return null;
      }
      const parent = groupMessages[groupMessages.length - 1];
      const skeleton = {
        messageId,
        conversationId,
        parentMessageId: parent?.messageId ?? '00000000-0000-0000-0000-000000000000',
        isCreatedByUser: false,
        sender: persona.name,
        iconURL: persona.avatar ?? undefined,
        endpoint: persona.endpoint,
        model: persona.model ?? undefined,
        text: [text, ...posted.map(cardText)].filter(Boolean).join('\n\n'),
        ...(posted.length > 0 && {
          content: [...(text ? [{ type: 'text', text }] : []), ...posted.map(cardPart)],
        }),
        unfinished: false,
        error: false,
        metadata: { personaId: persona.personaId },
      };
      const onToken = (delta) => {
        if (typeof delta !== 'string' || !delta || !current(conversationId, epoch)) {
          return;
        }
        const index = streamed.length;
        streamed += delta;
        d.publish(conversationId, {
          type: 'persona_delta',
          personaId: persona.personaId,
          messageId,
          index,
          delta,
          message: skeleton,
        });
      };

      let text = '';
      let failure = null;
      try {
        text = await generator.reply({
          persona,
          user,
          prompt,
          tools,
          conversationId,
          runId: uuidv4(),
          signal: controller.signal,
          addressed: opts.addressed === true,
          onToken,
        });
      } catch (error) {
        failure = error;
      }
      const live = current(conversationId, epoch);
      const done = live && !failure && typeof text === 'string' && text.trim() !== '';
      const said = done ? text.trim() : streamed.trim();
      const end = (status) =>
        streamed &&
        d.publish(conversationId, {
          type: 'persona_stream_end',
          personaId: persona.personaId,
          messageId,
          status,
        });
      if (!said) {
        end('dropped');
        if (failure && live) {
          throw failure;
        }
        return null;
      }
      const message = {
        ...skeleton,
        text: said,
        unfinished: false,
        error: false,
        metadata: done ? skeleton.metadata : { personaId: persona.personaId, interrupted: true },
      };
      s.running = false;
      if (done) {
        await service.setFloor(conversationId, {
          autonomousTurns: floor.autonomousTurns + 1,
          lastSpokeAt: { [persona.personaId]: now() },
        });
      }
      const saved = await d.saveMessage({ userId: user.id }, message, {
        context: 'Personas.floor.runTurn',
      });
      end(done ? 'done' : 'interrupted');
      d.publish(conversationId, { type: 'message', message: saved ?? message });
      return saved ?? message;
    } finally {
      if (s.abort === controller) {
        s.abort = null;
        s.running = false;
      }
      if (!s.timer) {
        s.unsubscribe?.();
        s.unsubscribe = null;
      }
      d.releaseFloor(conversationId, token);
    }
  }

  async function getSettings(conversationId) {
    return (await loadFloor(conversationId)).settings;
  }

  async function updateSettings(conversationId, patch) {
    const clean = clampSettings(patch);
    await service.setFloor(conversationId, { settings: clean });
    if (clean.paused === true) {
      preempt(conversationId);
    }
    return getSettings(conversationId);
  }

  return {
    onMessage,
    onHumanTyping,
    preempt,
    round,
    runTurn,
    getSettings,
    updateSettings,
    _state: state,
  };
}

module.exports = { createFloor, clampSettings, DEFAULT_SETTINGS };
