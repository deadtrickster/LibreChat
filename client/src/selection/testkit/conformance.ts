/* eslint-disable jest/no-export -- one shared suite, run from each Selectable type's own test */
/**
 * The conformance suite every Selectable runs: its elements are addressable, a click on an
 * element's drawing hits that element, describe agrees with elements, and reanchor keeps what
 * survives an edit and marks what does not as stale. A type passes one case per fixture.
 */
import { refKey } from 'librechat-data-provider';
import type { SelectionElement } from 'librechat-data-provider';
import type { Selectable, SelectableDoc } from '../contract';

export interface ConformanceCase<D extends SelectableDoc> {
  name: string;
  doc: () => D;
  /** The drawn node for an element, when the type is hit-tested; null for list-only content. */
  drawnNode?: (doc: D, element: SelectionElement) => Element | null;
  /** The same content with one element removed, and that element's path. Content whose only
   *  element is the whole of it (a proposal's span) has nothing to remove. */
  without?: () => { doc: D; path: string };
  /** A click anywhere lands on the whole content, so empty space hits too. */
  hitsAnywhere?: boolean;
  /** What `describe(..., 'source')` adds: source lines, or a picture (an image region's crop). */
  source?: 'excerpt' | 'crop';
}

export function runSelectableConformance<D extends SelectableDoc>(
  type: Selectable<D>,
  cases: ConformanceCase<D>[],
) {
  describe(`Selectable conformance: ${type.type}`, () => {
    describe.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
      it('lists elements with unique paths, shared kinds and labels', () => {
        const doc = c.doc();
        const elements = type.elements(doc);
        expect(elements.length).toBeGreaterThan(0);
        const keys = elements.map((element) => refKey(element.ref));
        expect(new Set(keys).size).toBe(keys.length);
        for (const element of elements) {
          expect(['node', 'edge', 'label', 'region', 'span', 'cell']).toContain(element.kind);
          expect(element.ref.type).toBe(type.type);
          expect(element.ref.version).toBe(doc.version);
          expect(element.label.length).toBeGreaterThan(0);
        }
      });

      it('hit-tests each drawn element back to itself, and empty space to nothing', () => {
        const doc = c.doc();
        const drawn = type.elements(doc).flatMap((element) => {
          const node = c.drawnNode?.(doc, element) ?? null;
          return node ? [[element.ref.path, node.firstElementChild ?? node] as const] : [];
        });
        const hits = drawn.map(([, target]) => type.hitTest(doc, { target })?.path);
        expect(hits).toEqual(drawn.map(([path]) => path));
        expect(c.drawnNode == null || drawn.length > 0).toBe(true);
        const empty = type.hitTest(doc, { target: null });
        expect(empty == null ? 'none' : 'whole').toBe(c.hitsAnywhere ? 'whole' : 'none');
      });

      it('describes each element as elements() names it', () => {
        const doc = c.doc();
        for (const element of type.elements(doc)) {
          const described = type.describe(doc, element.ref, 'ids');
          expect(described.kind).toBe(element.kind);
          expect(described.label).toBe(element.label);
          expect(described.excerpt).toBeUndefined();
          expect(described.crop).toBeUndefined();
        }
        const first = type.elements(doc)[0];
        const source = type.describe(doc, first.ref, 'source');
        const crop = source.crop;
        const shown =
          c.source === 'crop'
            ? !!crop && crop.w > 0 && crop.rgba.length === crop.w * crop.h * 4
            : (source.excerpt?.length ?? 0) > 0;
        expect(shown).toBe(true);
        expect(type.heading(doc).name.length).toBeGreaterThan(0);
      });

      it('reanchors survivors onto a new version and marks a removed element stale', () => {
        const doc = c.doc();
        const { doc: next, path } = c.without?.() ?? { doc, path: null };
        const bumped = { ...next, version: doc.version + 1 };
        const moved = type.elements(doc).map((element) => ({
          path: element.ref.path,
          to: type.reanchor(element.ref, doc, bumped),
        }));
        expect(path == null ? 'stale' : moved.find((one) => one.path === path)?.to).toBe('stale');
        const kept = moved.flatMap((one) => (one.to === 'stale' ? [] : [one.to.version]));
        expect(kept.length).toBeGreaterThan(0);
        expect(kept.every((version) => version === doc.version + 1)).toBe(true);
      });
    });
  });
}
