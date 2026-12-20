/** Frames drawn once by a viewer, kept so a remount (or the gallery) can show the model
 *  without booting three.js again. Keyed by file id, the one identity a message repeats. */

const thumbnails = new Map<string, string>();
const MAX_THUMBNAILS = 200;

export function stlThumbnailKey(file: { file_id?: string; filename?: string }): string {
  return file.file_id ?? file.filename ?? 'stl';
}

export function getStlThumbnail(key: string): string | null {
  return thumbnails.get(key) ?? null;
}

export function setStlThumbnail(key: string, dataUrl: string): void {
  if (thumbnails.size >= MAX_THUMBNAILS && !thumbnails.has(key)) {
    thumbnails.clear();
  }
  thumbnails.set(key, dataUrl);
}

/** Test-only: drops every cached frame. */
export function clearStlThumbnails(): void {
  thumbnails.clear();
}
