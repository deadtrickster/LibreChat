/**
 * draw.io against the Selectable contract (S3): on a page the vendored viewer drew, with every
 * drawn cell tagged by the frame's selection script.
 */
import { CELL_ID_ATTR, drawioSelectable, makeDrawioDoc } from '../adapters/drawio';
import type { DrawioDoc } from '../adapters/drawio';
import { runSelectableConformance } from '../testkit/conformance';
import { drawioFixture } from '../testkit/fixtures';

const container = { message: 'msg-1', part: 0, block: 0 };
const drawn = new WeakMap<DrawioDoc, Element>();

const docOf = (xml: string): DrawioDoc => {
  const doc = makeDrawioDoc(container, xml);
  drawn.set(doc, drawioFixture('architecture').svg);
  return doc;
};

/** The page with one cell's element taken out. */
const without = (id: string) => () => {
  const { xml } = drawioFixture('architecture');
  const parsed = new DOMParser().parseFromString(xml, 'application/xml');
  const cell = parsed.querySelector(`[id="${id}"]`);
  cell?.parentNode?.removeChild(cell);
  return {
    doc: makeDrawioDoc(container, new XMLSerializer().serializeToString(parsed)),
    path: `cell/${id}`,
  };
};

runSelectableConformance(drawioSelectable, [
  {
    name: 'architecture (mxfile)',
    doc: () => docOf(drawioFixture('architecture').xml),
    drawnNode: (doc, element) =>
      drawn.get(doc)?.querySelector(`[${CELL_ID_ATTR}="${element.ref.path.slice(5)}"]`) ?? null,
    without: without('pg'),
  },
  {
    name: 'architecture (bare mxGraphModel, wrapped cell removed)',
    doc: () => {
      const { xml } = drawioFixture('architecture');
      return docOf(/<mxGraphModel[\s\S]*<\/mxGraphModel>/.exec(xml)![0]);
    },
    drawnNode: (doc, element) =>
      drawn.get(doc)?.querySelector(`[${CELL_ID_ATTR}="${element.ref.path.slice(5)}"]`) ?? null,
    without: without('redis'),
  },
]);
