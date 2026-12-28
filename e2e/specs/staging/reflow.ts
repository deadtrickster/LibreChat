import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import type { ElementHandle, Locator, Page, TestInfo } from '@playwright/test';
import { landingSettled } from './helpers';

export type ReflowOptions = {
  /** The surface's name: the report's prefix and the shot directory. */
  feature: string;
  surface: Locator;
  /** Fixed or sticky layers (header, card island, card dock, composer, notice banner) as present. */
  layers?: Locator[];
  /** Elements whose content may scroll sideways without counting as cut text. */
  allowScroll?: Locator[];
  /** Elements whose text may be cut without an ellipsis. */
  allowEllipsis?: Locator[];
  /** Elements inside the surface that must keep a stated share of it: a squeezed flex item keeps
   *  its box while its text collapses to nothing, and an empty box has nothing to scroll, so no
   *  other check here can see it. `surfaceWidth` is the surface's own width in CSS pixels. */
  minWidth?: (page: Page, surfaceWidth: number) => { locator: Locator; px: number; what: string }[];
  /** False for a surface of plain text with no control in it: the Tab key has no reason to stop. */
  focus?: boolean;
};

type Box = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
};

/** What the page receives: each ElementHandle passed in arrives as its element. */
type El = HTMLElement | SVGElement;
type Measured = {
  surface: El;
  layers: El[];
  allowScroll: El[];
  allowEllipsis: El[];
  minWidths: { el: El; px: number; what: string }[];
};

/**
 * The geometry checks, all read in one pass: page scroll, containment, layer overlap, tap
 * targets, cut text and the stated minimum widths. Runs in the page, so it closes over nothing.
 */
