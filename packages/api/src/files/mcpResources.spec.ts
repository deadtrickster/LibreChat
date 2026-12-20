import { FileContext, FileSources } from 'librechat-data-provider';
import { fetchMcpResourceBytes, saveMcpResourceFile } from './mcpResources';
import type { SaveMcpResourceFileDeps } from './mcpResources';

jest.mock('@librechat/data-schemas', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const deps = (overrides: Partial<SaveMcpResourceFileDeps> = {}): SaveMcpResourceFileDeps => ({
  userId: 'user-1',
  tenantId: 'tenant-1',
  source: FileSources.local,
  context: FileContext.message_attachment,
  retention: { expiresAt: 'soon' },
  saveBuffer: jest.fn(async () => '/uploads/user-1/file.bin'),
  createFile: jest.fn(async (file: Record<string, unknown>) => file),
  ...overrides,
});

describe('saveMcpResourceFile', () => {
  it('stores an embedded blob and writes its File record as a message attachment', async () => {
    const options = deps();
    const data = Buffer.from('solid plate\nendsolid plate\n').toString('base64');

    const saved = await saveMcpResourceFile(
      { filename: 'plate.stl', mimeType: 'model/stl', data },
      options,
    );

    expect(saved).toMatchObject({
      filename: 'plate.stl',
      type: 'model/stl',
      user: 'user-1',
      tenantId: 'tenant-1',
      source: FileSources.local,
      context: FileContext.message_attachment,
      expiresAt: 'soon',
      bytes: Buffer.from(data, 'base64').byteLength,
    });
    expect(options.saveBuffer).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        tenantId: 'tenant-1',
        fileName: `${saved?.file_id}-plate.stl`,
      }),
    );
    expect(options.createFile).toHaveBeenCalledWith(
      expect.objectContaining({ file_id: saved?.file_id }),
      true,
    );
    expect(options.fetchBytes).toBeUndefined();
  });

  it('fetches a linked file when the tool embedded no blob', async () => {
    const fetchBytes = jest.fn(async () => Buffer.from('solid linked\nendsolid linked\n'));
    const options = deps({ fetchBytes });

    const saved = await saveMcpResourceFile(
      {
        filename: 'linked.stl',
        mimeType: 'model/stl',
        uri: 'https://cad.example/files/linked.stl',
      },
      options,
    );

    expect(fetchBytes).toHaveBeenCalledWith('https://cad.example/files/linked.stl');
    expect(saved?.filename).toBe('linked.stl');
  });

  it('prefers the embedded blob to the link', async () => {
    const fetchBytes = jest.fn(async () => Buffer.from('from the link'));
    const options = deps({ fetchBytes });

    const saved = await saveMcpResourceFile(
      {
        filename: 'model.stl',
        mimeType: 'model/stl',
        data: Buffer.from('from the blob').toString('base64'),
        uri: 'https://cad.example/files/model.stl',
      },
      options,
    );

    expect(fetchBytes).not.toHaveBeenCalled();
    expect(saved?.bytes).toBe(Buffer.from('from the blob').byteLength);
  });

  it('returns null for an empty or unfetchable file, and for one over the cap', async () => {
    const options = deps({ fetchBytes: jest.fn(async () => null) });
    expect(
      await saveMcpResourceFile({ filename: 'a.stl', mimeType: 'model/stl' }, options),
    ).toBeNull();
    expect(
      await saveMcpResourceFile(
        { filename: 'a.stl', mimeType: 'model/stl', uri: 'https://cad.example/a.stl' },
        options,
      ),
    ).toBeNull();

    const capped = deps({ maxBytes: 4 });
    expect(
      await saveMcpResourceFile(
        {
          filename: 'big.stl',
          mimeType: 'model/stl',
          data: Buffer.from('12345').toString('base64'),
        },
        capped,
      ),
    ).toBeNull();
    expect(capped.saveBuffer).not.toHaveBeenCalled();
  });
});

describe('fetchMcpResourceBytes', () => {
  const streamOf = (...chunks: string[]) => {
    let index = 0;
    return {
      getReader: () => ({
        read: async () =>
          index < chunks.length
            ? { done: false, value: Buffer.from(chunks[index++]) }
            : { done: true, value: undefined },
        cancel: async () => undefined,
      }),
    };
  };

  it('reads an http file into bytes', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      headers: { get: () => null },
      body: streamOf('so', 'lid'),
    }));
    const buffer = await fetchMcpResourceBytes('https://cad.example/files/a.stl', {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(buffer?.toString()).toBe('solid');
  });

  it('refuses anything that is not http, a failed response, or an oversized body', async () => {
    const fetchImpl = jest.fn();
    expect(
      await fetchMcpResourceBytes('cad://files/a.stl', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).toBeNull();
    expect(
      await fetchMcpResourceBytes('file:///etc/passwd', {
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();

    const failed = jest.fn(async () => ({ ok: false, headers: { get: () => null } }));
    expect(
      await fetchMcpResourceBytes('https://cad.example/a.stl', {
        fetchImpl: failed as unknown as typeof fetch,
      }),
    ).toBeNull();

    const tooBig = jest.fn(async () => ({
      ok: true,
      headers: { get: () => '1000' },
      body: streamOf('12345'),
    }));
    expect(
      await fetchMcpResourceBytes('https://cad.example/a.stl', {
        maxBytes: 10,
        fetchImpl: tooBig as unknown as typeof fetch,
      }),
    ).toBeNull();

    const streamed = jest.fn(async () => ({
      ok: true,
      headers: { get: () => null },
      body: streamOf('12345', '67890'),
    }));
    expect(
      await fetchMcpResourceBytes('https://cad.example/a.stl', {
        maxBytes: 6,
        fetchImpl: streamed as unknown as typeof fetch,
      }),
    ).toBeNull();
  });
});
