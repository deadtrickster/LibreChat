/**
 * The model sees a selected region as pixels: while the selection is attached, each image
 * region's crop is staged in the composer as an ordinary picture, so it goes with the message and
 * stays in the record under it. Detaching takes the crops back out.
 */
import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { IMAGE_SELECTION_TYPE, QueryKeys, refKey, regionSha } from 'librechat-data-provider';
import type { SelectionEntry, TMessage } from 'librechat-data-provider';
import { useChatContext } from '~/Providers/ChatContext';
import { useFileHandling } from '~/hooks/Files';
import { getDoc, getSelectable } from '../registry';
import useDocsVersion from '../useDocsVersion';
import { encodePng } from './png';

export const CROP_FILE_PREFIX = 'selected-region-';

export const isCropFile = (name?: string | null): name is string =>
  !!name?.startsWith(CROP_FILE_PREFIX);

/** A region's crop file: named by its mask, so a re-selection replaces it. */
export const cropFileName = (path: string) =>
  `${CROP_FILE_PREFIX}${(regionSha(path) ?? 'region').slice(0, 12)}.png`;

/** The composer may prefix or suffix an upload's name; the region part is what is compared. */
const cropName = (name: string) => {
  const match = /selected-region-[0-9a-z]+\.png/.exec(name);
  return match ? match[0] : name;
};

export default function useRegionCrops(
  conversationId: string | null | undefined,
  attached: boolean,
  live: SelectionEntry[],
) {
  const queryClient = useQueryClient();
  const { setFiles } = useChatContext();
  const { handleFiles } = useFileHandling();
  const staged = useRef(new Set<string>());
  const docs = useDocsVersion();

  /** Takes crops out of the composer: all of them, or those whose region is no longer selected. */
  const unstage = (keep: Set<string> | null) =>
    setFiles((current) => {
      const next = new Map(current);
      for (const [id, file] of current) {
        const name = file.filename ?? file.file?.name;
        if (isCropFile(name) && !keep?.has(cropName(name))) {
          next.delete(id);
        }
      }
      return next.size === current.size ? current : next;
    });

  useEffect(() => {
    if (!attached) {
      if (staged.current.size > 0) {
        staged.current.clear();
        unstage(null);
      }
      return;
    }
    const liveKeys = new Set(live.map((entry) => refKey(entry.ref)));
    const gone = [...staged.current].filter((id) => !liveKeys.has(id));
    if (gone.length > 0) {
      gone.forEach((id) => staged.current.delete(id));
      unstage(new Set(live.map((entry) => cropFileName(entry.ref.path))));
    }
    const messages = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, conversationId]);
    const type = getSelectable(IMAGE_SELECTION_TYPE);
    const crops: Promise<File | null>[] = [];
    for (const entry of live) {
      const id = refKey(entry.ref);
      if (entry.ref.type !== IMAGE_SELECTION_TYPE || staged.current.has(id) || !type) {
        continue;
      }
      const doc = getDoc(entry.ref.type, entry.ref.container, messages);
      const crop = doc ? type.describe(doc, entry.ref, 'source').crop : undefined;
      if (!doc || !crop) {
        continue;
      }
      staged.current.add(id);
      crops.push(
        encodePng(crop.w, crop.h, crop.rgba, 'rgba').then(
          (png) => new File([png], cropFileName(entry.ref.path), { type: 'image/png' }),
          () => null,
        ),
      );
    }
    if (crops.length === 0) {
      return;
    }
    Promise.all(crops).then((files) => {
      const ready = files.filter((file): file is File => file != null);
      if (ready.length > 0) {
        void handleFiles(ready);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attached, live, docs, conversationId]);
}