function measureInPage(input: Measured): string[] {
  // The page runs this function from its source alone: nothing from the module comes along.
  const MAX_PER_CHECK = 8;
  const PHONE_WIDTH = 768;
  const TAP_TARGET = 40;
  const failures: string[] = [];
  const W = window.innerWidth;
  const surface = input.surface as HTMLElement;
  const layers = input.layers as HTMLElement[];
  const exempt = new Set<Element>([...input.allowScroll, ...input.allowEllipsis]);

  const describe = (el: Element): string => {
    const testid = el.getAttribute('data-testid');
    const label = el.getAttribute('aria-label')?.slice(0, 48);
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 48);
    return [
      el.tagName.toLowerCase(),
      testid ? `[${testid}]` : '',
      label ? `"${label}"` : '',
      !testid && !label && text ? `"${text}"` : '',
    ]
      .filter(Boolean)
      .join(' ');
  };

  /** Laid out and painted: not display:none, hidden, transparent or clipped to nothing. */
  const shown = (el: HTMLElement): boolean => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') {
      return false;
    }
    // The sr-only pattern: a 1px box clipped to nothing, read by screen readers only.
    if (
      /^rect\(0(?:px)? 0(?:px)? 0(?:px)? 0(?:px)?\)$/.test(cs.clip) ||
      cs.clipPath === 'inset(50%)'
    ) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  /**
   * The element's box, cut back to what the surface and the ancestors below it let show. An
   * ancestor above the surface that hides overflow is the page clipping a surface too wide for
   * it, which is the failure this check exists to name, so it does not count.
   */
  const shownBox = (el: HTMLElement): Box | null => {
    const r = el.getBoundingClientRect();
    let left = r.left;
    let right = r.right;
    for (let a = el === surface ? null : el.parentElement; a; a = a.parentElement) {
      const ox = getComputedStyle(a).overflowX;
      if (ox === 'hidden' || ox === 'clip' || ox === 'auto' || ox === 'scroll') {
        const ar = a.getBoundingClientRect();
        const edge = ar.left + a.clientLeft;
        left = Math.max(left, edge);
        right = Math.min(right, edge + a.clientWidth);
      }
      if (a === surface) {
        break;
      }
    }
    if (right - left <= 0.5) {
      return null;
    }
    return { left, right, top: r.top, bottom: r.bottom, width: right - left, height: r.height };
  };

  const add = (what: string, lines: string[]) => {
    if (lines.length > MAX_PER_CHECK) {
      failures.push(`${what}: ${lines.length} elements, first ${MAX_PER_CHECK}:`);
      failures.push(...lines.slice(0, MAX_PER_CHECK).map((l) => `    ${l}`));
    } else if (lines.length > 0) {
      failures.push(`${what}: ${lines.length} element(s):`);
      failures.push(...lines.map((l) => `    ${l}`));
    }
  };

  const all = [surface, ...Array.from(surface.querySelectorAll<HTMLElement>('*'))].filter(
    (el): el is HTMLElement => el instanceof HTMLElement,
  );

  // 1. The page does not scroll sideways.
  const se = document.scrollingElement ?? document.documentElement;
  if (se.scrollWidth > W + 1) {
    failures.push(
      `page scrolls sideways: scrollWidth ${se.scrollWidth} > innerWidth ${W} (+${se.scrollWidth - W}px)`,
    );
  }

  // 2. The surface and every shown descendant stay inside the viewport horizontally.
  add(
    'outside the viewport',
    all.flatMap((el) => {
      if (!shown(el)) {
        return [];
      }
      const box = shownBox(el);
      if (!box || (box.left >= -1 && box.right <= W + 1)) {
        return [];
      }
      const beyond = Math.round(Math.max(-box.left, box.right - W));
      return [
        `${describe(el)} spans ${Math.round(box.left)}..${Math.round(box.right)} of ${W} (+${beyond}px beyond)`,
      ];
    }),
  );

  // 3. The fixed and sticky layers do not cover one another.
  const layerBoxes = layers.flatMap((el) => {
    if (!shown(el)) {
      return [];
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? [{ el, r }] : [];
  });
  const overlaps: string[] = [];
  for (let i = 0; i < layerBoxes.length; i++) {
    for (let j = i + 1; j < layerBoxes.length; j++) {
      const a = layerBoxes[i];
      const b = layerBoxes[j];
      const across = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const down = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (across > 1 && down > 1) {
        overlaps.push(
          `${describe(a.el)} covers ${describe(b.el)} by ${Math.round(across)}x${Math.round(down)}px`,
        );
      }
    }
  }
  add('layers overlap', overlaps);

  /* A link inside running text is exempt from the size rule (WCAG 2.5.8): an inline anchor
     whose block also holds words of its own. */
  const inlineLink = (el: HTMLElement) => {
    if (el.tagName !== 'A' || getComputedStyle(el).display !== 'inline') {
      return false;
    }
    const block = el.parentElement;
    if (!block) {
      return false;
    }
    const own = (block.textContent ?? '').replace(el.textContent ?? '', '').trim();
    return own.length > 0;
  };

  // 4. Tap targets on a phone.
  if (W < PHONE_WIDTH) {
    add(
      `tap targets under ${TAP_TARGET}x${TAP_TARGET}`,
      all.flatMap((el) => {
        if (
          !el.matches('button, a[href], [role="button"], input:not([type="hidden"])') ||
          !shown(el)
        ) {
          return [];
        }
        if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') {
          return [];
        }
        if (inlineLink(el)) {
          return [];
        }
        const box = shownBox(el);
        if (!box || (box.width >= TAP_TARGET && box.height >= TAP_TARGET)) {
          return [];
        }
        const short = `${Math.round(Math.max(0, TAP_TARGET - box.width))}x${Math.round(Math.max(0, TAP_TARGET - box.height))}`;
        return [
          `${describe(el)} is ${Math.round(box.width)}x${Math.round(box.height)} (${short} short)`,
        ];
      }),
    );
  }

  // 5. Text that does not fit is cut somewhere the reader cannot scroll to or see an ellipsis.
  const hasText = (el: HTMLElement) =>
    Array.from(el.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '',
    );
  add(
    'text cut',
    all.flatMap((el) => {
      if (
        !shown(el) ||
        el.isContentEditable ||
        !hasText(el) ||
        el.scrollWidth <= el.clientWidth + 1
      ) {
        return [];
      }
      let reachable = false;
      for (let a: HTMLElement | null = el; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (
          cs.textOverflow === 'ellipsis' ||
          cs.overflowX === 'auto' ||
          cs.overflowX === 'scroll' ||
          exempt.has(a)
        ) {
          reachable = true;
          break;
        }
        if (a === surface) {
          break;
        }
      }
      if (reachable) {
        return [];
      }
      const over = el.scrollWidth - el.clientWidth;
      return [
        `${describe(el)} scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth} (+${over}px, no ellipsis, no sideways scroll)`,
      ];
    }),
  );

  // 6. Elements that must keep a stated minimum width: a squeezed control keeps its box while its
  //    text collapses, and an empty box has nothing to scroll, so no check above can see it.
  add(
    'too narrow',
    input.minWidths.flatMap(({ el, px, what }) => {
      const target = el as HTMLElement;
      if (!shown(target)) {
        return [];
      }
      const width = target.getBoundingClientRect().width;
      if (width >= px - 0.5) {
        return [];
      }
      const testid = target.getAttribute('data-testid');
      return [
        `${what}${testid ? ` [${testid}]` : ''} is ${Math.round(width)}px wide, under ${px}px`,
      ];
    }),
  );

  return failures;
}

