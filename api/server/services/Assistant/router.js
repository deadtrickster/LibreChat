/**
 * The router: an ordered list of rules with no model, then one tier 1 model call that answers
 * and may hand off. Every request writes its words and the answer into the Assistant chat and
 * one route row with timings and no words.
 */
const family = require('./family');
const profiles = require('./profile');
const chat = require('./chat');
const logs = require('./logs');
const handoffs = require('./handoff');
const llm = require('./llm');
const { matchTier0 } = require('./grammar');
const topics = require('./context');
const { toolsFor, toolNames, runTool, homeToolsFor } = require('./tools');
const { effectiveSafety } = require('./safety');
const { wallAt, wallToInstant } = require('./zoned');

const MAX_ROUNDS = 3;
const RECENT_EXCHANGES = 6;
const RECENT_CHARS = 600;
const MEMORY_CHARS = 1500;

const WORK =
  /^(please |пожалуйста |bitte )?(build|deploy|fix|refactor|implement|write (a|an|the) (document|report|doc|script|program)|research|review (the |my )?(pr|code|branch)|собери|задеплой|почини|исправь|отрефактори|реализуй|напиши (документ|отч[её]т|скрипт|программу)|исследуй|baue|deploye|repariere|refaktoriere|implementiere|schreib (ein |einen )?(dokument|bericht|skript|programm)|recherchiere)\s+\S+(\s+\S+)?/i;
const SESSION_PREFIX = /^@session\b\s*/i;

const SYSTEM = [
  'You are a personal voice assistant. Answer in one to three short sentences, in the language ',
  'of the request, as plain text without markdown. Use the tools for reminders, timers, memory, ',
  'the family knowledge base, the web and home devices. Times the person says are their local ',
  'time; the current local time is given with each request. Only call reminder_create for ',
  'someone else when the person names them. When a request needs real work (code, documents, ',
  'many steps) call handoff_to_session if you have it, otherwise say what you cannot do. ',
  'Never invent tool results.',
].join('');

const LINES = {
  en: {
    timerSet: (w) => `Timer set for ${w}.`,
    timerNone: 'No timer is running.',
    timerCancelled: (n) => (n === 1 ? 'Timer cancelled.' : `${n} timers cancelled.`),
    remindersNone: 'You have no reminders.',
    snoozed: (t) => `Snoozed: ${t}.`,
    done: (t) => `Done: ${t}.`,
    nothingRang: 'No reminder has rung in the last half hour.',
    snoozeLimit: 'That one cannot be snoozed again. Ask a parent.',
    time: (s) => `It is ${s}.`,
    date: (s) => `Today is ${s}.`,
    hours: 'It is outside the hours a parent allowed. Try again later.',
    budget: 'That is all the questions for today.',
    status: (h) => (h ? `${h.title}: ${h.state}.` : 'No task is running.'),
    queued: (t) => `Sent to your session: ${t}. The answer comes here.`,
    noSession: 'I cannot do that kind of work here.',
    failed: 'I could not answer that just now.',
    unlock: 'Unlock the phone to ask that.',
  },
  ru: {
    timerSet: (w) => `Таймер на ${w}.`,
    timerNone: 'Таймеров нет.',
    timerCancelled: (n) => (n === 1 ? 'Таймер отменён.' : `Отменено таймеров: ${n}.`),
    remindersNone: 'Напоминаний нет.',
    snoozed: (t) => `Отложено: ${t}.`,
    done: (t) => `Готово: ${t}.`,
    nothingRang: 'За последние полчаса напоминаний не было.',
    snoozeLimit: 'Это напоминание больше нельзя отложить. Спроси родителей.',
    time: (s) => `Сейчас ${s}.`,
    date: (s) => `Сегодня ${s}.`,
    hours: 'Сейчас не то время, которое разрешили родители. Попробуй позже.',
    budget: 'На сегодня вопросы закончились.',
    status: (h) => (h ? `${h.title}: ${h.state}.` : 'Задач нет.'),
    queued: (t) => `Отправил в твою сессию: ${t}. Ответ придёт сюда.`,
    noSession: 'Такую работу я здесь сделать не могу.',
    failed: 'Сейчас не получилось ответить.',
    unlock: 'Разблокируй телефон, чтобы спросить это.',
  },
  de: {
    timerSet: (w) => `Timer für ${w} gestellt.`,
    timerNone: 'Kein Timer läuft.',
    timerCancelled: (n) => (n === 1 ? 'Timer gelöscht.' : `${n} Timer gelöscht.`),
    remindersNone: 'Du hast keine Erinnerungen.',
    snoozed: (t) => `Verschoben: ${t}.`,
    done: (t) => `Erledigt: ${t}.`,
    nothingRang: 'In der letzten halben Stunde kam keine Erinnerung.',
    snoozeLimit: 'Diese Erinnerung kann nicht mehr verschoben werden. Frag deine Eltern.',
    time: (s) => `Es ist ${s}.`,
    date: (s) => `Heute ist ${s}.`,
    hours: 'Das ist außerhalb der erlaubten Zeit. Versuch es später.',
    budget: 'Für heute sind die Fragen aufgebraucht.',
    status: (h) => (h ? `${h.title}: ${h.state}.` : 'Keine Aufgabe läuft.'),
    queued: (t) => `An deine Sitzung geschickt: ${t}. Die Antwort kommt hierher.`,
    noSession: 'Diese Art Arbeit kann ich hier nicht machen.',
    failed: 'Das konnte ich gerade nicht beantworten.',
    unlock: 'Entsperre das Telefon, um das zu fragen.',
  },
};

