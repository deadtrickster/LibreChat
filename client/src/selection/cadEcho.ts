/**
 * What a landed CAD edit changed, per model, for the card on screen to outline and to offer
 * `also changed` with Undo beside the version strip. Written by `SelectionEditEcho` from the
 * `selection_edit` tool result, read by `CadCard`.
 */
import { atom } from 'jotai';
import { atomFamily } from 'jotai/utils';

export interface CadEditEcho {
  /** The version the edit produced. */
  version: number;
  /** The version the edit started from (Undo reverts to it). */
  from: number;
  /** Paths of the faces changed outside the selection. */
  changed: string[];
  /** Labels of the content the edit reached outside the selection. */
  also: string[];
  /** The server's asked-versus-measured note when the op's postcondition failed. */
  opNotMet: { op?: string; asked?: unknown; measured?: unknown; message?: string } | null;
}

export const cadEchoFamily = atomFamily((_modelId: string) => atom<CadEditEcho | null>(null));