/** Put the focus on the element the Tab key reaches just before the surface, or put the Tab key's
 *  starting point back at the top when the surface holds the page's first stop. Sent to the page as
 *  source, so it closes over nothing: the selector lives in its body. */
function focusBefore(surface: El): 'focused' | 'start' | 'none' {
  const el = surface as HTMLElement;
  // A player with its own controls, or a disclosure's summary, is a Tab stop without being a button.
  const focusable =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
    'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), ' +
    '[contenteditable="true"], video[controls], audio[controls], details > summary';
  const shown = (node: Element): node is HTMLElement => {
    if (!(node instanceof HTMLElement) || node.getClientRects().length === 0) {
      return false;
    }
    /** A closed drawer keeps its boxes (visibility: hidden, inert) and the Tab key never stops in
     *  it, so counting them put the walk's start on a stop that cannot take focus at all. */
    return getComputedStyle(node).visibility !== 'hidden' && node.closest('[inert]') == null;
  };
  const stops = Array.from(document.querySelectorAll(focusable)).filter(shown);
  const first = stops.find((stop) => el.contains(stop));
  if (!first) {
    return 'none';
  }
  const before = stops[stops.indexOf(first) - 1];
  if (before) {
    before.focus();
    return 'focused';
  }
  /** The app puts focus in its composer when a chat opens, and Chromium keeps continuing Tab from
   *  wherever focus last was, blurred or not: from a bare blur the next Tab ran past the surface to
   *  the composer. Focusing the document element puts the starting point back at the top, so the
   *  surface's own first stop is the next one Tab reaches. */
  const root = document.documentElement;
  const previous = root.getAttribute('tabindex');
  root.setAttribute('tabindex', '-1');
  root.focus();
  if (previous == null) {
    root.removeAttribute('tabindex');
  } else {
    root.setAttribute('tabindex', previous);
  }
  return 'start';
}

/**
 * The Tab key's first stop inside the surface, and what marks it: an outline, or a box-shadow
 * focus itself put there. A shadow the element wears unfocused does not tell a keyboard user where
 * they are. The walk starts one stop before the surface: with the sidebar open a transcript surface
 * sits past a hundred stops, and counting them from the top of the document measures the sidebar.
 */
async function focusRingFailures(page: Page, surface: ElementHandle<El>): Promise<string[]> {
  const where = await page.evaluate(focusBefore, surface);
  if (where === 'none') {
    return ['focus ring: the surface holds nothing the Tab key stops at'];
  }
  let reached = false;
  for (let press = 1; press <= 3 && !reached; press++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate((s: El) => {
      const el = s as HTMLElement;
      return (
        document.activeElement !== null &&
        (document.activeElement === el || el.contains(document.activeElement))
      );
    }, surface);
  }
  if (!reached) {
    return ['focus ring: the Tab key does not reach the surface from the stop before it'];
  }
  // The same element read focused and unfocused: a ring is a shadow focus adds. A control that
  // transitions its shadow (the image viewer's button does) wears the unfocused one until the
  // transition settles, so each state is read after a beat.
  const focusedEl = await page.evaluateHandle(() => document.activeElement as HTMLElement);
  const read = () =>
    page.evaluate((el: El) => {
      const cs = getComputedStyle(el);
      return {
        testid: el.getAttribute('data-testid') ?? '',
        outline: cs.outlineStyle,
        outlineWidth: parseFloat(cs.outlineWidth) || 0,
        shadow: cs.boxShadow,
      };
    }, focusedEl);
  await page.waitForTimeout(300);
  const focused = await read();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.waitForTimeout(300);
  const unfocused = await read();
  await focusedEl.dispose();
  const name = `${focused.testid ? `[${focused.testid}]` : 'the focused element'}`;
  if (focused.outline !== 'none' && focused.outlineWidth > 0) {
    return [];
  }
  if (focused.shadow !== 'none' && focused.shadow !== unfocused.shadow) {
    return [];
  }
  const shadow =
    focused.shadow === 'none' ? 'no box-shadow' : 'a box-shadow it wears unfocused too';
  return [`focus ring: ${name} has outline-style ${focused.outline} and ${shadow}`];
}

