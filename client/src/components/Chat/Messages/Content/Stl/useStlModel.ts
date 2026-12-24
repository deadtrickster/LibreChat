import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { apiBaseUrl } from 'librechat-data-provider';
import { SERVED_PATH_PATTERN, toAbsoluteFilePath } from '@librechat/chat';
import type { TFile } from 'librechat-data-provider';
import type { StlBounds } from '~/utils/stlScene';
import type { StlErrorCode, StlModel } from '~/utils/stl';
import { STL_MAX_BYTES, StlParseError, assertStlSize, parseStl, readStlBytes } from '~/utils/stl';
import { AuthContext } from '~/hooks/AuthContext';
import { useMediaSrc } from '~/hooks/useMediaSrc';
import { useFilePreviewBlob } from '~/data-provider';
import { useShareContext } from '~/Providers/ShareContext';
import { logger } from '~/utils';
import { getStlThumbnail, setStlThumbnail, stlThumbnailKey } from './thumbnails';

export type StlLoadState =
  | { status: 'loading' }
  | { status: 'ready'; model: StlModel }
  | { status: 'error'; code: StlErrorCode };

/** The fields the viewer reads off a file record; a message upload and an attachment both fit. */
export type StlFileLike = Partial<TFile>;

/**
 * The URL a record that was never stored behind the file route carries: a served path or an
 * absolute address the browser can read as it is. A stored record's `source` sends it to the file
 * route by its id instead, which authorizes a private path the browser cannot ask for.
 */
function readPath(file: StlFileLike): string {
  if (file.source != null) {
    return '';
  }
  const path = file.filepath ?? '';
  const addressable = SERVED_PATH_PATTERN.test(path) || /^(?:https?:|data:)/i.test(path);
  return addressable ? path : '';
}

/**
 * Fetches one file's bytes and parses them: through the authorized download route, through the URL
 * a record that carries one names (a head-hosted media item, a code output's own route), or through
 * `readBytes` when the caller holds the bytes. A record that carries its own byte count is refused
 * before the fetch; the blob's count is the fallback for records that do not.
 */
export function useStlModel(file: StlFileLike, readBytes?: () => Promise<Blob>) {
  const auth = useContext(AuthContext);
  /* An upload staged this turn carries no owner, and the route authorizes the reader. */
  const ownerId = file.user ?? auth?.user?.id ?? '';
  const { shareId } = useShareContext();
  const fileKey = stlThumbnailKey(file);
  const { refetch: fetchBlob } = useFilePreviewBlob(ownerId, file.file_id, shareId);
  const [state, setState] = useState<StlLoadState>({ status: 'loading' });
  const [thumbnail, setThumbnail] = useState<string | null>(() => getStlThumbnail(fileKey));
  const path = readPath(file);
  /** A head-hosted item's bytes are read through the app's own credentials, as an object URL. */
  const { src: resolved, failed: refused } = useMediaSrc(
    toAbsoluteFilePath(path, apiBaseUrl()),
    path !== '',
  );

  useEffect(() => {
    setThumbnail(getStlThumbnail(fileKey));
  }, [fileKey]);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    if (typeof file.bytes === 'number' && file.bytes > STL_MAX_BYTES) {
      setState({ status: 'error', code: 'too_large' });
      return;
    }
    /* A path the app reads itself is on its way until its object URL arrives, and a read the
     *  app's own client refused leaves nothing to parse. */
    if (!readBytes && refused) {
      setState({ status: 'error', code: 'malformed' });
      return;
    }
    if (!readBytes && path && !resolved) {
      return;
    }
    const read =
      readBytes ??
      (resolved
        ? async (): Promise<Blob> => {
            const response = await fetch(resolved);
            if (!response.ok) {
              throw new StlParseError('malformed');
            }
            return response.blob();
          }
        : undefined);
    if (!read && !file.file_id) {
      setState({ status: 'error', code: 'malformed' });
      return;
    }
    const load = async () => {
      try {
        const blob = read ? await read() : (await fetchBlob()).data;
        if (cancelled) {
          return;
        }
        if (!blob) {
          throw new StlParseError('malformed');
        }
        /* The record's byte count can be stale or absent; the blob's is the file. */
        assertStlSize(blob.size);
        const model = parseStl(await readStlBytes(blob));
        if (!cancelled) {
          setState({ status: 'ready', model });
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        const code: StlErrorCode = error instanceof StlParseError ? error.code : 'malformed';
        logger.error('[StlAttachmentCard] could not read the STL file', error);
        setState({ status: 'error', code });
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
    // `file.bytes` and the hook identity are the only inputs the fetch depends on, plus the reader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileKey, file.bytes, ownerId, shareId, fetchBlob, readBytes, path, resolved, refused]);

  const model = state.status === 'ready' ? state.model : null;
  const bounds = useMemo<StlBounds | null>(
    () => (model ? { min: model.min, max: model.max, size: model.size } : null),
    [model],
  );

  const handleThumbnail = useCallback(
    (dataUrl: string | null) => {
      if (!dataUrl) {
        return;
      }
      setStlThumbnail(fileKey, dataUrl);
      setThumbnail(dataUrl);
    },
    [fileKey],
  );

  return { state, model, bounds, thumbnail, handleThumbnail };
}
