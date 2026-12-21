import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { TFile } from 'librechat-data-provider';
import { drawioXmlFromPng, drawioXmlFromSvg, isDrawioFilename } from '~/utils/drawio';
import { AuthContext } from '~/hooks/AuthContext';
import { useFilePreviewBlob } from '~/data-provider';
import { useShareContext } from '~/Providers/ShareContext';
import { logger } from '~/utils';

export type DrawioFileState =
  | { status: 'loading' }
  | { status: 'ready'; xml: string }
  /** A `.drawio.svg` or `.drawio.png` with no diagram we can read: the picture itself. */
  | { status: 'image'; src: string }
  | { status: 'error'; code: 'unsupported' | 'empty' };

function readText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function readBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * The diagram inside a `.drawio`, `.drawio.svg` or `.drawio.png` attachment.
 *
 * A `.drawio` is the XML; the other two are exports carrying it: the SVG in its
 * `content` attribute, the PNG in a `tEXt` chunk. Whichever carries nothing we
 * can read still shows as the picture it is.
 */
export function useDrawioFile(file: Partial<TFile>) {
  const auth = useContext(AuthContext);
  const ownerId = file.user ?? auth?.user?.id ?? '';
  const { shareId } = useShareContext();
  const { refetch: fetchBlob } = useFilePreviewBlob(ownerId, file.file_id, shareId);
  const [state, setState] = useState<DrawioFileState>({ status: 'loading' });
  const urlRef = useRef<string | null>(null);
  const name = file.filename ?? '';
  const text = file.text;

  const revoke = useCallback(() => {
    if (urlRef.current != null) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });

    const run = async () => {
      if (!isDrawioFilename(name)) {
        setState({ status: 'error', code: 'unsupported' });
        return;
      }
      if (!file.file_id && !text) {
        setState({ status: 'error', code: 'empty' });
        return;
      }
      const lower = name.toLowerCase();
      /* A text attachment arrives with its preview already in hand. */
      if (lower.endsWith('.drawio') && typeof text === 'string' && text.trim().length > 0) {
        setState({ status: 'ready', xml: text });
        return;
      }
      const { data: blob } = await fetchBlob();
      if (cancelled) {
        return;
      }
      if (!blob) {
        setState({ status: 'error', code: 'empty' });
        return;
      }
      if (lower.endsWith('.drawio.png')) {
        const xml = drawioXmlFromPng(await readBytes(blob));
        if (cancelled) {
          return;
        }
        if (xml != null) {
          setState({ status: 'ready', xml });
          return;
        }
        revoke();
        urlRef.current = URL.createObjectURL(blob);
        setState({ status: 'image', src: urlRef.current });
        return;
      }
      const body = await readText(blob);
      if (cancelled) {
        return;
      }
      if (lower.endsWith('.drawio.svg')) {
        const xml = drawioXmlFromSvg(body);
        if (xml != null) {
          setState({ status: 'ready', xml });
          return;
        }
        revoke();
        urlRef.current = URL.createObjectURL(new Blob([body], { type: 'image/svg+xml' }));
        setState({ status: 'image', src: urlRef.current });
        return;
      }
      if (body.trim().length === 0) {
        setState({ status: 'error', code: 'empty' });
        return;
      }
      setState({ status: 'ready', xml: body });
    };

    run().catch((error) => {
      if (cancelled) {
        return;
      }
      logger.error('[DrawioAttachmentCard] could not read the diagram', error);
      setState({ status: 'error', code: 'unsupported' });
    });

    return () => {
      cancelled = true;
    };
    // The fetch depends on the file identity, which is what name/file_id are.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, file.file_id, text, ownerId, shareId, fetchBlob]);

  useEffect(() => revoke, [revoke]);

  return state;
}