/**
 * The reflow gate for one UI surface: the page stays put sideways, the surface stays inside the
 * viewport, the layers passed in do not cover one another, taps are 40x40 on a phone, no text is
 * cut without an ellipsis or a scroll, every element a caller named keeps its stated width, and
 * the keyboard's first stop in the surface shows a focus ring. Every check runs; the failures
 * name the element and the pixels.
 */
export async function checkReflow(page: Page, opts: ReflowOptions): Promise<void> {
  const { feature, surface } = opts;
  await expect(surface.first(), `${feature}: the surface is on screen`).toBeVisible({
    timeout: 15_000,
  });
  await page.evaluate(() => document.fonts.ready);
  // Entrance transitions move boxes for a few hundred milliseconds.
  await page.waitForTimeout(400);

  const resolve = async (locators: Locator[] = []): Promise<ElementHandle<El>[]> => {
    const handles: ElementHandle<El>[] = [];
    for (const locator of locators) {
      for (const one of await locator.all()) {
        const handle = await one.elementHandle();
        if (handle) {
          handles.push(handle);
        }
      }
    }
    return handles;
  };
  const target = await surface.first().elementHandle();
  if (!target) {
    throw new Error(`${feature}: the surface has no element`);
  }
  const layers = await resolve(opts.layers);
  const allowScroll = await resolve(opts.allowScroll);
  const allowEllipsis = await resolve(opts.allowEllipsis);
  const surfaceWidth = (await target.boundingBox())?.width ?? 0;
  const minWidths: { el: ElementHandle<El>; px: number; what: string }[] = [];
  for (const want of opts.minWidth?.(page, surfaceWidth) ?? []) {
    for (const el of await resolve([want.locator])) {
      minWidths.push({ el, px: want.px, what: want.what });
    }
  }

  const failures = await page.evaluate(measureInPage, {
    surface: target,
    layers,
    allowScroll,
    allowEllipsis,
    minWidths,
  });
  if (opts.focus !== false) {
    failures.push(...(await focusRingFailures(page, target)));
  }
  if (failures.length > 0) {
    const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
    throw new Error(
      `${feature}: ${failures.filter((l) => !l.startsWith('    ')).length} reflow check(s) failed at ${width}x${height}:\n` +
        failures.join('\n'),
    );
  }
}

/** Runs in the page: each card button another part of its own card draws over, by name. */
function coveredCardButtons(): string[] {
  const failures: string[] = [];
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight && r.right > 0;
  };
  const name = (el: Element) =>
    el.getAttribute('data-testid') ?? el.textContent?.trim().slice(0, 30) ?? el.tagName;
  /** The part of an element its clipping ancestors and the viewport leave visible. */
  const visibleBox = (el: Element) => {
    const r = el.getBoundingClientRect();
    let [l, t, rr, b] = [r.left, r.top, r.right, r.bottom];
    for (let a = el.parentElement; a != null && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const ar = a.getBoundingClientRect();
        [l, t, rr, b] = [
          Math.max(l, ar.left),
          Math.max(t, ar.top),
          Math.min(rr, ar.right),
          Math.min(b, ar.bottom),
        ];
      }
    }
    [l, t, rr, b] = [
      Math.max(l, 0),
      Math.max(t, 0),
      Math.min(rr, innerWidth),
      Math.min(b, innerHeight),
    ];
    return { l, t, w: rr - l, h: b - t };
  };
  const cards = [...document.querySelectorAll('[data-testid="card-dock"], [data-testid="card"]')];
  for (const card of cards.filter((c) => !cards.some((o) => o !== c && o.contains(c)))) {
    for (const button of card.querySelectorAll('button')) {
      const box = shown(button) ? visibleBox(button) : null;
      if (box == null || box.w < 6 || box.h < 6) {
        continue;
      }
      let hit: Element | null = null;
      for (const fx of [0.15, 0.5, 0.85]) {
        for (const fy of [0.15, 0.5, 0.85]) {
          const at = document.elementFromPoint(box.l + box.w * fx, box.t + box.h * fy);
          if (at != null && !button.contains(at) && !at.contains(button) && card.contains(at)) {
            hit ??= at;
          }
        }
      }
      if (hit != null) {
        failures.push(`card: [${name(button)}] is under [${name(hit)}]`);
      }
    }
  }
  return failures;
}

