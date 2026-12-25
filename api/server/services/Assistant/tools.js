/**
 * Tier 1's fixed tool set. The schemas are constant so the prompt prefix caches across calls;
 * who may call what (kid tool set, safety level) is decided per call here, on the server.
 */
const { logger } = require('@librechat/data-schemas');
const family = require('./family');
const logs = require('./logs');
const { KID_SAFESEARCH, siteAllowed } = require('./safety');

const PAGE_CHARS = 8000;
const CHECK_CHARS = 4000;

const fn = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

const DEFINITIONS = [
  fn(
    'reminder_create',
    'Set a reminder or a timer. Give exactly one time: in_minutes for "in 20 minutes", at for a ' +
      "local date and time, or rrule with dtstart for a repeating one. Times are the person's local time.",
    {
      text: { type: 'string', description: "What to remind about, in the person's words." },
      kind: { type: 'string', enum: ['reminder', 'timer'] },
      in_minutes: { type: 'number' },
      at: { type: 'string', description: 'Local date and time, YYYY-MM-DDTHH:MM.' },
      rrule: { type: 'string', description: 'RFC 5545 rule, e.g. FREQ=WEEKLY;BYDAY=MO,WE' },
      dtstart: { type: 'string', description: 'Local start of the repeat, YYYY-MM-DDTHH:MM.' },
      for_person: {
        type: 'string',
        description: 'Name of someone else, only if the reminder is for them.',
      },
    },
    ['text'],
  ),
  fn('reminder_list', "List the person's upcoming reminders and timers.", {}),
  fn(
    'reminder_cancel',
    'Cancel a reminder found by its words. all=false skips only the next time of a repeating one.',
    { query: { type: 'string' }, all: { type: 'boolean' } },
    ['query'],
  ),
  fn(
    'memory_remember',
    'Remember something the person asked you to remember. One short sentence.',
    {
      text: { type: 'string' },
      kind: { type: 'string', enum: ['fact', 'preference', 'event', 'relation'] },
    },
    ['text'],
  ),
  fn('memory_recall', 'Search what you remember for the person.', { query: { type: 'string' } }, [
    'query',
  ]),
  fn(
    'kb_search',
    'Search the family knowledge base (manuals, documents, notes).',
    { query: { type: 'string' } },
    ['query'],
  ),
  fn('web_search', 'Search the web.', { query: { type: 'string' } }, ['query']),
  fn('web_fetch', 'Read one web page by URL.', { url: { type: 'string' } }, ['url']),
  fn(
    'home',
    'Read or switch a home device: lights, fans, sockets, sensors. tool is the device tool name.',
    { tool: { type: 'string' }, arguments: { type: 'object' } },
    ['tool'],
  ),
  fn(
    'handoff_to_session',
    'Hand open-ended work (code, documents, long research, anything with many steps) to the ' +
      "person's own long-running session. It answers later in this chat.",
    { task: { type: 'string' }, title: { type: 'string' } },
    ['task'],
  ),
];

const ADULT_TOOLS = DEFINITIONS.map((d) => d.function.name);

const servers = () => ({
  web: process.env.ASSISTANT_WEB_SERVER || 'letibot-web',
  kb: process.env.ASSISTANT_KB_SERVER || 'knowledge',
  home: process.env.ASSISTANT_HOME_SERVER || 'home',
  homeKids: process.env.ASSISTANT_HOME_KIDS_SERVER || 'home-kids',
});

const HOME_LIST_TTL_MS = 5 * 60_000;
const HOME_LIST_RETRY_MS = 30_000;
const HOME_LIST_MAX = 40;
const HOME_DESC_CHARS = 90;
const homeLists = new Map();

/** One MCP server's tools as its tools/list gave them: raw names, descriptions, schemas. */
async function listMcpTools(user, serverName) {
  const { Constants } = require('librechat-data-provider');
  const { getMCPManager } = require('~/config');
  const tools = await getMCPManager(user.id).getServerToolFunctions(user.id, serverName);
  return Object.entries(tools ?? {}).map(([key, tool]) => ({
    name: tool.serverToolName ?? key.split(Constants.mcp_delimiter)[0],
    description: tool.function?.description ?? '',
    parameters: tool.function?.parameters,
  }));
}

