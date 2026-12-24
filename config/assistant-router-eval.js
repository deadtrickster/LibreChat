/**
 * Routes the labelled set (config/assistant-router-set.json) the way the router does: the rules
 * first, then one tier 1 call to an OpenAI-compatible model with the router's prompt and tools.
 * A row is right when it lands on its labelled tier and its first tool call is the labelled one.
 *
 *   ROUTER_EVAL_URL=http://localhost:8080 ROUTER_EVAL_MODEL=qwen4-35b-a3b \
 *     node config/assistant-router-eval.js
 *
 * Writes nothing anywhere. Prints JSON: accuracy overall and per tier, language and person, the
 * model's p50/p95, and every miss.
 */
const path = require('path');

const dir = path.join(__dirname, '..', 'api', 'server', 'services', 'Assistant');
const { matchTier0 } = require(path.join(dir, 'grammar'));
const { WORK, SYSTEM } = require(path.join(dir, 'router'));
const { toolsFor } = require(path.join(dir, 'tools'));
const { effectiveSafety } = require(path.join(dir, 'safety'));
const SET = require('./assistant-router-set.json');

const base = (process.env.ROUTER_EVAL_URL || 'http://localhost:8080').replace(/\/+$/, '');
const model = process.env.ROUTER_EVAL_MODEL || 'qwen4-35b-a3b';
const NOW = '[now 2026-12-24 10:05 Thu (Europe/Berlin)]';

/* homemcp's device tool names, as its tools/list gives them. */
const HOME_TOOLS = [
  ['light_on', 'Switch a light on.'],
  ['light_off', 'Switch a light off.'],
  ['light_status', 'Read whether lights are on.'],
  ['fan_on', 'Switch a fan on.'],
  ['fan_off', 'Switch a fan off.'],
  ['fan_status', 'Read a fan.'],
  ['socket_on', 'Switch a socket on.'],
  ['socket_off', 'Switch a socket off.'],
  ['socket_status', 'Read a socket.'],
  ['sensor_read', 'Read a temperature or humidity sensor.'],
  ['home_overview', 'Every device and its state.'],
].map(([name, description]) => ({
  name,
  description,
  parameters: { type: 'object', properties: { device: { type: 'string' } } },
}));

const pct = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
    : null;
};

async function firstTool(row) {
  const kid = row.who === 'kid';
  const safety = effectiveSafety();
  const messages = [{ role: 'system', content: SYSTEM }];
  if (kid) {
    messages.push({ role: 'system', content: safety.prompt });
  }
  messages.push({ role: 'user', content: `${NOW}\n${row.text}` });
  const started = Date.now();
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      tools: toolsFor({ kid, safety, homeTools: HOME_TOOLS }),
      temperature: 0,
      max_tokens: 300,
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  if (!res.ok) {
    throw new Error(`model ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const message = (await res.json()).choices?.[0]?.message ?? {};
  const call = message.tool_calls?.[0]?.function;
  let device;
  if (call?.name === 'home') {
    try {
      device = JSON.parse(call.arguments || '{}').tool ?? null;
    } catch {
      device = null;
    }
  }
  return { tool: call?.name ?? null, device, ms: Date.now() - started };
}

async function route(row) {
  const match = matchTier0(row.text);
  if (match) {
    return { tier: 0, intent: match.intent };
  }
  if (row.who !== 'kid' && WORK.test(row.text)) {
    return { tier: 2, tool: 'handoff_to_session', rule: 'work' };
  }
  const { tool, device, ms } = await firstTool(row);
  return { tier: tool === 'handoff_to_session' ? 2 : 1, tool, device, ms };
}

const right = (row, got) =>
  got.tier === row.tier &&
  (row.tier === 0
    ? got.intent === row.intent
    : [row.tool ?? null, ...(row.accept ?? [])].includes(got.tool ?? null));

async function main() {
  const rows = [];
  for (const row of SET) {
    rows.push({ row, got: await route(row) });
  }
  const share = (list) =>
    list.length
      ? `${list.filter((r) => right(r.row, r.got)).length}/${list.length} ` +
        `(${((100 * list.filter((r) => right(r.row, r.got)).length) / list.length).toFixed(1)}%)`
      : null;
  const by = (key) =>
    Object.fromEntries(
      [...new Set(rows.map((r) => r.row[key]))].map((v) => [
        v,
        share(rows.filter((r) => r.row[key] === v)),
      ]),
    );
  const ms = rows.filter((r) => r.got.ms != null).map((r) => r.got.ms);
  console.log(
    JSON.stringify(
      {
        model,
        all: share(rows),
        byTier: by('tier'),
        byLang: by('lang'),
        byWho: by('who'),
        modelMs: { calls: ms.length, p50: pct(ms, 50), p95: pct(ms, 95) },
        homeDevices: rows
          .filter((r) => r.got.device !== undefined)
          .map((r) => ({
            text: r.row.text,
            device: r.got.device,
            listed: HOME_TOOLS.some((t) => t.name === r.got.device),
          })),
        misses: rows
          .filter((r) => !right(r.row, r.got))
          .map((r) => ({
            text: r.row.text,
            who: r.row.who,
            want: { tier: r.row.tier, tool: r.row.tool ?? r.row.intent ?? null },
            got: { tier: r.got.tier, tool: r.got.tool ?? r.got.intent ?? null },
          })),
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
