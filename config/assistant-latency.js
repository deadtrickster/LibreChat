/**
 * Measures the assistant router end to end through POST /api/assistant/talk on a running server:
 * tier 0 rules and tier 1 model calls, p50 and p95 per tier, server timings beside wall time.
 *
 *   LATENCY_BASE_URL=http://localhost:3080 LATENCY_EMAIL=... LATENCY_PASSWORD=... \
 *     node config/assistant-latency.js [runs per utterance, default 5]
 *
 * Every request writes into the account's Assistant chat and may create reminders; use a test
 * account. Prints JSON.
 */
const base = (process.env.LATENCY_BASE_URL || 'http://localhost:3080').replace(/\/+$/, '');
const runs = Number(process.argv[2]) || 5;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0';

const UTTERANCES = [
  { tier: 0, text: 'set a timer for 10 minutes' },
  { tier: 0, text: 'который час' },
  { tier: 0, text: 'what are my reminders' },
  { tier: 0, text: '10 km in miles' },
  { tier: 1, text: 'remind me to call the plumber tomorrow at 9' },
  { tier: 1, text: 'напомни мне по будням в 16:30 про пианино' },
  { tier: 1, text: 'Erinnere mich in 20 Minuten an den Kuchen' },
  { tier: 1, text: 'what is the boiling point of water at 2000 metres' },
  { tier: 1, text: 'remember that the piano teacher moved to Tuesdays' },
];

const pct = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
    : null;
};

async function login() {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify({
      email: process.env.LATENCY_EMAIL,
      password: process.env.LATENCY_PASSWORD,
    }),
  });
  if (!res.ok) {
    throw new Error(`login ${res.status}`);
  }
  return (await res.json()).token;
}

async function main() {
  const token = await login();
  const rows = [];
  for (const u of UTTERANCES) {
    for (let i = 0; i < runs; i++) {
      const started = Date.now();
      const res = await fetch(`${base}/api/assistant/talk`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': UA,
        },
        body: JSON.stringify({ text: u.text, tz: 'Europe/Berlin' }),
      });
      const wall = Date.now() - started;
      const body = await res.json().catch(() => ({}));
      rows.push({
        expected: u.tier,
        tier: body.route?.tier ?? null,
        status: res.status,
        wall,
        server: body.timings?.msServer ?? null,
        model: body.timings?.msModel ?? null,
        tools: body.route?.tier === 1 ? (body.actions ?? []).map((a) => a.type) : [],
        text: u.text,
      });
    }
  }
  const summary = {};
  for (const tier of [0, 1, 2]) {
    const hit = rows.filter((r) => r.tier === tier && r.status === 200);
    if (hit.length) {
      summary[`tier${tier}`] = {
        n: hit.length,
        wall_p50: pct(
          hit.map((r) => r.wall),
          50,
        ),
        wall_p95: pct(
          hit.map((r) => r.wall),
          95,
        ),
        server_p50: pct(
          hit.map((r) => r.server),
          50,
        ),
        model_p50:
          tier === 1
            ? pct(
                hit.map((r) => r.model),
                50,
              )
            : undefined,
      };
    }
  }
  const misrouted = rows.filter((r) => r.tier !== r.expected).map((r) => `${r.text} -> ${r.tier}`);
  console.log(JSON.stringify({ base, runs, summary, misrouted, rows }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
