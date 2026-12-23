/**
 * Root-relative paths this app serves itself. One constant because two questions depend on the
 * same answer: which paths need the API base (`toAbsoluteFilePath`), and which markdown sources
 * are already an explicit address rather than a name to look up (`mediaKeyFromSource`). Letting
 * those drift apart is how a source the author addressed exactly gets reduced to its basename and
 * resolved to a different attachment that shares the leaf.
 */
export const SERVED_PATH_PATTERN: RegExp = /^\/(?:images|api)\//i;

/**
 * Absolute URL for a stored file path.
 *
 * Root-relative paths the app serves itself — `/images/…` uploads and `/api/…` downloads, which is
 * what every code-execution artifact and every head-hosted media item resolves to — must carry the
 * API base or the browser requests them against the origin root and they 404 under a subpath
 * deployment. Shared by the attachment renderers so a picture, a clip and an inline reference to
 * one file cannot disagree about which paths need the prefix.
 */
export function toAbsoluteFilePath(path: string, baseUrl: string): string {
  if (!path || path.startsWith('http') || path.startsWith('data:')) {
    return path;
  }
  return SERVED_PATH_PATTERN.test(path) ? `${baseUrl}${path}` : path;
}
