/**
 * CAD as a Selectable. The doc is one cad-mcp version: its topology comes from cad-mcp, its
 * picks come out of the card's iframe as paths, and its edits are the server's `cad_edit` calls.
 */
import { CAD_OPS, cadDescribe, cadElements, cadIndex, cadRef } from 'librechat-data-provider';
import type {
  CadEntity,
  CadTopology,
  DescribedElement,
  ElementRef,
  SelectionContainer,
  SelectionElement,
} from 'librechat-data-provider';
import type { DescribeDetail, HitPoint, Selectable, SelectableDoc } from '../contract';
import type { DocLoader } from '../registry';

export interface CadDoc extends SelectableDoc {
  type: 'cad';
  container: { cad: string };
  modelId: string;
  version: number;
  topology: CadTopology;
}

/** The attribute a row of the card's lists carries its element path in. */
export const CAD_SEL_PATH_ATTR = 'data-sel-path';

export const cadPathOf = (ref: ElementRef): string => ref.path;

export function makeCadDoc(modelId: string, version: number, topology: CadTopology): CadDoc {
  return {
    type: 'cad',
    container: { cad: modelId },
    modelId,
    version,
    topology,
  };
}

/** The body key of a cad path: `body/bracket/face/7` -> `bracket`. */
export function cadBodyKey(path: string): string {
  const parts = path.split('/');
  return parts[0] === 'body' && parts[1] ? parts[1] : '';
}

const entityAt = (topology: CadTopology, path: string): CadEntity | undefined =>
  cadIndex(topology).get(path);

export const cadSelectable: Selectable<CadDoc> & DocLoader<CadDoc> = {
  type: 'cad',
  ops: [...CAD_OPS],

  elements(doc): SelectionElement[] {
    return cadElements(doc.topology, doc.modelId, doc.version);
  },

  hitTest(doc, point: HitPoint) {
    const path = point.target?.closest?.(`[${CAD_SEL_PATH_ATTR}]`)?.getAttribute(CAD_SEL_PATH_ATTR);
    if (!path || !entityAt(doc.topology, path)) {
      return null;
    }
    return cadRef(doc.modelId, doc.version, path);
  },

  describe(doc, target, detail: DescribeDetail): DescribedElement {
    return cadDescribe(
      doc.topology,
      { ...target, container: doc.container, version: doc.version },
      detail,
    );
  },

  heading(doc) {
    const keys = (doc.topology.bodies ?? []).map((body) => body.key).filter(Boolean);
    const name = keys[0] ?? doc.modelId;
    return { name, title: `cad "${name}" (${doc.topology.engine || 'cad'})` };
  },

  reanchor(target, _oldDoc, newDoc) {
    const entity = entityAt(newDoc.topology, target.path);
    return entity ? { ...target, container: newDoc.container, version: newDoc.version } : 'stale';
  },

  /** A cad model's topology is fetched by the card; without it the server still describes it. */
  fromMessages(_container: SelectionContainer) {
    return null;
  },
};
