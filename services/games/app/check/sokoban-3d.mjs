// The 3D grid-push board in a real browser, behind a fake host.
//
// The host page frames the board document the way the fork does (sandbox
// `allow-scripts allow-forms`, no same-origin) and answers the bridge itself.
// Its "server" is the template's own rules.js run in the host page, so a push
// that the rules refuse is refused here too. The check walks, bumps a wall,
// pushes an egg into a nest, undoes it, swipes, switches cameras, and writes
// screenshots per device and theme.
//
// usage: node sokoban-3d.mjs <board.html> <rules.js> <grid.js> <out dir>

import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [docPath, rulesPath, gridPath, outDir] = process.argv.slice(2);
if (!outDir) {
  console.error('usage: node sokoban-3d.mjs <board.html> <rules.js> <grid.js> <out dir>');
  process.exit(2);
}
const doc = readFileSync(docPath, 'utf8');
const rules = readFileSync(rulesPath, 'utf8');
const grid = readFileSync(gridPath, 'utf8').replace(/^export\s+/m, '');
mkdirSync(outDir, { recursive: true });

// Runs in the host page: the bridge and a one-match games service.
function hostMain(cfg) {
  const lib = {};
  const invalid = (message) => ({ __invalid: String(message) });
  // eslint-disable-next-line no-new-func
  const game = new Function('lib', 'invalid', cfg.grid + '\nlib.grid = grid;\n' + cfg.rules + '\nreturn game;')(lib, invalid);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  let state = game.setup({ players: ['p0'], options: { level: cfg.level }, random: Math.random });
  let seq = 0;
  const calls = [];
  window.__calls = calls;
  const frame = document.getElementById('board');
  const post = (msg) => frame.contentWindow.postMessage(msg, '*');
  const view = () => ({ public: clone(state.public) });
  const status = () => (game.active(state).length ? 'playing' : 'over');
  const opened = () => ({
    match_id: 'm-check',
    game_id: 'g-check',
    version: 1,
    view_kind: 'grid-push',
    moves: Object.keys(game.moves),
    status: status(),
    seq,
    view: view(),
  });
  // Walk a trail outside the frame, then hand the frame the result the way
  // the host hands it a tool result.
  window.__jump = (level, trail) => {
    state = game.setup({ players: ['p0'], options: { level }, random: Math.random });
    const names = { u: 'up', d: 'down', l: 'left', r: 'right' };
    for (const ch of trail) {
      state = game.moves.step.run(clone(state), { player: 'p0', args: { dir: names[ch] }, at: Date.now() });
    }
    seq += 1;
    post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: opened() } });
    return state.public.on_goal;
  };
  window.addEventListener('message', (event) => {
    if (event.source !== frame.contentWindow) {
      return;
    }
    const msg = event.data;
    if (!msg || msg.jsonrpc !== '2.0') {
      return;
    }
    if (msg.method === 'ui/initialize') {
      post({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'check host' }, hostContext: { theme: cfg.theme } } });
      return;
    }
    if (msg.method === 'ui/notifications/initialized') {
      post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: opened() } });
      return;
    }
    if (msg.method === 'ui/notifications/size-changed') {
      frame.style.height = msg.params.height + 'px';
      return;
    }
    if (msg.method !== 'tools/call') {
      return;
    }
    const { name, arguments: args } = msg.params;
    calls.push({ name, args: clone(args) });
    const answer = (result) => post({ jsonrpc: '2.0', id: msg.id, result });
    const refuse = (text, extra) => answer({ content: [{ type: 'text', text }], structuredContent: Object.assign({ error: text }, extra || {}), isError: true });
    if (name === 'game_state') {
      answer({ content: [{ type: 'text', text: 'state' }], structuredContent: opened(), isError: false });
      return;
    }
    if (name !== 'game_move') {
      refuse('there is no tool ' + name);
      return;
    }
    if (args.expect_seq !== seq) {
      refuse('the board is stale: the match is at seq ' + seq, { seq });
      return;
    }
    if (!game.active(state).includes('p0')) {
      refuse('the match is over');
      return;
    }
    const mv = game.moves[args.move];
    if (!mv) {
      refuse('no move ' + args.move);
      return;
    }
    const next = mv.run(clone(state), { player: 'p0', args: args.args || {}, at: Date.now() });
    if (next && next.__invalid) {
      refuse(next.__invalid);
      return;
    }
    state = next;
    seq += 1;
    // The service's own answer to a move: no view_kind, as game_move sends it.
    answer({
      content: [{ type: 'text', text: args.move + ' committed at seq ' + seq }],
      structuredContent: { ok: true, seq, match_id: 'm-check', status: status(), seats: [], view: view() },
      isError: false,
    });
  });
}

