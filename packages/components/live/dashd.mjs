#!/usr/bin/env node
// dashd: keeps live dashboards current without the agent that asked for them.
// A dashboard is a spec (tiles bound to sources) persisted on disk. This process refreshes the
// bindings, publishes through artifactd, freezes the page when its owner ends and collects it
// after a TTL. Reference implementation of the binding contract; the production home is the
// box's supervisor (component-language.md section 10).

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = process.env.DASHD_LIB || path.join(HERE, '..', 'dist', 'components.js');
const DIR = process.env.DASHD_DIR || path.join(os.homedir(), '.local', 'share', 'letibot', 'dashboards');
const HISTORY = 120;
const TAIL_BYTES = 64 * 1024;

// ---------------------------------------------------------------------------------------------
// Sources. Each returns { ok, at, fields, why }: `at` is the source's own clock (a file's mtime,
// a poll's answer time), never the refresher's, so a silent source cannot look fresh.

export function procStart(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    return null;
  }
}

function readProc(src, now) {
  const start = procStart(src.pid);
  const alive = start !== null && (src.start === undefined || String(src.start) === start);
  return { ok: true, at: new Date(now).toISOString(), fields: { alive }, alive };
}

export const PARSERS = {
  // rsync --info=progress2: "  1,234,567  45%   52.31MB/s    0:01:23 (xfr#1, to-chk=0/1)"
  'rsync-progress2': {
    // Thousands separators and the decimal mark follow the locale (1,234.5 or 1.234,5).
    // Newer rsync appends B to the byte count, and -h prints 1.23G. At 100% the time is elapsed, not left.
    re: /([\d,.]+)([kKMGT]?)B?\s+(\d+)%\s+([\d.,]+[kKMGT]?B\/s)\s+(\d+:\d\d:\d\d)/,
    map: (m) => ({ bytes: rsyncBytes(m[1], m[2]), percent: Number(m[3]), rate: m[4], eta: m[5], eta_s: Number(m[3]) >= 100 ? 0 : hms(m[5]) }),
  },
  // "12/340 ..." style counters
  counter: { re: /(\d+)\s*\/\s*(\d+)/, map: (m) => ({ done: Number(m[1]), total: Number(m[2]), percent: (Number(m[1]) / Number(m[2])) * 100 }) },
};

function rsyncBytes(num, unit) {
  if (!unit) return Number(num.replace(/[,.]/g, ''));
  return Math.round(Number(num.replace(',', '.')) * 1024 ** ('kMGT'.indexOf(unit.replace('K', 'k')) + 1));
}

function hms(s) {
  const [a, b, c] = s.split(':').map(Number);
  return a * 3600 + b * 60 + c;
}

export function parseTail(text, parse) {
  const lines = text.split(/[\r\n]+/).filter((l) => l.trim());
  const p = typeof parse === 'string' ? PARSERS[parse] : parse && { re: new RegExp(parse.regex), map: (m) => namedFields(m, parse.fields) };
  let fields = { last_line: lines[lines.length - 1] || '' };
  if (p) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(p.re);
      if (m) { fields = { ...fields, ...p.map(m) }; break; }
    }
  }
  fields.lines = lines.slice(-12);
  return fields;
}

function namedFields(m, names = []) {
  const out = {};
  names.forEach((n, i) => {
    const v = m[i + 1];
    out[n] = v !== undefined && /^-?[\d.]+$/.test(v) ? Number(v) : v;
  });
  return out;
}

function readFile(src) {
  let st;
  try { st = fs.statSync(src.path); } catch { return { ok: false, why: `${src.path} is missing` }; }
  const fd = fs.openSync(src.path, 'r');
  const len = Math.min(st.size, TAIL_BYTES);
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, st.size - len);
  fs.closeSync(fd);
  return { ok: true, at: st.mtime.toISOString(), fields: parseTail(buf.toString('utf8'), src.parse) };
}

async function readHttp(src, now) {
  try {
    const res = await fetch(src.url, { signal: AbortSignal.timeout((src.timeout_s || 10) * 1000) });
    if (!res.ok) return { ok: false, why: `${src.url} answered ${res.status}` };
    const body = await res.json();
    const fields = {};
    for (const [name, ptr] of Object.entries(src.fields || {})) fields[name] = pointer(body, ptr);
    return { ok: true, at: new Date(now).toISOString(), fields };
  } catch (e) {
    return { ok: false, why: `${src.url}: ${e.message}` };
  }
}

