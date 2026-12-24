import { createContext, useContext } from 'react';
import type { Context } from 'react';

/** What a host reads a part's `payloadRef` to: the whole of the call the preview was cut from. */
export type ToolPayloadFull = {
  /** The call's arguments as the whole store has them: the object, or the raw text. */
  args?: string | Record<string, unknown>;
  /** The call's whole output. */
  output?: string;
  /** Bytes of the whole output, when the answer knows them better than the preview did. */
  bytes?: number;
  /** False when the store kept only the preview: what answered is all there is. */
  full?: boolean;
};

/** Reads the whole payload a part's `payloadRef` names. */
export type ToolPayloadLoader = (payloadRef: string) => Promise<ToolPayloadFull>;

/**
 * How a host reads a part's whole payload back. The panel asks for nothing until the reader presses
 * its control: a preview costs one bounded read in the conversation load, and the whole costs one
 * more only when it is wanted. `null` where the host has no way to read one.
 */
export const ToolPayloadLoaderContext: Context<ToolPayloadLoader | null> =
  createContext<ToolPayloadLoader | null>(null);

export function useToolPayloadLoader(): ToolPayloadLoader | null {
  return useContext(ToolPayloadLoaderContext);
}