/** Each control is drawn whole on screen and nothing else takes a press at its centre. */
export async function expectReachable(controls: Locator[]): Promise<void> {
  for (const control of controls) {
    const state = await control.evaluate((el) => {
      const r = el.getBoundingClientRect();
      let [t, b] = [Math.max(r.top, 0), Math.min(r.bottom, innerHeight)];
      for (let a = el.parentElement; a != null && a !== document.body; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowY !== 'visible') {
          const ar = a.getBoundingClientRect();
          [t, b] = [Math.max(t, ar.top), Math.min(b, ar.bottom)];
        }
      }
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        name: el.getAttribute('data-testid') ?? el.tagName,
        shown: Math.round(Math.max(b - t, 0)),
        height: Math.round(r.height),
        onTop: hit != null && el.contains(hit),
      };
    });
    expect(state.shown, `${state.name}: px of its height on screen`).toBe(state.height);
    expect(state.onTop, `${state.name}: takes a press at its centre`).toBe(true);
  }
}

/** One sticky foot at a time: no part of a card draws over one of its own buttons. */
export async function checkCardFeet(page: Page, feature: string): Promise<void> {
  const failures = await page.evaluate(coveredCardButtons);
  if (failures.length > 0) {
    const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
    throw new Error(
      `${feature}: ${failures.length} card button(s) covered at ${width}x${height}:\n` +
        failures.join('\n'),
    );
  }
}

/**
 * A viewport shot of the surface, `<feature>/<state>-<width>x<height>-<theme>.png`, under the
 * test's output path, and under E2E_SHOTS_DIR as well when a run passes one in.
 */
export async function shoot(
  page: Page,
  feature: string,
  state: string,
  testInfo: TestInfo,
): Promise<string> {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  const theme = (await page.evaluate(() => localStorage.getItem('color-theme'))) ?? 'light';
  const name = `${state}-${width}x${height}-${theme}.png`;
  const file = testInfo.outputPath(path.join(feature, name));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await landingSettled(page);
  await page.screenshot({ path: file });
  if (process.env.E2E_SHOTS_DIR) {
    const dir = path.join(process.env.E2E_SHOTS_DIR, feature);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(file, path.join(dir, name));
  }
  return file;
}

/** The attachment rows a tool call made, on screen with every item settled: a picture is drawn
 *  once its bytes land, a clip has its metadata, and an item the route refused is no longer a
 *  picture but its own quiet line. Nothing is fetched until its row is in view, so every item is
 *  scrolled to first. */
export async function settleMediaRows(page: Page): Promise<void> {
  const buckets = page.locator(
    '[data-testid="attachment-images"], [data-testid="attachment-media"]',
  );
  await expect(buckets.first()).toBeVisible({ timeout: 30_000 });
  const items = page.locator(
    '[data-testid="attachment-images"] button[aria-label^="View "], ' +
      '[data-testid="attachment-media"] [data-testid="attachment-video"]',
  );
  for (let i = 0; i < (await items.count()); i++) {
    /* An item the route refused is replaced by its own line while the row is scrolled. */
    await items
      .nth(i)
      .scrollIntoViewIfNeeded()
      .catch(() => undefined);
  }
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const rows = Array.from(
            document.querySelectorAll(
              '[data-testid="attachment-images"], [data-testid="attachment-media"]',
            ),
          );
          if (rows.length === 0) {
            return false;
          }
          return rows.every((row) => {
            const children = Array.from(row.children);
            if (children.length === 0) {
              return false;
            }
            return children.every((child) => {
              if (child.getAttribute('data-testid') === 'attachment-failed') {
                return true;
              }
              const video = child.querySelector('video') as HTMLVideoElement | null;
              if (video != null) {
                return video.readyState >= 1;
              }
              const img = child.querySelector('img') as HTMLImageElement | null;
              return img != null && img.naturalWidth > 0;
            });
          });
        }),
      { timeout: 30_000 },
    )
    .toBe(true);
  /* A picture fades and scales in from 0.98 over 500 ms: a box measured before that ends is short
   * of the size it settles at, so the tap check would read 40 px buttons as 39. */
  await expect
    .poll(() =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll('.attachment-settle')).every(
          (el) => el.getAnimations().length === 0 && getComputedStyle(el).opacity === '1',
        ),
      ),
    )
    .toBe(true);
}

