import { v4 } from 'uuid';
import { logger } from '@librechat/data-schemas';
import { FileContext } from 'librechat-data-provider';
import type { FileSources } from 'librechat-data-provider';
import type { McpResourceFile } from '~/mcp/resourceFiles';
import { MAX_MCP_RESOURCE_FILE_BYTES } from '~/mcp/resourceFiles';
import { getStorageMetadata } from '~/storage/metadata';

/** What the caller supplies: storage, the database method and the fetch for linked files. */
export type SaveMcpResourceFileDeps = {
  userId: string;
  tenantId?: string;
  /** File strategy name recorded on the record (local, s3, ...). */
  source: FileSources;
  context?: FileContext;
  /** Retention fields merged into the record, as the image path does. */
  retention?: Record<string, unknown>;
  saveBuffer: (args: {
    userId: string;
    buffer: Buffer;
    fileName: string;
    tenantId?: string;
  }) => Promise<string>;
  createFile: (file: Record<string, unknown>, noUpdate?: boolean) => Promise<unknown>;
  /** Fetches a linked resource whose blob the tool did not embed. */
  fetchBytes?: (uri: string) => Promise<Buffer | null>;
  maxBytes?: number;
};

export type SavedMcpResourceFile = Record<string, unknown> & {
  file_id: string;
  filename: string;
  filepath: string;
  type: string;
  bytes: number;
  user: string;
  source: FileSources;
};

async function readResourceBuffer(
  resource: McpResourceFile,
  deps: SaveMcpResourceFileDeps,
): Promise<Buffer | null> {
  if (typeof resource.data === 'string' && resource.data.length > 0) {
    return Buffer.from(resource.data, 'base64');
  }
  if (resource.uri && deps.fetchBytes) {
    return deps.fetchBytes(resource.uri);
  }
  return null;
}

/**
 * Stores one file an MCP tool returned as a resource and writes its File record.
 * Returns null (with a log line) when there is nothing to store or the bytes
 * exceed the cap; the tool result itself is never failed by this.
 */
export async function saveMcpResourceFile(
  resource: McpResourceFile,
  deps: SaveMcpResourceFileDeps,
): Promise<SavedMcpResourceFile | null> {
  const maxBytes = deps.maxBytes ?? MAX_MCP_RESOURCE_FILE_BYTES;
  let buffer: Buffer | null = null;
  try {
    buffer = await readResourceBuffer(resource, deps);
  } catch (error) {
    logger.warn(`[saveMcpResourceFile] Could not read "${resource.filename}"`, error);
    return null;
  }
  if (!buffer || buffer.byteLength === 0) {
    return null;
  }
  if (buffer.byteLength > maxBytes) {
    logger.warn(
      `[saveMcpResourceFile] File "${resource.filename}" (${buffer.byteLength} bytes) exceeds the ${maxBytes} byte cap; not attached`,
    );
    return null;
  }

  const file_id = v4();
  const filename = resource.filename;
  const filepath = await deps.saveBuffer({
    userId: deps.userId,
    buffer,
    fileName: `${file_id}-${filename}`,
    tenantId: deps.tenantId,
  });
  const storageMetadata = getStorageMetadata({ filepath, source: deps.source });
  const record: Record<string, unknown> = {
    user: deps.userId,
    file_id,
    bytes: buffer.byteLength,
    filepath,
    ...storageMetadata,
    filename,
    type: resource.mimeType || 'application/octet-stream',
    source: deps.source,
    context: deps.context ?? FileContext.message_attachment,
    ...(deps.retention ?? {}),
    ...(deps.tenantId ? { tenantId: deps.tenantId } : {}),
  };
  const saved = await deps.createFile(record, true);
  const persisted = typeof saved === 'object' && saved !== null ? saved : {};
  return { ...record, ...persisted } as SavedMcpResourceFile;
}

/**
 * Reads a linked resource (an http(s) capability URL) into memory, refusing
 * anything over the cap while it streams, and any scheme other than http(s).
 */
export async function fetchMcpResourceBytes(
  uri: string,
  options: { maxBytes?: number; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<Buffer | null> {
  const maxBytes = options.maxBytes ?? MAX_MCP_RESOURCE_FILE_BYTES;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url.toString(), { signal: controller.signal });
    if (!response.ok) {
      return null;
    }
    const declared = Number(response.headers?.get?.('content-length') ?? NaN);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
    const body = response.body;
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (!value) {
          continue;
        }
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    return buffer.byteLength > maxBytes ? null : buffer;
  } catch (error) {
    logger.warn(`[fetchMcpResourceBytes] Could not fetch linked resource ${uri}`, error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