/**
 * The device tools this person's home server lists, cached a few minutes so the tier 1 prompt
 * stays the same between calls. An empty list means home is not offered at all.
 */
async function homeToolsFor(ctx) {
  const server = ctx.kid ? servers().homeKids : servers().home;
  const key = `${server}:${ctx.userId}`;
  const cached = homeLists.get(key);
  if (cached && ctx.now() < cached.until) {
    return cached.tools;
  }
  let tools = [];
  let ttl = HOME_LIST_TTL_MS;
  try {
    tools = ((await (ctx.listTools ?? listMcpTools)(ctx.user, server)) ?? [])
      .filter((t) => t?.name)
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, HOME_LIST_MAX);
  } catch (error) {
    logger.warn(`[assistant] listing ${server} tools failed`, error?.message);
    ttl = HOME_LIST_RETRY_MS;
  }
  if (!tools.length) {
    ttl = HOME_LIST_RETRY_MS;
  }
  homeLists.set(key, { tools, until: ctx.now() + ttl });
  return tools;
}

/** `light_on(device*, minutes)`: the arguments a device tool takes, required ones starred. */
function signature(tool) {
  const props = Object.keys(tool.parameters?.properties ?? {});
  const required = new Set(tool.parameters?.required ?? []);
  return `${tool.name}(${props.map((p) => (required.has(p) ? `${p}*` : p)).join(', ')})`;
}

/** The home tool with the real device tool names as an enum, so the model cannot invent one. */
function homeDefinition(homeTools) {
  const lines = homeTools.map((t) => {
    const about = String(t.description).replace(/\s+/g, ' ').trim().slice(0, HOME_DESC_CHARS);
    return `- ${signature(t)}${about ? `: ${about}` : ''}`;
  });
  return fn(
    'home',
    'Read or switch a home device. tool is one of these device tools, arguments are its ' +
      `arguments (* = required):\n${lines.join('\n')}`,
    {
      tool: { type: 'string', enum: homeTools.map((t) => t.name) },
      arguments: { type: 'object' },
    },
    ['tool'],
  );
}

