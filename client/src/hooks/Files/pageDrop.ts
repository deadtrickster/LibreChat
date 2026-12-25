/**
 * A drop that started inside the page: an image already in the chat, dragged back over it. The
 * browser hands such a drag no file, or an empty one, so it is told apart from a file from disk.
 */

/** The dropped files that hold bytes; a drag from the page brings none, or an empty one. */
export function usableDroppedFiles(files: readonly File[] | null | undefined): File[] {
  return (files ?? []).filter((file) => file.size > 0);
}

/** An address the page may read back with the user's own session: this origin, a blob or data. */
function readableAddress(raw: string, base: string): string | null {
  try {
    const url = new URL(raw.trim(), base);
    if (url.protocol === 'blob:' || url.protocol === 'data:') {
      return url.href;
    }
    return url.origin === new URL(base).origin ? url.href : null;
  } catch {
    return null;
  }
}

/** The image a drag from the page carries: its `uri-list` address, else the `<img>` in its HTML. */
export function inPageImageUrl(
  dataTransfer: Pick<DataTransfer, 'getData'> | null | undefined,
  base: string = window.location.href,
): string | null {
  if (dataTransfer == null) {
    return null;
  }
  const html = dataTransfer.getData('text/html') ?? '';
  const src = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
  if (src != null) {
    return readableAddress(src.replace(/&amp;/g, '&'), base);
  }
  const listed = (dataTransfer.getData('text/uri-list') ?? '')
    .split(/\r?\n/)
    .find((line) => line.trim() !== '' && !line.startsWith('#'));
  return listed != null ? readableAddress(listed, base) : null;
}

/** Whether a point is over a composer: the only place a dragged-back image attaches. */
export function isOverComposer(point: { x: number; y: number } | null | undefined): boolean {
  if (point == null) {
    return false;
  }
  const surfaces = document.querySelectorAll('[data-testid="composer-surface"]');
  return Array.from(surfaces).some((surface) => {
    const box = (surface.closest('form') ?? surface).getBoundingClientRect();
    return (
      point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom
    );
  });
}

const EXTENSION: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
};

/** The image at an address as a file to attach, or null when it is not an image. */
export async function fileFromImageUrl(
  url: string,
  fetcher: typeof fetch = fetch,
): Promise<File | null> {
  const response = await fetcher(url, { credentials: 'include' });
  if (!response.ok) {
    return null;
  }
  const blob = await response.blob();
  if (!blob.type.startsWith('image/') || blob.size === 0) {
    return null;
  }
  let name = 'image';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      name = decodeURIComponent(parsed.pathname.split('/').pop() ?? '') || name;
    }
  } catch {
    /* An address that does not parse keeps the default name. */
  }
  const extension = EXTENSION[blob.type];
  if (extension != null && !/\.[a-z0-9]{2,5}$/i.test(name)) {
    name = `${name}.${extension}`;
  }
  return new File([blob], name, { type: blob.type });
}