const LOCALES = { en: 'en-GB', ru: 'ru-RU', de: 'de-DE' };

/* Over the lock screen: what a person may do without unlocking. Nothing reads memory or lists. */
const LOCKED_TIER0 = new Set([
  'timer_set',
  'timer_cancel',
  'timer_list',
  'snooze',
  'done',
  'time',
  'date',
  'convert',
]);
const LOCKED_TOOLS = new Set(['reminder_create']);

function startOfDay(ms, tz) {
  const w = wallAt(ms, tz);
  return new Date(wallToInstant({ y: w.y, m: w.m, d: w.d, h: 0, mi: 0 }, tz).at);
}

function sayDuration(seconds, lang) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const units = { en: ['h', 'min', 's'], ru: ['ч', 'мин', 'с'], de: ['Std.', 'Min.', 'Sek.'] }[
    lang
  ];
  return [h && `${h} ${units[0]}`, m && `${m} ${units[1]}`, s && `${s} ${units[2]}`]
    .filter(Boolean)
    .join(' ');
}

function createRouter({
  service,
  now = () => Date.now(),
  complete = llm.complete,
  mcp,
  push = () => require('~/server/services/Push'),
  memoryFor,
  recallFor,
  listTools,
} = {}) {
  async function tier0(match, ctx) {
    const L = LINES[match.lang] ?? LINES.en;
    const { args } = match;
    const actions = [];
    switch (match.intent) {
      case 'timer_set': {
        const reminder = await service.create(
          ctx.user,
          {
            text: `Timer ${sayDuration(args.seconds, match.lang)}`,
            kind: 'timer',
            inSeconds: args.seconds,
          },
          { tz: ctx.tz, via: ctx.via, utterance: ctx.text },
        );
        actions.push({ type: 'reminder_created', reminder });
        return { text: L.timerSet(sayDuration(args.seconds, match.lang)), actions };
      }
      case 'timer_list': {
        const { reminders } = await service.list(ctx.user);
        const timers = reminders.filter((r) => r.kind === 'timer');
        if (!timers.length) {
          return { text: L.timerNone, actions };
        }
        return {
          text: timers
            .map(
              (t) =>
                `${t.text}: ${sayDuration(Math.max(0, Math.round((new Date(t.nextFireAt) - now()) / 1000)), match.lang)}`,
            )
            .join('; '),
          actions,
        };
      }
      case 'timer_cancel': {
        const { reminders } = await service.list(ctx.user);
        const timers = reminders.filter(
          (r) =>
            r.kind === 'timer' && ['scheduled', 'snoozed', 'delivered', 'firing'].includes(r.state),
        );
        if (!timers.length) {
          return { text: L.timerNone, actions };
        }
        for (const t of timers) {
          actions.push({
            type: 'reminder_cancelled',
            reminder: await service.cancel(ctx.user, t.id),
          });
        }
        return { text: L.timerCancelled(timers.length), actions };
      }
      case 'reminder_list': {
        const { reminders } = await service.list(ctx.user);
        const live = reminders.filter((r) => r.state !== 'missed');
        return {
          text: live.length
            ? live
                .slice(0, 8)
                .map((r) => `${r.text}: ${r.words}`)
                .join('; ')
            : L.remindersNone,
          actions,
        };
      }
      case 'snooze':
      case 'done': {
        const rung = await service.lastRung(ctx.userId);
        if (!rung) {
          return { text: L.nothingRang, actions };
        }
        try {
          const reminder =
            match.intent === 'snooze'
              ? await service.snooze(ctx.user, String(rung._id), {
                  minutes: args.seconds ? args.seconds / 60 : undefined,
                })
              : await service.done(ctx.user, String(rung._id));
          actions.push({
            type: match.intent === 'snooze' ? 'reminder_snoozed' : 'reminder_done',
            reminder,
          });
          return {
            text: match.intent === 'snooze' ? L.snoozed(rung.text) : L.done(rung.text),
            actions,
          };
        } catch (error) {
          if (error.code === 'snooze_limit') {
            return { text: L.snoozeLimit, actions };
          }
          throw error;
        }
      }
      case 'time': {
        const s = new Intl.DateTimeFormat(LOCALES[match.lang], {
          timeZone: ctx.tz,
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(now());
        return { text: L.time(s), actions };
      }
      case 'date': {
        const s = new Intl.DateTimeFormat(LOCALES[match.lang], {
          timeZone: ctx.tz,
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric',
        }).format(now());
        return { text: L.date(s), actions };
      }
      case 'convert':
        return { text: `${args.value} ${args.from} = ${args.result} ${args.to}`, actions };
      case 'status':
        return { text: L.status(await handoffs.latest(ctx.userId)), actions };
      default:
        return null;
    }
  }

  /** Only the turns of this topic; a new topic or a single-shot action gets none. */
  async function recentExchanges(profile, askId, contextId) {
    if (!contextId) {
      return [];
    }
    const rows = await chat.transcript(profile);
    return rows
      .filter((m) => m.text && !m.reminder && m.messageId !== askId && m.context?.id === contextId)
      .slice(-RECENT_EXCHANGES * 2)
      .map((m) => ({
        role: m.isCreatedByUser ? 'user' : 'assistant',
        content: String(m.text).slice(0, RECENT_CHARS),
      }));
  }

  async function tier1(ctx) {
    const who = { kid: ctx.kid, safety: ctx.safety, sessionPaired: ctx.sessionPaired };
    const homeTools =
      !ctx.locked && toolNames(who).includes('home')
        ? await homeToolsFor({ ...ctx, now, listTools })
        : [];
    const tools = toolsFor({ ...who, homeTools }).filter(
      (t) => !ctx.locked || LOCKED_TOOLS.has(t.function.name),
    );
    const allowed = new Set(tools.map((t) => t.function.name));
    const system = [{ role: 'system', content: SYSTEM }];
    if (ctx.kid) {
      system.push({ role: 'system', content: ctx.safety.prompt });
    }
    if (ctx.recall) {
      system.push({
        role: 'system',
        content: `What you remember:\n${ctx.recall.slice(0, MEMORY_CHARS)}`,
      });
    }
    const w = wallAt(now(), ctx.tz);
    const stamp = `${w.y}-${String(w.m).padStart(2, '0')}-${String(w.d).padStart(2, '0')} ${String(w.h).padStart(2, '0')}:${String(w.mi).padStart(2, '0')} ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][w.dow]} (${ctx.tz})`;
    const messages = [
      ...system,
      ...(await recentExchanges(ctx.profile, ctx.askId, ctx.historyId)),
      { role: 'user', content: `[now ${stamp}]\n${ctx.text}` },
    ];
    const used = [];
    const actions = [];
    const cards = [];
    let modelMs = 0;
    const toolCtx = {
      ...ctx,
      allowed,
      service,
      mcp,
      push,
      llm: { complete },
      handoff: (input) =>
        handoffs.queueHandoff(ctx.userId, {
          ...input,
          source: {
            conversationId: ctx.profile.conversationId,
            messageId: ctx.askId,
            via: ctx.via,
          },
        }),
      memory: ctx.memory,
      homeTools,
    };
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const { message, ms } = await complete({
        user: ctx.user,
        messages,
        tools: round < MAX_ROUNDS - 1 ? tools : undefined,
      });
      modelMs += ms;
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      if (!calls.length) {
        return { text: String(message.content ?? '').trim(), tools: used, actions, cards, modelMs };
      }
      messages.push({ role: 'assistant', content: message.content ?? '', tool_calls: calls });
      for (const call of calls) {
        const name = call.function?.name;
        let args = {};
        try {
          args = JSON.parse(call.function?.arguments || '{}');
        } catch {
          args = {};
        }
        used.push(name);
        const result = await runTool(name, args, toolCtx);
        if (result.action) {
          actions.push(result.action);
        }
        if (result.card) {
          cards.push(result.card);
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content: result.content });
      }
    }
    return { text: '', tools: used, actions, cards, modelMs };
  }

  /**
   * One request. input: { user, text, via, tz, lang, target, msStt, askMessageId, parentMessageId,
   * context: 'new'|'continue', contextId, contextBy: 'default'|'tap', locked }.
   * Returns { route, text, actions, cards, ask, answer, timings, context, next }.
   */
  async function handle(input) {
    const started = now();
    const user = input.user;
    const userId = String(user.id ?? user._id);
    const text = String(input.text ?? '')
      .trim()
      .slice(0, 2000);
    const { profile, tzChanged } = await profiles.ensureProfile(userId, { tz: input.tz });
    if (tzChanged) {
      await service.replanFloating(userId);
    }
    const tz = profile.tz;
    const record = await family.recordOf(userId);
    const role = family.roleFrom(user, record);
    const kid = role === 'kid';
    const safety = effectiveSafety(record?.safety, { kid });
    const command = topics.matchContextCommand(text);
    const body = command ? command.rest : text;
    const lang =
      input.lang ||
      (command && !command.rest ? command.lang : require('./grammar').detectLanguage(text));
    const L = LINES[lang] ?? LINES.en;
    const locked = input.locked === true;
    const match = body ? matchTier0(body) : null;
    const singleShot = Boolean(match) || topics.isReminderRequest(body);
    const { context, next } = topics.resolveContext({
      rows: await chat.transcript(profile),
      requested: input.context,
      requestedId: typeof input.contextId === 'string' ? input.contextId : undefined,
      by: input.contextBy,
      command,
      singleShot: Boolean(body) && singleShot,
      text: body,
      now: now(),
      newAfterMin: profile.contextMinutes,
    });
    const ctx = {
      user: { ...user, id: userId },
      userId,
      userName: user.name || user.username,
      kid,
      safety,
      profile,
      tz,
      lang,
      via: input.via || 'chat',
      text: body,
      utterance: text,
      locked,
      historyId: context.mode === 'continue' && !locked ? context.id : null,
      sessionPaired: input.sessionPaired !== false,
      memory: memoryFor && !locked ? memoryFor(profile, user) : null,
    };
    const ask = await chat.saveAsk(profile, {
      text,
      via: ctx.via,
      messageId: input.askMessageId,
      parentMessageId: input.parentMessageId,
      context,
    });
    ctx.askId = ask.messageId;
    ctx.conversationId = profile.conversationId;
    ctx.messageId = ask.messageId;

    let route;
    let result;
    const routed = now();
    if (kid && record?.allowedHours && !family.withinHours(record.allowedHours, now(), tz)) {
      route = { tier: 0, rule: 'hours', decidedBy: 'rule' };
      result = { text: L.hours, actions: [] };
    } else if (
      kid &&
      Number.isInteger(record?.dailyBudget) &&
      (await logs.routesSince(userId, startOfDay(now(), tz))) >= record.dailyBudget
    ) {
      route = { tier: 0, rule: 'budget', decidedBy: 'rule' };
      result = { text: L.budget, actions: [] };
    } else if (command && !body) {
      route = { tier: 0, rule: 'context', decidedBy: 'rule' };
      result = { text: topics.commandReply(lang, context.mode, context.label), actions: [] };
    } else if (
      locked &&
      (match ? !LOCKED_TIER0.has(match.intent) : !topics.isReminderRequest(body))
    ) {
      route = { tier: 0, rule: 'locked', decidedBy: 'rule' };
      result = { text: L.unlock, actions: [{ type: 'unlock' }] };
    } else if (!locked && (SESSION_PREFIX.test(body) || input.target === 'session')) {
      route = { tier: 2, rule: 'explicit', decidedBy: 'rule' };
      result = kid
        ? { text: L.noSession, actions: [] }
        : await queueDirect(ctx, body.replace(SESSION_PREFIX, ''), L);
    } else {
      const zero = match ? await tier0(match, ctx) : null;
      if (zero) {
        route = {
          tier: 0,
          rule: match.intent === 'status' ? 'status' : 'grammar',
          decidedBy: 'rule',
        };
        result = zero;
      } else if (!locked && !kid && ctx.sessionPaired && WORK.test(body)) {
        route = { tier: 2, rule: 'work', decidedBy: 'rule' };
        result = await queueDirect(ctx, body, L);
      } else {
        route = { tier: 1, rule: 'model', decidedBy: 'qwen4' };
        try {
          ctx.recall =
            recallFor && !locked ? await recallFor(profile, ctx.user, body).catch(() => '') : '';
          result = await tier1(ctx);
          if (result.tools.includes('handoff_to_session')) {
            route = { tier: 2, rule: 'model', decidedBy: 'qwen4' };
          }
          if (!result.text) {
            result.text = L.failed;
          }
        } catch (error) {
          result = { text: L.failed, actions: [], tools: [], error: error.message };
        }
      }
    }
    const answered = now();
    const handoff = result.actions?.find((a) => a.type === 'handoff_queued')?.handoff;
    const answer = await chat.saveAnswer(profile, {
      text: result.text,
      parentMessageId: ask.messageId,
      extra: {
        via: ctx.via,
        tier: route.tier,
        rule: route.rule,
        context,
        ...(handoff && { handoff }),
        ...(result.cards?.length && { cards: result.cards }),
      },
    });
    const timings = {
      msStt: input.msStt ?? null,
      msRoute: routed - started,
      msAnswer: answered - routed,
      msModel: result.modelMs ?? null,
      msTotal: now() - started + (input.msStt ?? 0),
    };
    await logs.logRoute(userId, {
      via: ctx.via,
      rule: route.rule,
      tier: route.tier,
      decidedBy: route.decidedBy,
      kid,
      msStt: timings.msStt,
      msRoute: timings.msRoute,
      msAnswer: timings.msAnswer,
      msTotal: timings.msTotal,
      tools: result.tools ?? [],
    });
    return {
      route,
      text: result.text,
      actions: result.actions ?? [],
      cards: result.cards ?? [],
      ask,
      answer,
      timings,
      profile: {
        name: profile.name,
        conversationId: profile.conversationId,
        personaId: profile.personaId,
      },
      context,
      next,
    };
  }

  async function queueDirect(ctx, task, L) {
    const queued = await handoffs.queueHandoff(ctx.userId, {
      task,
      source: { conversationId: ctx.profile.conversationId, messageId: ctx.askId, via: ctx.via },
    });
    await logs.audit(ctx.userId, { tier: 2, tool: 'handoff_to_session', result: 'queued' });
    return {
      text: L.queued(queued.title),
      actions: [{ type: 'handoff_queued', handoff: queued }],
      tools: ['handoff_to_session'],
    };
  }

  return { handle, tier0, tier1 };
}

module.exports = { createRouter, WORK, SYSTEM, LINES, sayDuration };
