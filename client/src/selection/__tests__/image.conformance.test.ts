/**
 * Images against the Selectable contract (S4, S5, S8), and what a region is described and sent
 * as: its box, share and colours, a crop the model can see, and the mask kept across an edit.
 */
import {
  buildSelectionBlock,
  regionPath,
  xywhSelector,
  outlineSelector,
  circleSelector,
} from 'librechat-data-provider';
import { imageSelectable, imageName, makeImageDoc, IMAGE_SEL_PATH_ATTR } from '../adapters/image';
import type { ImageDoc } from '../adapters/image';
import {
  circleMask,
  polygonMask,
  rectMask,
  maskOutline,
  maskBox,
  maskArea,
  dominantColours,
} from '../image/mask';
import type { Mask } from '../image/mask';
import type { Region } from '../image/region';
import { regionFromEntry } from '../image/region';
import { runSelectableConformance } from '../testkit/conformance';
import { CAR, fakeSha, STREET, streetPixels, TREE } from '../testkit/imageFixtures';

const container = { artifact: 'image:file-street' };
const { w, h } = STREET;

function selectorOf(how: Region['how'], bbox: [number, number, number, number], mask: Mask) {
  if (how === 'rect') {
    return xywhSelector(bbox);
  }
  if (how === 'tap') {
    return circleSelector(bbox[0] + bbox[2] / 2, bbox[1] + bbox[3] / 2, bbox[2] / 2, w, h);
  }
  return outlineSelector(maskOutline(mask), w, h);
}

function region(seed: string, mask: Mask, how: Region['how'], rgba: Uint8ClampedArray): Region {
  const sha = fakeSha(seed);
  const bbox = maskBox(mask)!;
  const selector = selectorOf(how, bbox, mask);
  return {
    sha,
    path: regionPath(sha),
    w,
    h,
    bbox,
    areaPct: Math.round(maskArea(mask) * 100) / 100,
    colours: dominantColours(rgba, mask),
    how,
    selector,
    mask,
  };
}

function streetDoc(): ImageDoc {
  const rgba = streetPixels();
  const lasso = polygonMask(w, h, [
    [CAR[0] - 3, CAR[1] - 3],
    [CAR[0] + CAR[2] + 3, CAR[1] - 3],
    [CAR[0] + CAR[2] + 3, CAR[1] + CAR[3] + 3],
    [CAR[0] - 3, CAR[1] + CAR[3] + 3],
  ]);
  return makeImageDoc({
    container,
    version: 1,
    name: imageName('street.png'),
    w,
    h,
    src: '/images/u/street.png',
    rgba,
    regions: [
      region('a', lasso, 'lasso', rgba),
      region('b', rectMask(w, h, TREE), 'rect', rgba),
      region('c', circleMask(w, h, 150, 20, 10), 'tap', rgba),
    ],
  });
}

/** The outlines as the inline picture draws them, each carrying its path. */
function drawn(doc: ImageDoc): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const one of doc.regions) {
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    shape.setAttribute(IMAGE_SEL_PATH_ATTR, one.path);
    svg.appendChild(shape);
  }
  return svg;
}

runSelectableConformance(imageSelectable, [
  {
    name: 'street with three regions',
    doc: streetDoc,
    source: 'crop',
    drawnNode: (doc, element) => {
      const svg = drawn(doc);
      return svg.querySelector(`[${IMAGE_SEL_PATH_ATTR}="${element.ref.path}"]`);
    },
  },
]);