function pointer(obj, ptr) {
  return ptr.split('/').slice(1).reduce((o, k) => (o == null ? undefined : o[k.replace(/~1/g, '/').replace(/~0/g, '~')]), obj);
}

async function readSource(src, now) {
  if (src.kind === 'proc') return readProc(src, now);
  if (src.kind === 'file') return readFile(src);
  if (src.kind === 'http') return readHttp(src, now);
  return { ok: false, why: `unknown source kind ${src.kind}` };
}

// ---------------------------------------------------------------------------------------------
// One pass over one dashboard.

function load(id) {
  const dir = path.join(DIR, id);
  const spec = JSON.parse(fs.readFileSync(path.join(dir, 'spec.json'), 'utf8'));
  let state = { status: 'live', history: {}, readings: {}, published_hash: '', published_at: 0, attention: '' };
  try { state = { ...state, ...JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) }; } catch { /* first pass */ }
  return { dir, spec, state };
}

function save(dir, state) {
  const tmp = path.join(dir, 'state.json.tmp');
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, path.join(dir, 'state.json'));
}

function bindValue(state, ref) {
  const [src, field] = ref.split('.');
  const r = state.readings[src];
  return { r, v: r && r.fields ? r.fields[field] : undefined, src, field };
}

/** The document as it stands: the spec's tiles with every bound value filled from the readings. */
export function materialize(spec, state) {
  const doc = JSON.parse(JSON.stringify(spec.doc));
  const fill = (n) => {
    if (n.bind) {
      const binds = typeof n.bind === 'string' ? { value: n.bind } : n.bind;
      for (const [prop, ref] of Object.entries(binds)) {
        const { r, v, src, field } = bindValue(state, ref);
        const expect = spec.sources[src]?.expect_s;
        if (prop === 'points') n.points = (state.history[`${src}.${field}`] || []).map((p) => p[1]);
        else if (prop === 'lines') n.lines = (v || []).map((text) => ({ text: String(text) }));
        else if (v !== undefined) n[prop] = v;
        if (r && r.at) { n.at = r.at; n.source = src; if (expect) n.expect_s = expect; }
      }
      delete n.bind;
    }
    (n.tiles || n.children || []).forEach(fill);
  };
  fill(doc);
  doc.live = {
    state: state.status,
    at: new Date(state.refreshed_at || Date.now()).toISOString(),
    expect_s: spec.heartbeat_s || 300,
    reason: state.reason || undefined,
    owner: spec.owner ? `${spec.owner}` : undefined,
  };
  if (doc.type !== 'dashboard') throw new Error('spec.doc must be a dashboard');
  return { ui: 1, ...doc };
}