/** Runs in the page: what the reflow pass does not see, as lines naming the element and pixels. */
function alignmentInPage(): string[] {
  const failures: string[] = [];
  const px = (n: number) => Math.round(n);
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight && r.right > 0;
  };

  /* A tool row's time and chevron end where the column ends, unless the message rail is drawn
     over that end. */
  const rail = document.querySelector('nav[data-message-rail]');
  if (rail == null || getComputedStyle(rail).display === 'none') {
    for (const row of document.querySelectorAll('[data-testid="tool-call"]')) {
      const end = row.querySelector('.progress-text-content button > span:last-child');
      if (!shown(row) || end == null || !shown(end)) {
        continue;
      }
      const gap = row.getBoundingClientRect().right - end.getBoundingClientRect().right;
      if (Math.abs(gap) > 4) {
        failures.push(
          `tool row: its end ${px(end.getBoundingClientRect().right)} is ${px(gap)}px short of the column ${px(row.getBoundingClientRect().right)}`,
        );
      }
    }
  }
  return failures;
}

/** Tool rows end at the column while no message rail is drawn over their end. */
export async function checkAlignment(page: Page, feature: string): Promise<void> {
  const failures = await page.evaluate(alignmentInPage);
  if (failures.length > 0) {
    const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
    throw new Error(
      `${feature}: ${failures.length} alignment check(s) failed at ${width}x${height}:\n` +
        failures.join('\n'),
    );
  }
}

/** Watches the composer for a while after a load: every frame's chips and chip row are whole. */
export async function chipFramesClipped(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const seen: string[] = [];
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      let [l, t, rr, b] = [r.left, r.top, r.right, r.bottom];
      for (let a = el.parentElement; a != null && a !== document.body; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          const ar = a.getBoundingClientRect();
          [l, t, rr, b] = [
            Math.max(l, ar.left),
            Math.max(t, ar.top),
            Math.min(rr, ar.right),
            Math.min(b, ar.bottom),
          ];
        }
      }
      return { w: Math.min(rr, innerWidth) - l, h: b - t, rw: r.width, rh: r.height };
    };
    const until = performance.now() + 15_000;
    let first = 0;
    while (performance.now() < until && (first === 0 || performance.now() - first < 2_000)) {
      await new Promise((done) => requestAnimationFrame(done));
      const chips = document.querySelectorAll(
        '[data-composer-bar] [role="list"]:not([aria-hidden="true"]) [role="listitem"]',
      );
      if (chips.length === 0) {
        continue;
      }
      first ||= performance.now();
      /* The row above the buttons moves only around a recording: a frame of it in motion is a row
         half open, whether its chips are arriving or leaving. */
      const row = document.querySelector('[data-composer-bar]')?.firstElementChild;
      if (row != null && row.getAnimations().some((a) => a.playState === 'running')) {
        seen.push(`chip row: moving, ${Math.round(row.getBoundingClientRect().height)}px open`);
      }
      for (const chip of chips) {
        const v = visible(chip);
        if (v.rw > 0 && v.rh > 0 && (v.w < v.rw - 1 || v.h < v.rh - 1)) {
          seen.push(
            `${chip.getAttribute('aria-label')}: ${Math.round(v.w)}x${Math.round(v.h)} of ${Math.round(v.rw)}x${Math.round(v.rh)}`,
          );
        }
      }
    }
    return seen;
  });
}
