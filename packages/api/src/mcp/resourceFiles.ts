import path from 'path';
import { inferMimeType } from 'librechat-data-provider';

/**
 * Files an MCP tool returns as embedded resource blobs or `resource_link`s are
 * saved as attachments of the message when their name or media type is a CAD or
 * 3D artifact: the mesh the 3D viewer draws, the editable source beside it, a
 * Blender scene or its glTF/OBJ/FBX/USD export, and a rendered MP4 or WebM clip.
 */

/** Largest file a tool may hand the chat as an attachment (matches the CAD tool's own cap). */
export const MAX_MCP_RESOURCE_FILE_BYTES: number = 64 * 1024 * 1024;
/** Most files one tool result may attach. */
export const MAX_MCP_RESOURCE_FILES: number = 16;

/** Extensions worth keeping as a file even when the media type is generic. */
const PERSISTABLE_EXTENSIONS = new Set([
  'stl',
  '3mf',
  'step',
  'stp',
  'fcstd',
  'scad',
  'py',
  'blend',
  'glb',
  'gltf',
  'obj',
  'fbx',
  'usdc',
  'usdz',
  'mp4',
  'webm',
]);
/** Clip types the shared inference does not know by name. */
const VIDEO_MIMES: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm' };
/** The CAD tool's parameter dump beside an image-derived mesh. */
const PARAMS_JSON = /-params\.json$/i;
/** Media types that name a model outright, whatever the file is called. */
const PERSISTABLE_MIMES = new Set([
  'model/stl',
  'model/3mf',
  'model/step',
  'application/sla',
  'application/x-freecad',
  'text/x-openscad',
  'text/x-python',
  'application/x-blender',
  'model/gltf-binary',
  'model/gltf+json',
  'model/obj',
  'model/vnd.usd',
  'model/vnd.usdz+zip',
  'video/mp4',
  'video/webm',
]);

/** One file a tool returned, ready to be stored or fetched. */
export type McpResourceFile = {
  filename: string;
  mimeType: string;
  /** Base64 body the tool embedded in its result. */
  data?: string;
  /** http(s) URL of the same file, for a tool that only linked it. */
  uri?: string;
};

const UNSAFE_NAME = /[^\w.\-()+ ]/g;

/** The attachment's name: the link's own name, else the URI's last segment. */
export function mcpResourceFilename(
  name: string | undefined,
  uri: string | undefined,
): string | null {
  let candidate = typeof name === 'string' ? name.trim() : '';
  if (!candidate && typeof uri === 'string' && uri.length > 0) {
    try {
      const pathname = new URL(uri).pathname;
      candidate = decodeURIComponent(pathname.split('/').filter(Boolean).pop() ?? '');
    } catch {
      candidate = decodeURIComponent(uri.split(/[?#]/)[0].split('/').filter(Boolean).pop() ?? '');
    }
  }
  const leaf = candidate
    .replace(/^.*[\\/]/, '')
    .replace(UNSAFE_NAME, '_')
    .trim();
  if (!leaf || leaf === '.' || leaf === '..') {
    return null;
  }
  return leaf.slice(0, 120);
}

/** The media type recorded on the file, inferred from the name when the tool left it generic. */
export function mcpResourceMimeType(filename: string, declared?: string | null): string {
  const mime = (declared ?? '').split(';')[0].trim().toLowerCase();
  if (mime && mime !== 'application/octet-stream') {
    return mime;
  }
  const ext = path.extname(filename).slice(1).toLowerCase();
  return inferMimeType(filename, '') || VIDEO_MIMES[ext] || mime || 'application/octet-stream';
}

/** Whether a resource file is one the chat keeps as an attachment. */
export function isPersistableMcpResource(filename: string, mimeType?: string | null): boolean {
  const ext = path.extname(filename).slice(1).toLowerCase();
  if (PERSISTABLE_EXTENSIONS.has(ext)) {
    return true;
  }
  if (ext === 'json' && PARAMS_JSON.test(filename)) {
    return true;
  }
  const mime = (mimeType ?? '').split(';')[0].trim().toLowerCase();
  return PERSISTABLE_MIMES.has(mime);
}

/** Decoded byte length of a base64 body, without decoding it. */
export function base64ByteLength(data: string): number {
  const clean = /\s/.test(data) ? data.replace(/\s+/g, '') : data;
  let padding = 0;
  if (clean.endsWith('==')) {
    padding = 2;
  } else if (clean.endsWith('=')) {
    padding = 1;
  }
  return Math.floor((clean.length * 3) / 4) - padding;
}
