/** Prefix of the handle the model is shown for an attached image. */
export const ATTACHMENT_REF_PREFIX = 'attachment:';

/** An attachment the model passes to a tool is inlined into the call, so the bytes are capped. */
export const ATTACHMENT_REF_MAX_BYTES: number = 10 * 1024 * 1024;

/** Tool arguments that carry a handle: anything a tool would fetch as an image URL. */
const ATTACHMENT_REF_ARG_KEYS = new Set(['url', 'dataurl', 'image', 'imageurl']);

export type AttachmentRefErrorCode = 'not_found' | 'not_image' | 'too_large' | 'unreadable';

export class AttachmentRefError extends Error {
  readonly code: AttachmentRefErrorCode;

  constructor(code: AttachmentRefErrorCode, message: string) {
    super(message);
    this.name = 'AttachmentRefError';
    this.code = code;
  }
}

/** The fields the resolver reads: identity, authorization, type, size and storage location. */
export type AttachmentRefFile = {
  file_id?: string | null;
  user?: string | null;
  type?: string | null;
  bytes?: number | null;
  source?: string | null;
  filepath?: string | null;
  storageKey?: string | null;
  filename?: string | null;
};

/** The handle shown to the model and accepted back in a tool argument. */
export function attachmentRef(fileId: string): string {
  return `${ATTACHMENT_REF_PREFIX}${fileId}`;
}

/** The file id behind a handle, or null when the value is not one. */
export function parseAttachmentRef(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed.startsWith(ATTACHMENT_REF_PREFIX)) {
    return null;
  }
  const fileId = trimmed.slice(ATTACHMENT_REF_PREFIX.length);
  return fileId.length > 0 && !/\s/.test(fileId) ? fileId : null;
}

/** `data_url`, `dataUrl` and `Data-URL` are the same argument to the model. */
function normalizeArgKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

function isRefArgKey(key: string): boolean {
  return ATTACHMENT_REF_ARG_KEYS.has(normalizeArgKey(key));
}

/** Handles found in the argument values a tool reads as an image URL, deduplicated. */
export function collectAttachmentRefs(
  args: unknown,
  found: Set<string> = new Set<string>(),
): Set<string> {
  if (Array.isArray(args)) {
    for (const item of args) {
      collectAttachmentRefs(item, found);
    }
    return found;
  }
  if (args == null || typeof args !== 'object') {
    return found;
  }
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (typeof value === 'string') {
      const fileId = isRefArgKey(key) ? parseAttachmentRef(value) : null;
      if (fileId) {
        found.add(fileId);
      }
      continue;
    }
    collectAttachmentRefs(value, found);
  }
  return found;
}

function replaceAttachmentRefs(args: unknown, byRef: Map<string, string>): unknown {
  if (Array.isArray(args)) {
    return args.map((item) => replaceAttachmentRefs(item, byRef));
  }
  if (args == null || typeof args !== 'object') {
    return args;
  }
  const source = args as Record<string, unknown>;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === 'string') {
      const fileId = isRefArgKey(key) ? parseAttachmentRef(value) : null;
      const resolved = fileId ? byRef.get(fileId) : undefined;
      next[key] = resolved ?? value;
      changed ||= resolved != null;
      continue;
    }
    const nested = replaceAttachmentRefs(value, byRef);
    next[key] = nested;
    changed ||= nested !== value;
  }
  return changed ? next : args;
}

export interface ResolveAttachmentRefsDeps {
  /** The requesting user; a file is only readable by its owner. */
  userId?: string | null;
  /** Owner-scoped lookup: null when the file is missing or belongs to someone else. */
  getFile: (fileId: string, userId: string) => Promise<AttachmentRefFile | null>;
  /** The stored bytes, or null when the record has no readable object. */
  readFile: (file: AttachmentRefFile) => Promise<Buffer | null>;
  maxBytes?: number;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function resolveOneAttachmentRef(
  fileId: string,
  { userId, getFile, readFile, maxBytes = ATTACHMENT_REF_MAX_BYTES }: ResolveAttachmentRefsDeps,
): Promise<string> {
  const ref = attachmentRef(fileId);
  if (!userId) {
    throw new AttachmentRefError('not_found', `${ref} is not available`);
  }
  const file = await getFile(fileId, userId);
  if (!file || (file.user != null && String(file.user) !== String(userId))) {
    throw new AttachmentRefError('not_found', `${ref} is not available`);
  }
  const type = file.type ?? '';
  if (!type.startsWith('image/')) {
    throw new AttachmentRefError('not_image', `${ref} is not an image (${type || 'unknown type'})`);
  }
  if (typeof file.bytes === 'number' && file.bytes > maxBytes) {
    throw new AttachmentRefError(
      'too_large',
      `${ref} is too large to send to a tool (${formatMb(file.bytes)} > ${formatMb(maxBytes)})`,
    );
  }
  const bytes = await readFile(file);
  if (!bytes || bytes.length === 0) {
    throw new AttachmentRefError('unreadable', `${ref} could not be read`);
  }
  if (bytes.length > maxBytes) {
    throw new AttachmentRefError(
      'too_large',
      `${ref} is too large to send to a tool (${formatMb(bytes.length)} > ${formatMb(maxBytes)})`,
    );
  }
  return `data:${type};base64,${bytes.toString('base64')}`;
}

/**
 * Replaces every attachment handle in a tool's arguments with a data URL read from the
 * requesting user's own file storage. Arguments without a handle are returned as they are.
 */
export async function resolveAttachmentRefsInToolArguments<T>(
  args: T,
  deps: ResolveAttachmentRefsDeps,
): Promise<T> {
  const refs = collectAttachmentRefs(args);
  if (refs.size === 0) {
    return args;
  }
  const byRef = new Map<string, string>();
  for (const fileId of refs) {
    byRef.set(fileId, await resolveOneAttachmentRef(fileId, deps));
  }
  return replaceAttachmentRefs(args, byRef) as T;
}

type ImageRefSource = Pick<AttachmentRefFile, 'file_id' | 'filename' | 'type' | 'source'> & {
  llmDeliveryPath?: string | null;
};

/**
 * The model's handles for the images attached to one turn. The pixel blocks carry no name,
 * so without this line the model has nothing to hand a tool that takes an image URL.
 */
export function formatImageAttachmentRefs(
  files: readonly ImageRefSource[] | null | undefined,
): string | undefined {
  const images = (files ?? []).filter(
    (file) =>
      file?.file_id != null &&
      file.file_id !== '' &&
      typeof file.type === 'string' &&
      file.type.startsWith('image/') &&
      file.llmDeliveryPath !== 'none',
  ) as Array<ImageRefSource & { file_id: string }>;
  if (images.length === 0) {
    return undefined;
  }
  const lines = images.map((file) =>
    file.filename
      ? `- "${file.filename}": ${attachmentRef(file.file_id)}`
      : `- ${attachmentRef(file.file_id)}`,
  );
  return ['Attached image(s). A tool that takes an image URL accepts a ref below:', ...lines].join(
    '\n',
  );
}