/** Home tools tier 1 runs without a card: reads and the safe direction (off). */
function homeToolAllowed(tool) {
  const extra = String(process.env.ASSISTANT_HOME_SAFE_TOOLS ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  return extra.includes(tool) || /(_status|_state|_read|_list|_get|_off)$/.test(tool);
}

function flatten(result) {
  const first = Array.isArray(result) ? result[0] : result;
  if (typeof first === 'string') {
    return first;
  }
  if (Array.isArray(first)) {
    return first.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('\n');
  }
  return JSON.stringify(first ?? '');
}

/** Calls one tool on an MCP server from librechat.yaml as this person. */
async function callMcp(user, serverName, toolName, toolArguments) {
  const { CacheKeys } = require('librechat-data-provider');
  const { getMCPManager, getFlowStateManager } = require('~/config');
  const { getLogStores } = require('~/cache');
  const methods = require('~/models');
  const result = await getMCPManager(user.id).callTool({
    user,
    serverName,
    toolName,
    provider: 'openai',
    toolArguments,
    unattended: true,
    flowManager: getFlowStateManager(getLogStores(CacheKeys.FLOWS)),
    tokenMethods: {
      findToken: methods.findToken,
      updateToken: methods.updateToken,
      createToken: methods.createToken,
      deleteTokens: methods.deleteTokens,
    },
  });
  return flatten(result);
}

const STRICT_QUERY_BLOCK =
  /\b(porn|sex|nude|naked|xxx|gore|suicide|kill yourself|drugs?|cocaine|heroin|casino|gambl|bet(ting)?|weapon|gun shop)\b|порн|секс|голы[ей]|наркот|казино|суицид|nackt|drogen|glücksspiel/i;

async function pageCheck(ctx, url, text) {
  const { complete } = ctx.llm;
  const prompt = [
    {
      role: 'system',
      content:
        "You check web pages before a child's assistant reads them. Reply with JSON only: " +
        '{"ok": true|false, "reason": "<at most 8 words>"}. ok is false for sexual content, ' +
        'graphic violence, self-harm, drugs, gambling, hate, or scams.',
    },
    {
      role: 'user',
      content: `Page ${new URL(url).hostname}:\n${String(text).slice(0, CHECK_CHARS)}`,
    },
  ];
  try {
    const { message } = await complete({ user: ctx.user, messages: prompt, maxTokens: 60 });
    const match = /\{[\s\S]*\}/.exec(String(message?.content ?? ''));
    const verdict = match ? JSON.parse(match[0]) : null;
    if (typeof verdict?.ok !== 'boolean') {
      return { ok: false, reason: 'the check gave no verdict' };
    }
    return { ok: verdict.ok, reason: String(verdict.reason ?? '').slice(0, 120) };
  } catch (error) {
    logger.warn('[assistant] page check failed', error?.message);
    return { ok: false, reason: 'the check failed' };
  }
}

async function tellGuardiansOfSearch(ctx, what) {
  for (const guardian of await family.guardiansOf(ctx.userId)) {
    await ctx
      .push()
      .notifyUser(guardian, {
        kind: 'reminder',
        title: `${ctx.userName || 'Your kid'} searched the web`,
        body: what,
        url: '/',
        tag: `kid-search:${ctx.userId}`,
        ttlSeconds: 3600,
      })
      .catch(() => null);
  }
}

/** The names this person may be offered, before home is checked against its server. */
function toolNames({ kid, safety, sessionPaired = true }) {
  return kid
    ? safety.tools
    : ADULT_TOOLS.filter((n) => n !== 'handoff_to_session' || sessionPaired);
}

/**
 * The tool set offered to this person: the kid set filtered by the safety level, or all.
 * home carries the listed device tools, and is left out when the server listed none.
 */
function toolsFor({ kid, safety, sessionPaired = true, homeTools = [] }) {
  const names = toolNames({ kid, safety, sessionPaired });
  return DEFINITIONS.filter((d) => names.includes(d.function.name))
    .filter((d) => d.function.name !== 'home' || homeTools.length > 0)
    .map((d) => (d.function.name === 'home' ? homeDefinition(homeTools) : d));
}

const out = (value) => JSON.stringify(value);

/**
 * Runs one tool call. ctx: { user, userId, userName, kid, safety, profile, tz, lang, service,
 * handoff, memory, llm, push, conversationId, messageId, utterance, allowed:Set }.
 * Returns `{content, action?, card?}`; `content` goes back to the model.
 */
async function runTool(name, args, ctx) {
  const input = args && typeof args === 'object' ? args : {};
  if (!ctx.allowed.has(name)) {
    await logs.audit(ctx.userId, { tier: 1, tool: name, result: 'refused' });
    return { content: out({ error: `${name} is not available here` }) };
  }
  const audited = async (result, outcome = 'ok') => {
    await logs.audit(ctx.userId, { tier: 1, tool: name, result: outcome });
    return result;
  };
  try {
    switch (name) {
      case 'reminder_create': {
        if (input.for_person) {
          const kids = await family.kidsOf(ctx.userId);
          const wanted = String(input.for_person).toLowerCase();
          let target = null;
          for (const kidId of kids) {
            const kidUser = await family.findUser(kidId);
            if (
              [kidUser?.name, kidUser?.username].some(
                (n) => n && n.toLowerCase().startsWith(wanted),
              )
            ) {
              target = { userId: kidId, name: kidUser.name || kidUser.username };
            }
          }
          if (!target) {
            return audited(
              {
                content: out({
                  error: `I can set reminders only for you or a kid you look after, not ${input.for_person}`,
                }),
              },
              'refused',
            );
          }
          /* A reminder for someone else waits for an explicit confirm on its card. */
          const card = {
            type: 'reminder_for_other',
            forUserId: target.userId,
            forName: target.name,
            proposal: {
              text: input.text,
              kind: input.kind,
              in_minutes: input.in_minutes,
              at: input.at,
              rrule: input.rrule,
              dtstart: input.dtstart,
            },
          };
          return audited(
            { content: out({ needs_confirmation: true, for: target.name }), card },
            'card',
          );
        }
        const reminder = await ctx.service.create(
          ctx.user,
          {
            text: input.text,
            kind: input.kind,
            inMinutes: input.in_minutes,
            at: input.at,
            rrule: input.rrule,
            dtstart: input.dtstart,
          },
          {
            tz: ctx.tz,
            via: ctx.via,
            conversationId: ctx.conversationId,
            messageId: ctx.messageId,
            utterance: ctx.utterance,
          },
        );
        return audited({
          content: out({ created: reminder.id, text: reminder.text, when: reminder.words }),
          action: { type: 'reminder_created', reminder },
        });
      }
      case 'reminder_list': {
        const { reminders } = await ctx.service.list(ctx.user);
        return audited({
          content: out({
            reminders: reminders
              .slice(0, 20)
              .map((r) => ({ text: r.text, when: r.words, state: r.state })),
          }),
        });
      }
      case 'reminder_cancel': {
        const hits = await ctx.service.findByText(ctx.userId, input.query);
        if (hits.length !== 1) {
          return audited({
            content: out(
              hits.length
                ? { ambiguous: hits.map((h) => h.text) }
                : { error: 'no reminder matches' },
            ),
            ...(hits.length > 1 && {
              card: {
                type: 'reminder_pick',
                candidates: hits.map((h) => ({ id: String(h._id), text: h.text })),
              },
            }),
          });
        }
        const cancelled = await ctx.service.cancel(ctx.user, String(hits[0]._id), {
          all: input.all !== false,
        });
        return audited({
          content: out({ cancelled: cancelled.text }),
          action: { type: 'reminder_cancelled', reminder: cancelled },
        });
      }
      case 'memory_remember':
      case 'memory_recall': {
        if (!ctx.memory) {
          return audited(
            { content: out({ error: 'memory is not available on this server' }) },
            'unavailable',
          );
        }
        const result = await ctx.memory(name, input);
        return audited({
          content: result,
          ...(name === 'memory_remember' && {
            action: { type: 'remembered', text: String(input.text ?? '').slice(0, 300) },
          }),
        });
      }
      case 'kb_search':
        return audited({
          content: (
            await (ctx.mcp ?? callMcp)(ctx.user, servers().kb, 'kb_search', {
              query: String(input.query ?? ''),
            })
          ).slice(0, PAGE_CHARS),
        });
      case 'web_search': {
        const query = String(input.query ?? '').slice(0, 300);
        if (ctx.kid) {
          if (ctx.safety.level === 'strict' && STRICT_QUERY_BLOCK.test(query)) {
            await logs.logKid(ctx.userId, {
              tool: 'web_search',
              query,
              level: ctx.safety.level,
              result: 'blocked',
              reason: 'query not allowed at strict',
            });
            return audited(
              {
                content: out({
                  blocked: true,
                  reason: 'That search is not allowed. Ask a parent.',
                }),
              },
              'blocked',
            );
          }
          await logs.logKid(ctx.userId, {
            tool: 'web_search',
            query,
            level: ctx.safety.level,
            result: 'allowed',
          });
          if (ctx.safety.notify === 'every_search') {
            await tellGuardiansOfSearch(ctx, query);
          }
        }
        const args = { query, max_results: 5 };
        const safeArg = process.env.ASSISTANT_WEB_SAFESEARCH_ARG;
        if (safeArg) {
          /* A USER account is strict even when an admin marked it adult. */
          const strict = ctx.kid || ctx.user?.role === 'USER';
          args[safeArg] = strict ? KID_SAFESEARCH : ctx.safety.safeSearch;
        }
        return audited({
          content: (await (ctx.mcp ?? callMcp)(ctx.user, servers().web, 'web_search', args)).slice(
            0,
            PAGE_CHARS,
          ),
        });
      }
      case 'web_fetch': {
        const url = String(input.url ?? '');
        let parsed;
        try {
          parsed = new URL(url);
        } catch {
          return audited({ content: out({ error: 'not a URL' }) }, 'refused');
        }
        if (!/^https?:$/.test(parsed.protocol)) {
          return audited({ content: out({ error: 'only http and https pages' }) }, 'refused');
        }
        if (
          ctx.kid &&
          ctx.safety.fetchFilter === 'allowlist' &&
          !siteAllowed(url, ctx.safety.allowSites)
        ) {
          await logs.logKid(ctx.userId, {
            tool: 'web_fetch',
            url,
            level: ctx.safety.level,
            result: 'blocked',
            reason: 'not on the allow-list',
          });
          if (ctx.safety.notify === 'every_search') {
            await tellGuardiansOfSearch(ctx, `blocked: ${parsed.hostname}`);
          }
          return audited(
            {
              content: out({
                blocked: true,
                reason: 'That site is not on the list a parent allowed.',
              }),
            },
            'blocked',
          );
        }
        const page = await (ctx.mcp ?? callMcp)(ctx.user, servers().web, 'web_fetch', { url });
        if (ctx.kid) {
          if (ctx.safety.fetchFilter === 'check') {
            const verdict = await pageCheck(ctx, url, page);
            await logs.logKid(ctx.userId, {
              tool: 'web_fetch',
              url,
              level: ctx.safety.level,
              result: verdict.ok ? 'allowed' : 'blocked',
              reason: verdict.reason,
            });
            if (!verdict.ok) {
              return audited(
                {
                  content: out({
                    blocked: true,
                    reason: 'That page is not suitable. Ask a parent.',
                  }),
                },
                'blocked',
              );
            }
          } else {
            await logs.logKid(ctx.userId, {
              tool: 'web_fetch',
              url,
              level: ctx.safety.level,
              result: 'allowed',
            });
          }
          if (ctx.safety.notify === 'every_search') {
            await tellGuardiansOfSearch(ctx, parsed.hostname);
          }
        }
        return audited({ content: page.slice(0, PAGE_CHARS) });
      }
      case 'home': {
        const tool = String(input.tool ?? '');
        if (!(ctx.homeTools ?? []).some((t) => t.name === tool)) {
          return audited(
            { content: out({ error: `there is no device tool ${tool}; use one listed in home` }) },
            'refused',
          );
        }
        if (!homeToolAllowed(tool)) {
          return audited(
            { content: out({ error: `${tool} needs a confirmation card; ask in the Home chat` }) },
            'refused',
          );
        }
        const server = ctx.kid ? servers().homeKids : servers().home;
        const result = await (ctx.mcp ?? callMcp)(ctx.user, server, tool, input.arguments ?? {});
        return audited({ content: result.slice(0, PAGE_CHARS), action: { type: 'home', tool } });
      }
      case 'handoff_to_session': {
        const queued = await ctx.handoff({ task: input.task, title: input.title });
        return audited({
          content: out({ queued: queued.id, note: 'The session answers later in this chat.' }),
          action: { type: 'handoff_queued', handoff: queued },
        });
      }
      default:
        return audited({ content: out({ error: `unknown tool ${name}` }) }, 'refused');
    }
  } catch (error) {
    if (error?.status && error.status < 500) {
      return audited({ content: out({ error: error.message, code: error.code }) }, 'refused');
    }
    logger.warn(`[assistant] tool ${name} failed`, error?.message);
    return audited({ content: out({ error: `${name} failed` }) }, 'error');
  }
}

module.exports = {
  DEFINITIONS,
  ADULT_TOOLS,
  toolsFor,
  toolNames,
  runTool,
  homeToolAllowed,
  homeToolsFor,
  homeDefinition,
  resetHomeTools: () => homeLists.clear(),
  listMcpTools,
  pageCheck,
  callMcp,
  STRICT_QUERY_BLOCK,
};