export function page(doc, title) {
  const json = JSON.stringify(doc).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title.replace(/[<&"]/g, '')}</title>
<style>html,body{margin:0;background:#EEF1F4}@media (prefers-color-scheme:dark){html,body{background:#0F141A}}body{padding:8px}</style>
</head><body><div id="app"></div>
<script id="doc" type="application/json">${json}</script>
<script src="components.js"></script>
<script>LetibotComponents.render(JSON.parse(document.getElementById('doc').textContent), document.getElementById('app'), {theme: 'auto'});</script>
</body></html>
`;
}

function publish(dir, spec, doc) {
  const out = path.join(dir, 'out');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'index.html'), page(doc, spec.title));
  fs.copyFileSync(LIB, path.join(out, 'components.js'));
  fs.writeFileSync(path.join(out, 'doc.json'), JSON.stringify(doc, null, 1));
  if (process.env.DASHD_PUBLISH === '0') return true;
  const args = ['publish', out, '--id', spec.id, '--title', spec.title, '--tag', 'live-dashboard'];
  if (spec.project) args.push('--project', spec.project);
  const r = spawnSync(process.env.DASHD_ARTIFACTD || 'artifactd', args, { encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) {
    log(spec.id, `publish failed: ${r.error ? r.error.message : (r.stderr || r.stdout || '').trim()}`);
    return false;
  }
  return true;
}

function attention(spec, message) {
  log(spec.id, `attention: ${message}`);
  const argv = spec.attention || (process.env.DASHD_ATTENTION ? JSON.parse(process.env.DASHD_ATTENTION) : null);
  if (!argv) return;
  spawnSync(argv[0], [...argv.slice(1), message], { timeout: 30000 });
}

function log(id, msg) {
  const line = `${new Date().toISOString()} ${id} ${msg}\n`;
  process.stderr.write(line);
  try { fs.appendFileSync(path.join(DIR, 'dashd.log'), line); } catch { /* best effort */ }
}

function exitCode(spec) {
  if (!spec.exit_file) return null;
  try { return fs.readFileSync(spec.exit_file, 'utf8').trim(); } catch { return null; }
}

/** One refresh of one dashboard. `now` is injectable for tests. Returns the new status. */
export async function pass(id, now = Date.now()) {
  const { dir, spec, state } = load(id);
  if (state.status === 'final' || state.status === 'orphan') {
    if (now - state.frozen_at > (spec.ttl_s ?? 7 * 86400) * 1000) {
      log(id, 'ttl passed, collecting');
      if (process.env.DASHD_PUBLISH !== '0') spawnSync(process.env.DASHD_ARTIFACTD || 'artifactd', ['delete', spec.id], { timeout: 30000 });
      fs.rmSync(dir, { recursive: true, force: true });
      return 'collected';
    }
    return state.status;
  }

  for (const [name, src] of Object.entries(spec.sources)) {
    const r = await readSource(src, now);
    if (r.ok) {
      state.readings[name] = { at: r.at, fields: r.fields };
      for (const [f, v] of Object.entries(r.fields)) {
        if (typeof v !== 'number') continue;
        const key = `${name}.${f}`;
        const h = state.history[key] || [];
        if (!h.length || h[h.length - 1][0] !== r.at) h.push([r.at, v]);
        state.history[key] = h.slice(-HISTORY);
      }
    } else {
      state.readings[name] = { ...(state.readings[name] || {}), why: r.why };
    }
  }

  // Lifecycle: the owner's end freezes the page; no owner and every source silent is an orphan.
  const owner = spec.owner && state.readings[spec.owner];
  const silent = Object.entries(spec.sources).every(([n, s]) => {
    const r = state.readings[n];
    return !r || !r.at || now - Date.parse(r.at) > (s.expect_s || 60) * 10 * 1000;
  });
  if (owner && owner.fields && owner.fields.alive === false) {
    const code = exitCode(spec);
    state.status = 'final';
    state.reason = code === null ? 'the job ended' : `the job ended with exit ${code}`;
  } else if (!spec.owner && silent) {
    state.status = 'orphan';
    state.reason = 'no owner and every source silent';
  }

  // Stale sources raise attention once per transition.
  const stale = Object.entries(spec.sources)
    .filter(([n, s]) => s.expect_s && state.readings[n]?.at && now - Date.parse(state.readings[n].at) > s.expect_s * 2 * 1000)
    .map(([n]) => n);
  const key = state.status === 'live' ? stale.join(',') : state.status;
  if (key !== state.attention) {
    if (stale.length && state.status === 'live') attention(spec, `dashboard ${spec.id}: ${stale.join(', ')} silent past expected interval`);
    if (state.status === 'orphan') attention(spec, `dashboard ${spec.id}: orphaned and frozen`);
    state.attention = key;
  }

  state.refreshed_at = now;
  const doc = materialize(spec, state);
  const body = { ...doc, live: { ...doc.live, at: undefined } };
  const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const heartbeat = (spec.heartbeat_s || 300) * 1000;
  const minGap = (spec.min_publish_s ?? 30) * 1000;
  const frozen = state.status !== 'live';
  if (frozen || (hash !== state.published_hash && now - state.published_at >= minGap) || now - state.published_at >= heartbeat) {
    if (publish(dir, spec, doc)) {
      state.published_hash = hash;
      state.published_at = now;
      log(id, `published (${state.status})`);
    }
  }
  if (frozen) state.frozen_at = now;
  save(dir, state);
  return state.status;
}

export function list() {
  try { return fs.readdirSync(DIR).filter((d) => fs.existsSync(path.join(DIR, d, 'spec.json'))); } catch { return []; }
}

// ---------------------------------------------------------------------------------------------
// The one-call authoring path: a spec from flags, validated before it is stored.

function parseFlags(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { out._.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) { out[a.slice(2)] = argv[i + 1]; i++; } else out._.push(a);
  }
  return out;
}

export function specFromFlags(f) {
  if (!f.id || !f.title) throw new Error('--id and --title are required');
  const sources = {};
  const tiles = [];
  if (f.pid) {
    const start = procStart(f.pid);
    if (!start) throw new Error(`pid ${f.pid} is not running`);
    sources.job = { kind: 'proc', pid: Number(f.pid), start };
  }
  if (f.log) {
    sources.log = { kind: 'file', path: path.resolve(f.log), parse: f.parse || undefined, expect_s: Number(f['expect-s'] || 60) };
    if (f.parse === 'rsync-progress2') {
      tiles.push(
        { type: 'progress', id: 'copy', label: 'Copied', max: 100, wide: true, bind: { value: 'log.percent', rate: 'log.rate', eta_s: 'log.eta_s' } },
        { type: 'number', id: 'bytes', label: 'Bytes moved', bind: 'log.bytes' },
        { type: 'series', id: 'rate', label: 'Bytes over time', bind: { points: 'log.bytes' } },
      );
    } else if (f.parse === 'counter') {
      tiles.push(
        { type: 'progress', id: 'done', label: 'Done', max: 100, wide: true, bind: { value: 'log.percent' } },
        { type: 'number', id: 'count', label: 'Items done', bind: 'log.done' },
        { type: 'series', id: 'trend', label: 'Items over time', bind: { points: 'log.done' } },
      );
    }
    tiles.push({ type: 'log', id: 'tail', label: 'Last lines', bind: { lines: 'log.lines' } });
  }
  return {
    id: f.id,
    title: f.title,
    project: f.project,
    owner: sources.job ? 'job' : undefined,
    exit_file: f['exit-file'] ? path.resolve(f['exit-file']) : undefined,
    sources,
    heartbeat_s: Number(f['heartbeat-s'] || 300),
    ttl_s: Number(f['ttl-s'] || 7 * 86400),
    doc: { type: 'dashboard', id: 'dash', eyebrow: f.eyebrow || 'live', title: f.title, lede: f.lede, tiles },
  };
}

export async function add(spec, { validate }) {
  const probe = materialize(spec, { status: 'live', history: {}, readings: {} });
  const errs = validate(probe);
  if (errs.length) throw new Error(`invalid dashboard: ${errs.map((e) => `${e.path} ${e.message}`).join('; ')}`);
  const dir = path.join(DIR, spec.id);
  fs.mkdirSync(dir, { recursive: true });
  // One dashboard per work item: a second add for the same id replaces the spec, not duplicates it.
  fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(spec, null, 1));
  fs.rmSync(path.join(dir, 'state.json'), { force: true });
  return dir;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const f = parseFlags(rest);
  await import(pathToFileURL(LIB));
  const { validate } = globalThis.LetibotComponents;
  if (cmd === 'attach') {
    const spec = f.spec ? JSON.parse(fs.readFileSync(f.spec, 'utf8')) : specFromFlags(f);
    const dir = await add(spec, { validate });
    console.log(`dashboard ${spec.id} stored in ${dir}; dashd refreshes it`);
    if (f.now !== undefined) console.log(await pass(spec.id));
  } else if (cmd === 'once') {
    for (const id of f._.length ? f._ : list()) console.log(id, await pass(id));
  } else if (cmd === 'run') {
    const every = Number(f['interval-s'] || 10) * 1000;
    log('-', `dashd ${process.pid} watching ${DIR}`);
    for (;;) {
      for (const id of list()) {
        try { await pass(id); } catch (e) { log(id, `pass failed: ${e.message}`); }
      }
      await new Promise((r) => setTimeout(r, every));
    }
  } else if (cmd === 'list') {
    for (const id of list()) {
      const { state } = load(id);
      console.log(id, state.status, state.refreshed_at ? new Date(state.refreshed_at).toISOString() : '-');
    }
  } else {
    console.error('usage: dashd attach --id ID --title T [--pid N] [--log FILE --parse rsync-progress2|counter] [--exit-file F] [--project P]\n       dashd attach --spec spec.json\n       dashd run [--interval-s 10] | once [ID...] | list');
    process.exit(2);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