describe('image regions', () => {
  it('hit-tests a point by the region masks, and empty space to nothing', () => {
    const doc = streetDoc();
    expect(imageSelectable.hitTest(doc, { target: null, x: CAR[0] + 5, y: CAR[1] + 5 })?.path).toBe(
      regionPath(fakeSha('a')),
    );
    expect(
      imageSelectable.hitTest(doc, { target: null, x: TREE[0] + 1, y: TREE[1] + 1 })?.path,
    ).toBe(regionPath(fakeSha('b')));
    expect(imageSelectable.hitTest(doc, { target: null, x: 190, y: 110 })).toBeNull();
    expect(imageSelectable.hitTest(doc, { target: null, x: -5, y: 3 })).toBeNull();
  });

  it('describes a region by box, share and colours, with a small crop for the model', () => {
    const doc = streetDoc();
    const [car] = imageSelectable.elements(doc);
    expect(car.label).toBe('region 5%');
    expect(car.props).toEqual({ position: [57, 67], size: [46, 26], colour: '#d21e1e' });
    const ids = imageSelectable.describe(doc, car.ref, 'ids');
    expect(ids.detail).toMatch(
      /^\(lasso, xywh=pixel:57,67,46,26, 5\.\d% of 200x120, colours #d21e1e/,
    );
    expect(ids.crop).toBeUndefined();
    const full = imageSelectable.describe(doc, car.ref, 'source');
    expect(full.excerpt).toBeUndefined();
    expect(full.crop?.w).toBeGreaterThan(40);
    expect(Math.max(full.crop!.w, full.crop!.h)).toBeLessThanOrEqual(256);
    expect(imageSelectable.heading(doc)).toEqual({
      name: 'street',
      title: 'image "street" (200x120)',
    });
  });

  it('goes into the block as one line per region under the picture', () => {
    const doc = streetDoc();
    const elements = imageSelectable.elements(doc).slice(0, 2);
    const block = buildSelectionBlock([
      {
        ...imageSelectable.heading(doc),
        version: 1,
        elements: elements.map((one) => imageSelectable.describe(doc, one.ref, 'source')),
      },
    ]);
    expect(block).toContain('selected: 2 regions in image "street" (200x120) v1');
    expect(block).toContain(
      `- ${regionPath(fakeSha('a'))} "region 5%" (lasso, xywh=pixel:57,67,46,26`,
    );
    expect(block).toContain(
      `- ${regionPath(fakeSha('b'))} "region 5%" (rect, xywh=pixel:10,30,30,40`,
    );
    expect(block).not.toContain('source:');
  });

  it('keeps a region on an edited version of the same size, and drops it on another size', () => {
    const doc = streetDoc();
    const [car] = imageSelectable.elements(doc);
    const v2 = { ...doc, version: 2, rgba: null, regions: [] };
    expect(imageSelectable.reanchor(car.ref, doc, v2)).toEqual({ ...car.ref, version: 2 });
    /* After a reload the region is known by its selector alone, and still survives. */
    expect(imageSelectable.reanchor(car.ref, null, v2)).toEqual({ ...car.ref, version: 2 });
    const resized = { ...v2, w: 400, h: 240 };
    expect(imageSelectable.reanchor(car.ref, doc, resized)).toBe('stale');
  });

  it('describes a region known only by its stored selector', () => {
    const doc = streetDoc();
    const ref = {
      type: 'image',
      container,
      version: 1,
      path: regionPath(fakeSha('d')),
      selector: xywhSelector(CAR),
    };
    const described = imageSelectable.describe({ ...doc, regions: [] }, ref, 'source');
    expect(described.label).toBe('region 3%');
    expect(described.detail).toContain('xywh=pixel:60,70,40,20');
    expect(described.detail).toContain('#d21e1e');
    expect(regionFromEntry({ ref }, w, h, null)?.bbox).toEqual(CAR);
  });

  it('names a picture by its file name, not by a generated id', () => {
    expect(imageName('street.png')).toBe('street');
    expect(imageName('9422e322-8f3d-47bd-bc7a-c23090885125-gen.png')).toBe('image');
    expect(imageName('img-d18879b1.jpg')).toBe('image');
    expect(imageName('')).toBe('image');
  });

  it('loads a picture from the messages it came in by its file id', () => {
    const messages = [
      {
        messageId: 'm1',
        files: [
          {
            file_id: 'file-street',
            filepath: '/images/u/street.png',
            filename: 'street.png',
            width: w,
            height: h,
          },
        ],
      },
    ] as never;
    const doc = imageSelectable.fromMessages?.(container, messages);
    expect(doc).toMatchObject({ type: 'image', name: 'street', w, h, src: '/images/u/street.png' });
    expect(imageSelectable.fromMessages?.({ artifact: 'image:other' }, messages)).toBeNull();
  });
});
