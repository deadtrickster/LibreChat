import { createStorageAtom } from './jotai-utils';

/**
 * Releases a live reply's text at a steady pace from a short buffer, so a server stall does not
 * freeze it. Display only: what arrived is always kept, and the end of a turn shows it all.
 */
export const steadyStreamingAtom = createStorageAtom<boolean>('steadyStreaming', true);
