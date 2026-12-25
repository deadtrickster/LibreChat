import { StreamPacer, fenceSafeCut } from '../pacer';

const FRAME = 1000 / 60;

/** Arrival times for `tokens` tokens of `chars` each at `tps`, with a `stallMs` pause every
 *  `every` tokens: the shape a co-tenant's chunked prefill gives a writer. */
function trace(tokens: number, tps: number, every = 0, stallMs = 0, chars = 4) {
  const rows: Array<{ at: number; length: number }> = [];
  let at = 0;
  for (let i = 1; i <= tokens; i++) {
    at += 1000 / tps;
    if (every > 0 && i % every === 0) {
      at += stallMs;
    }
    rows.push({ at, length: i * chars });
  }
  return rows;
}

/** Visible-update times when the trace is played through the pacer at 60 frames a second. */
function play(rows: Array<{ at: number; length: number }>) {
  const pacer = new StreamPacer();
  const updates: number[] = [];
  let shown = 0;
  let i = 0;
  const end = rows[rows.length - 1].at;
  for (let now = rows[0].at; now <= end; now += FRAME) {
    while (i < rows.length && rows[i].at <= now) {
      pacer.arrive(rows[i].length, rows[i].at);
      i++;
    }
    const visible = pacer.tick(now);
    if (visible > shown) {
      shown = visible;
      updates.push(now);
    }
  }
  return { updates, shown, pacer };
}

const gapsOver = (times: number[], ms: number) =>
  times.slice(1).filter((t, i) => t - times[i] > ms).length;

describe('StreamPacer', () => {
  it('shows the first arrival at once', () => {
    const pacer = new StreamPacer();
    pacer.arrive(12, 1000);
    expect(pacer.tick(1000)).toBe(12);
  });

  it('builds a reserve under steady arrival and keeps it near its target', () => {
    const rows = trace(600, 30);
    const { pacer, updates } = play(rows);
    const backlog = pacer.backlogMs(rows[rows.length - 1].at);
    expect(backlog).toBeGreaterThan(400);
    expect(backlog).toBeLessThan(1200);
    expect(gapsOver(updates, 150)).toBe(0);
  });

  it('carries the text through 0.55 s stalls that freeze the raw stream', () => {
    const rows = trace(1400, 37, 87, 550);
    expect(
      gapsOver(
        rows.map((row) => row.at),
        150,
      ),
    ).toBe(16);
    const { updates } = play(rows);
    expect(
      gapsOver(
        updates.filter((t) => t > 3000),
        150,
      ),
    ).toBe(0);
  });

  it('never holds more than the cap, and catches up faster as the reserve grows', () => {
    const pacer = new StreamPacer({ maxMs: 2500 });
    pacer.arrive(4, 0);
    for (let at = 100; at <= 3000; at += 100) {
      pacer.arrive(at * 0.12, at);
    }
    pacer.arrive(4000, 3010);
    pacer.tick(3010);
    expect(pacer.backlogMs(3010)).toBeLessThanOrEqual(2500 + 1);
  });

  it('flushes everything at once', () => {
    const pacer = new StreamPacer();
    pacer.arrive(4, 0);
    pacer.arrive(400, 100);
    expect(pacer.tick(110)).toBeLessThan(400);
    expect(pacer.flush()).toBe(400);
    expect(pacer.done).toBe(true);
  });
});

describe('fenceSafeCut', () => {
  const fence =
    'Before.\n```letibot-tool\n{"id":"c1"}\n```\n<!-- letibot:fallback:start -->\n> read\n<!-- letibot:fallback:end -->\nAfter.';

  it('jumps past a whole fence and its fallback', () => {
    const inside = fence.indexOf('"id"');
    expect(fence.slice(0, fenceSafeCut(fence, inside))).toMatch(/fallback:end -->$/);
  });

  it('stops before a fence that is still arriving', () => {
    const partial = 'Before.\n```letibot-tool\n{"id":"c';
    expect(fenceSafeCut(partial, partial.length)).toBe('Before.\n'.length);
  });

  it('leaves plain text and closed fences alone', () => {
    expect(fenceSafeCut(fence, 3)).toBe(3);
    expect(fenceSafeCut(fence, fence.length - 2)).toBe(fence.length - 2);
  });

  it('does not split a surrogate pair', () => {
    const text = 'ok \u{1F600} ok';
    expect(fenceSafeCut(text, 4)).toBe(5);
  });
});
