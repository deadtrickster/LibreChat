/**
 * SVG fences as a Selectable: every drawable element by its own id or its position
 * (`node/<id>`, `label/<id>` for text). The page's DOMParser reads the source; the server reads
 * the same source with jsdom, so both sides name the same elements.
 */
import {
  SVG_OPS,
  SVG_SELECTION_TYPE,
  describeSvgElement,
  messagePartText,
  reanchorSvgPath,
  svgElements,
  svgFence,
  svgHeading,
  svgVersionsOf,
} from 'librechat-data-provider';
import type { DescribedElement, ElementRef, SvgParser } from 'librechat-data-provider';
import type { DescribeDetail, HitPoint, Selectable, SelectableDoc, SelectionOp } from '../contract';
import type { DocLoader } from '../registry';

export const SVG_SEL_PATH_ATTR = 'data-sel-path';

export interface SvgDoc extends SelectableDoc {
  type: 'svg';
  container: { message: string; part: number; block: number };
  /** The version's source. */
  source: string;
}

export const pageSvgParser: SvgParser = {
  parse: (source) => new DOMParser().parseFromString(source, 'image/svg+xml'),
  serialize: (node) => new XMLSerializer().serializeToString(node),
};

export function makeSvgDoc(
  container: SvgDoc['container'],
  source: string,
  version: number,
): SvgDoc {
  return { type: SVG_SELECTION_TYPE, container, source, version };
}

/** The source with each drawable marked by its path, for clicking and outlining. */
export function annotateSvg(source: string): string {
  const doc = pageSvgParser.parse(source);
  for (const one of svgElements(doc)) {
    one.element.setAttribute(SVG_SEL_PATH_ATTR, one.path);
  }
  return pageSvgParser.serialize(doc);
}

const refOf = (doc: SvgDoc, path: string): ElementRef => ({
  type: SVG_SELECTION_TYPE,
  container: doc.container,
  version: doc.version,
  path,
});

export const svgSelectable: Selectable<SvgDoc> & DocLoader<SvgDoc> = {
  type: SVG_SELECTION_TYPE,
  ops: [...SVG_OPS] as SelectionOp[],

  elements(doc) {
    return svgElements(pageSvgParser.parse(doc.source)).map((one) => ({
      ref: refOf(doc, one.path),
      kind: one.kind,
      label: one.label,
      props: {},
    }));
  },

  hitTest(doc, point: HitPoint) {
    const path = point.target?.closest?.(`[${SVG_SEL_PATH_ATTR}]`)?.getAttribute(SVG_SEL_PATH_ATTR);
    return path ? refOf(doc, path) : null;
  },

  describe(doc, target, detail: DescribeDetail): DescribedElement {
    const found = describeSvgElement(doc.source, target.path, pageSvgParser);
    return {
      ref: target,
      kind: found?.kind ?? 'node',
      label: found?.label ?? target.path.split('/').slice(1).join('/'),
      ...(detail === 'source' && found ? { excerpt: found.excerpt } : {}),
    };
  },

  heading(doc) {
    return svgHeading(doc.source, pageSvgParser);
  },

  reanchor(target, _oldDoc, newDoc) {
    return reanchorSvgPath(newDoc.source, target.path, pageSvgParser)
      ? { ...target, version: newDoc.version }
      : 'stale';
  },

  fromMessages(container, messages) {
    if (!('message' in container)) {
      return null;
    }
    const message = messages.find((one) => one.messageId === container.message);
    const block = container.block ?? 0;
    const v1 = message ? svgFence(messagePartText(message, container.part), block) : null;
    if (v1 == null || !message) {
      return null;
    }
    const versions = svgVersionsOf(message.metadata, container.part, block);
    const latest = versions[versions.length - 1]?.text ?? v1;
    return makeSvgDoc(
      { message: container.message, part: container.part, block },
      latest,
      versions.length + 1,
    );
  },
};