const DEVICES = [
  { name: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, tier: 'phone' },
  { name: 'tablet', viewport: { width: 1024, height: 768 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, tier: 'other' },
];

const failures = [];
const check = (ok, what) => {
  console.log((ok ? 'ok   ' : 'FAIL ') + what);
  if (!ok) {
    failures.push(what);
  }
};

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

for (const dev of DEVICES) {
  for (const theme of ['light', 'dark']) {
    const tag = dev.name + '-' + theme;
    const ctx = await browser.newContext({
      viewport: dev.viewport,
      deviceScaleFactor: dev.deviceScaleFactor,
      isMobile: dev.isMobile,
      hasTouch: dev.hasTouch,
      colorScheme: theme,
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => {
      if (m.type() === 'error') {
        errors.push(m.text());
      }
    });
    await page.setContent(
      '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>' +
        '<body style="margin:0;background:' + (theme === 'dark' ? '#171717' : '#ffffff') + '">' +
        '<iframe id="board" sandbox="allow-scripts allow-forms" style="display:block;width:100%;border:0;height:600px"></iframe></body></html>'
    );
    await page.evaluate(hostMain, { rules, grid, theme, level: 0 });
    await page.evaluate((html) => {
      document.getElementById('board').srcdoc = html;
    }, doc);

    const frame = page.frameLocator('#board');
    const inFrame = async (fn, arg) => {
      const f = page.frames().find((x) => x !== page.mainFrame());
      return f.evaluate(fn, arg);
    };
    await frame.locator('[data-testid="gp3-canvas"]').waitFor({ timeout: 20000 });
    await page.waitForFunction(() => {
      const f = document.getElementById('board');
      return f && f.offsetHeight > 400;
    });
    await page.waitForTimeout(400);
    const frames0 = await inFrame(() => window.__gp3.frames());
    await page.waitForTimeout(600);
    const frames1 = await inFrame(() => window.__gp3.frames());
    check(frames1 > frames0, tag + ': the scene renders frames (' + frames0 + ' -> ' + frames1 + ')');
    const tier = await inFrame(() => window.__gp3.tier);
    check(tier === dev.tier, tag + ': device tier is ' + dev.tier + ' (got ' + tier + ')');
    const sizes = await frame.locator('.gp3-dpad button, .gp3-tools button').evaluateAll((bs) => bs.map((b) => [b.getBoundingClientRect().width, b.getBoundingClientRect().height]));
    check(sizes.length >= 7 && sizes.every((s) => s[0] >= 40 && s[1] >= 40), tag + ': every control is at least 40 px (' + JSON.stringify(sizes) + ')');
    await page.screenshot({ path: join(outDir, tag + '-1-start.png'), fullPage: true });

    // A wall: the rules refuse, the board stays and keeps working.
    await frame.locator('[data-testid="game-step-left"]').click();
    await page.waitForTimeout(300);
    const err = await frame.locator('[data-testid="game-error"]').textContent();
    check(/wall/.test(err), tag + ': a step into a rock is refused by the rules: ' + JSON.stringify(err));
    check((await inFrame(() => window.__gp3.dino().join(','))) === '2,1', tag + ': the dino did not move');

    await frame.locator('[data-testid="game-step-up"]').click();
    await page.waitForTimeout(350);
    check((await inFrame(() => window.__gp3.dino().join(','))) === '1,1', tag + ': up walks the dino after a refusal');
    await frame.locator('[data-testid="game-step-right"]').click();
    await page.waitForTimeout(900);
    check((await inFrame(() => window.__gp3.covered())) === 1, tag + ': the pushed egg covers its nest');
    const banner = await frame.locator('[data-testid="gp3-banner"]').textContent();
    check(/Level solved!.*2 moves.*1 push .*0:0\d/.test(banner), tag + ': the solved banner shows moves and time: ' + JSON.stringify(banner));
    await page.screenshot({ path: join(outDir, tag + '-2-pushed.png'), fullPage: true });

    await frame.locator('[data-testid="game-undo"]').click();
    await page.waitForTimeout(700);
    check((await inFrame(() => window.__gp3.covered())) === 0, tag + ': undo takes the egg back out of the nest');
    check((await inFrame(() => window.__gp3.dino().join(','))) === '1,1', tag + ': undo walks the dino back');

    // A swipe on the canvas walks too (right, from where the camera looks).
    await inFrame(() => {
      const c = document.querySelector('[data-testid="gp3-canvas"]');
      const r = c.getBoundingClientRect();
      const at = (type, x) => c.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', clientX: x, clientY: r.top + r.height / 2, bubbles: true }));
      at('pointerdown', r.left + r.width * 0.3);
      at('pointermove', r.left + r.width * 0.45);
      at('pointerup', r.left + r.width * 0.6);
    });
    await page.waitForTimeout(900);
    check((await inFrame(() => window.__gp3.covered())) === 1, tag + ': a swipe pushes the egg back in');
    await frame.locator('[data-testid="game-undo"]').click();
    await page.waitForTimeout(700);

    const calls = await page.evaluate(() => window.__calls.map((c) => c.name + ':' + (c.args.move || '') + ':' + JSON.stringify(c.args.args || {})));
    check(calls.every((c) => c.startsWith('game_move:') || c.startsWith('game_state:')), tag + ': only the raw tool names go out: ' + calls.join(' '));
    check(calls.filter((c) => c.startsWith('game_move:step')).length === 4 && calls.filter((c) => c.startsWith('game_move:undo')).length === 2, tag + ': four steps and two undos went through the bridge');
    await page.screenshot({ path: join(outDir, tag + '-3-undone.png'), fullPage: true });

    await frame.locator('[data-testid="game-camera"]').click();
    await page.waitForTimeout(900);
    check((await inFrame(() => window.__gp3.camera())) === 'chase', tag + ': the camera button switches to chase');
    await page.screenshot({ path: join(outDir, tag + '-4-chase.png'), fullPage: true });
    await frame.locator('[data-testid="game-camera"]').click();

    // A bigger level with one nest full and two waiting, for the look.
    const onGoal = await page.evaluate(() => window.__jump(3, 'ldldruuulurdrr'));
    await page.waitForTimeout(1200);
    const covered = await inFrame(() => window.__gp3.covered());
    check(covered === onGoal && covered >= 1, tag + ': three-boxes shows ' + covered + ' covered nests (rules say ' + onGoal + ')');
    await page.screenshot({ path: join(outDir, tag + '-5-three-boxes.png'), fullPage: true });
    await frame.locator('[data-testid="game-camera"]').click();
    await page.waitForTimeout(1000);
    await page.screenshot({ path: join(outDir, tag + '-6-three-boxes-chase.png'), fullPage: true });

    check(errors.length === 0, tag + ': no page errors: ' + errors.join(' | '));
    await ctx.close();
  }
}
await browser.close();
if (failures.length) {
  console.error(failures.length + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
