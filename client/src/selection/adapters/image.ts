/**
 * Images as a Selectable. An element is a region (`region/<mask sha>`) the person drew with the
 * rect, lasso, wand or a tap. A region keeps its mask across versions, because an edit's output
 * is pixel-registered with its parent; a version of another size makes it stale.
 */
import {
  IMAGE_SELECTION_TYPE,
  parseOutline,
  regionDetail,
  regionLabel,
  regionSha,
} from 'librechat-data-provider';
import type {
  DescribedElement,
  ElementRef,
  SelectionContainer,
  SelectionElement,
  TMessage,
} from 'librechat-data-provider';
import type { DescribeDetail, HitPoint, Selectable, SelectableDoc } from '../contract';
import type { DocLoader } from '../registry';
import { cachedRegion, regionFromEntry } from '../image/region';
import type { Region } from '../image/region';
import { cropRegion } from '../image/mask';

/** The attribute a drawn region outline carries its element path in. */
export const IMAGE_SEL_PATH_ATTR = 'data-sel-path';

export interface ImageDoc extends SelectableDoc {
  type: 'image';
  container: { artifact: string };
  name: string;
  w: number;
  h: number;
  /** What the version shows, as an address the page can load. */
  src: string;
  /** The version's pixels once decoded: the wand, colours and crops need them. */
  rgba: Uint8ClampedArray | null;
  /** The regions selected on this picture, with their masks. */
  regions: Region[];
}

export function makeImageDoc(
  doc: Omit<ImageDoc, 'type' | 'regions' | 'rgba'> & {
    regions?: Region[];
    rgba?: Uint8ClampedArray | null;
  },
): ImageDoc {
  return { regions: [], rgba: null, ...doc, type: 'image' };
}

/** A picture's name for chips: its file name without the extension. */
export function imageName(alt: string): string {
  const base = alt.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  /* A generated picture is often named by an id: that names nothing a person would say. */
  if (!base || /^[0-9a-f]{8}-?[0-9a-f-]{8,}/i.test(base) || /^img[-_][0-9a-z]+$/i.test(base)) {
    return 'image';
  }
  return base.slice(0, 40);
}

const refOf = (doc: ImageDoc, region: Region): ElementRef => ({
  type: IMAGE_SELECTION_TYPE,
  container: doc.container,
  version: doc.version,
  path: region.path,
  selector: region.selector,
});

function regionOf(doc: ImageDoc, ref: ElementRef): Region | null {
  return (
    doc.regions.find((region) => region.path === ref.path) ??
    regionFromEntry({ ref }, doc.w, doc.h, doc.rgba)
  );
}

/** The pixel size a region was drawn on, when its selector or the cache says. */
function drawnSize(ref: ElementRef): [number, number] | null {
  const sha = regionSha(ref.path);
  const known = sha ? cachedRegion(sha) : undefined;
  if (known) {
    return [known.w, known.h];
  }
  const outline = parseOutline(ref.selector);
  return outline && outline.kind !== 'rect' && outline.w ? [outline.w, outline.h] : null;
}

export const imageSelectable: Selectable<ImageDoc> & DocLoader<ImageDoc> = {
  type: IMAGE_SELECTION_TYPE,
  ops: ['replace'],

  elements(doc): SelectionElement[] {
    return doc.regions.map((region) => ({
      ref: refOf(doc, region),
      kind: 'region',
      label: regionLabel(region.areaPct),
      props: {
        position: [region.bbox[0], region.bbox[1]],
        size: [region.bbox[2], region.bbox[3]],
        ...(region.colours[0] ? { colour: region.colours[0] } : {}),
      },
    }));
  },

  hitTest(doc, point: HitPoint) {
    const path = point.target
      ?.closest?.(`[${IMAGE_SEL_PATH_ATTR}]`)
      ?.getAttribute(IMAGE_SEL_PATH_ATTR);
    const drawn = path ? doc.regions.find((region) => region.path === path) : undefined;
    if (drawn) {
      return refOf(doc, drawn);
    }
    if (point.x == null || point.y == null) {
      return null;
    }
    const x = Math.floor(point.x);
    const y = Math.floor(point.y);
    if (x < 0 || y < 0 || x >= doc.w || y >= doc.h) {
      return null;
    }
    const hit = doc.regions.find((region) => region.mask.data[y * region.w + x] === 1);
    return hit ? refOf(doc, hit) : null;
  },

  describe(doc, ref, detail: DescribeDetail): DescribedElement {
    const region = regionOf(doc, ref);
    if (!region) {
      return { ref, kind: 'region', label: 'region' };
    }
    const crop =
      detail === 'source' && doc.rgba ? cropRegion(doc.rgba, region.mask, region.bbox) : null;
    return {
      ref,
      kind: 'region',
      label: regionLabel(region.areaPct),
      detail: regionDetail(region),
      ...(crop ? { crop: { w: crop.w, h: crop.h, rgba: crop.rgba } } : {}),
    };
  },

  heading(doc) {
    return { name: doc.name, title: `image "${doc.name}" (${doc.w}x${doc.h})` };
  },

  reanchor(ref, _oldDoc, newDoc) {
    const size = drawnSize(ref);
    if (size && (size[0] !== newDoc.w || size[1] !== newDoc.h)) {
      return 'stale';
    }
    return { ...ref, version: newDoc.version };
  },

  fromMessages(container: SelectionContainer, messages: TMessage[]) {
    if (!('artifact' in container) || !container.artifact.startsWith('image:')) {
      return null;
    }
    const id = container.artifact.slice('image:'.length);
    for (const message of messages) {
      const files = [
        ...((message.files ?? []) as { file_id?: string }[]),
        ...(((message as { attachments?: unknown[] }).attachments ?? []) as { file_id?: string }[]),
      ] as {
        file_id?: string;
        filepath?: string;
        filename?: string;
        width?: number;
        height?: number;
      }[];
      const file = files.find((one) => one?.file_id === id);
      if (file?.width && file.height) {
        return makeImageDoc({
          container,
          version: 1,
          name: imageName(file.filename ?? 'image'),
          w: file.width,
          h: file.height,
          src: file.filepath ?? '',
        });
      }
    }
    return null;
  },
};
