import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

import { validate, freshness, liveState, trendPoints } from '../dist/components.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashd-'));
process.env.DASHD_DIR = tmp;
process.env.DASHD_PUBLISH = '0';
const dashd = await import('../live/dashd.mjs');

const gallery = { ui: 1, type: 'gallery', id: 'g', items: [{ src: 'a.png', alt: 'a' }] };

test('a valid gallery validates', () => {
  assert.deepEqual(validate(gallery), []);
});

test('errors carry JSON pointers', () => {
  const errs = validate({ ui: 1, type: 'gallery', id: 'g', items: [{ alt: 'no src' }], layout: 'masonry' });
  assert.deepEqual(errs.map((e) => e.path).sort(), ['/items/0/src', '/layout']);
});

test('unknown type, bad id and duplicate id are refused', () => {
  const errs = validate({ ui: 1, type: 'stack', id: 'root', children: [
    { type: 'galery', id: 'x' }, { type: 'text', id: 'Bad Id', markdown: 'a' },
    { type: 'text', id: 'root', markdown: 'b' }] });
  assert.equal(errs.length, 3);
  assert.match(errs[0].message, /unknown type "galery"/);
});

test('a gauge with half a scale or off its scale is refused', () => {
  assert.equal(validate({ ui: 1, type: 'gauge', id: 'a', label: 'x', value: 5, min: 0 }).length, 1);
  assert.match(validate({ ui: 1, type: 'gauge', id: 'a', label: 'x', value: 50, min: 0, max: 10 })[0].message, /off its own scale/);
});

test('missing ui version is an error', () => {
  assert.equal(validate({ type: 'text', id: 't', markdown: 'x' })[0].path, '/ui');
});

test('freshness goes stale past twice the expected interval and says why', () => {
  const at = '2026-12-24T10:00:00Z';
  const t0 = Date.parse(at);
  assert.equal(freshness({ at, expect_s: 60 }, null, t0 + 100e3).state, 'fresh');
  const f = freshness({ at, expect_s: 60, source: 'log' }, null, t0 + 130e3);
  assert.equal(f.state, 'stale');
  assert.match(f.why, /log silent/);
  assert.equal(freshness({ at, expect_s: 60 }, { state: 'final' }, t0 + 1e9).state, 'final');
});

test('a dead refresher turns the whole page stale', () => {
  const live = { state: 'live', at: '2026-12-24T10:00:00Z', expect_s: 300 };
  assert.equal(liveState(live, Date.parse(live.at) + 600e3).state, 'live');
  assert.equal(liveState(live, Date.parse(live.at) + 901e3).state, 'stale');
});

test('trendPoints scales and refuses a single point', () => {
  assert.equal(trendPoints([1]), null);
  assert.equal(trendPoints([0, 10]).split(' ').length, 2);
});

test('rsync progress2 tail parses the last progress line', () => {
  const tail = '      1,048,576   2%   10.00MB/s    0:01:30\r     52,428,800  50%   10.01MB/s    0:00:05\r';
  const f = dashd.parseTail(tail, 'rsync-progress2');
  assert.equal(f.percent, 50);
  assert.equal(f.bytes, 52428800);
  assert.equal(f.eta_s, 5);
  assert.equal(f.rate, '10.01MB/s');
  const de = dashd.parseTail('\r     21.037.056   0%   20,5MB/s    0:05:28  \r', 'rsync-progress2');
  assert.deepEqual([de.bytes, de.rate, de.eta_s], [21037056, '20,5MB/s', 328]);
  const b = dashd.parseTail('    964,591,616B  14%   20.5MB/s    0:04:41  ', 'rsync-progress2');
  assert.deepEqual([b.bytes, b.percent], [964591616, 14]);
  assert.equal(dashd.parseTail('  1.50G  40%  20.5MB/s  0:01:00', 'rsync-progress2').bytes, 1610612736);
});

test('a regex parser maps named groups to numbers', () => {
  const f = dashd.parseTail('chunk 3 of 9\nchunk 4 of 9\n', { regex: 'chunk (\\d+) of (\\d+)', fields: ['done', 'total'] });
  assert.deepEqual([f.done, f.total], [4, 9]);
});

test('lifecycle: live while the job runs, stale tiles when the log stops, final when it ends, collected after ttl', async () => {
  const log = path.join(tmp, 'job.log');
  fs.writeFileSync(log, '3/10\n');
  const child = spawn('sleep', ['30']);
  await new Promise((r) => setTimeout(r, 100));
  const spec = dashd.specFromFlags({ id: 'job1', title: 'Job one', pid: String(child.pid), log, parse: 'counter', 'expect-s': '5', 'ttl-s': '60' });
  await dashd.add(spec, { validate });
  const now = Date.now();
  assert.equal(await dashd.pass('job1', now), 'live');
  let doc = JSON.parse(fs.readFileSync(path.join(tmp, 'job1', 'out', 'doc.json'), 'utf8'));
  assert.deepEqual(validate(doc), []);
  const count = doc.tiles.find((t) => t.id === 'count');
  assert.equal(count.value, 3);
  assert.equal(count.expect_s, 5);
  // The log goes quiet: the source's own clock (mtime) is old, so the tile is stale in the page.
  assert.equal(freshness(count, null, now + 11e3).state, 'stale');
  child.kill('SIGKILL');
  await new Promise((r) => child.on('exit', r));
  assert.equal(await dashd.pass('job1', now + 1000), 'final');
  doc = JSON.parse(fs.readFileSync(path.join(tmp, 'job1', 'out', 'doc.json'), 'utf8'));
  assert.equal(doc.live.state, 'final');
  assert.equal(await dashd.pass('job1', now + 2000), 'final');
  assert.equal(await dashd.pass('job1', now + 120e3), 'collected');
  assert.equal(fs.existsSync(path.join(tmp, 'job1')), false);
});

test('a dashboard with no owner whose sources all go silent is orphaned', async () => {
  const log = path.join(tmp, 'o.log');
  fs.writeFileSync(log, '1/2\n');
  const old = new Date(Date.now() - 3600e3);
  fs.utimesSync(log, old, old);
  await dashd.add(dashd.specFromFlags({ id: 'orph', title: 'Orphan', log, parse: 'counter', 'expect-s': '5' }), { validate });
  assert.equal(await dashd.pass('orph'), 'orphan');
});

test('the same id twice replaces, never duplicates', async () => {
  const log = path.join(tmp, 'r.log');
  fs.writeFileSync(log, '1/2\n');
  await dashd.add(dashd.specFromFlags({ id: 'same', title: 'A', log }), { validate });
  await dashd.add(dashd.specFromFlags({ id: 'same', title: 'B', log }), { validate });
  assert.equal(dashd.list().filter((d) => d === 'same').length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'same', 'spec.json'), 'utf8')).title, 'B');
});

test('an invalid spec is refused before it is stored', async () => {
  const spec = dashd.specFromFlags({ id: 'bad', title: 'Bad' });
  spec.doc.tiles.push({ type: 'gauge', id: 'g', label: 'x', min: 0 });
  await assert.rejects(dashd.add(spec, { validate }), /invalid dashboard/);
  assert.equal(fs.existsSync(path.join(tmp, 'bad')), false);
});
