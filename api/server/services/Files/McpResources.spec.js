const mockSaveMcpResourceFile = jest.fn();
const mockFetchMcpResourceBytes = jest.fn();
const mockSaveBuffer = jest.fn();
const mockCreateFile = jest.fn();
const mockGetRetentionExpiry = jest.fn();
const mockStrategy = { saveBuffer: (...args) => mockSaveBuffer(...args) };

jest.mock('@librechat/api', () => ({
  saveMcpResourceFile: (...args) => mockSaveMcpResourceFile(...args),
  fetchMcpResourceBytes: (...args) => mockFetchMcpResourceBytes(...args),
  MAX_MCP_RESOURCE_FILE_BYTES: 64 * 1024 * 1024,
}));

jest.mock('./strategies', () => ({
  getStrategyFunctions: () => mockStrategy,
}));

jest.mock('./retention', () => ({
  getRetentionExpiry: (...args) => mockGetRetentionExpiry(...args),
}));

jest.mock('~/models', () => ({
  createFile: (...args) => mockCreateFile(...args),
}));

const { saveMcpResourceAttachment } = require('./McpResources');

describe('saveMcpResourceAttachment', () => {
  const req = {
    user: { id: 'user-1', tenantId: 'tenant-1' },
    config: { fileStrategy: 'local' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockStrategy.saveBuffer = (...args) => mockSaveBuffer(...args);
    mockGetRetentionExpiry.mockResolvedValue({ expiresAt: '2030-01-01' });
    mockCreateFile.mockImplementation(async (file) => file);
    mockSaveMcpResourceFile.mockResolvedValue({ file_id: 'f1', filename: 'model.stl' });
  });

  it('passes the app storage, database, retention and file fetch to the api helper', async () => {
    const resource = { filename: 'model.stl', mimeType: 'model/stl', data: 'c29saWQ=' };

    const saved = await saveMcpResourceAttachment({ req, resource });

    expect(saved).toEqual({ file_id: 'f1', filename: 'model.stl' });
    expect(mockSaveMcpResourceFile).toHaveBeenCalledWith(resource, {
      userId: 'user-1',
      tenantId: 'tenant-1',
      source: 'local',
      context: 'message_attachment',
      retention: { expiresAt: '2030-01-01' },
      saveBuffer: expect.any(Function),
      createFile: expect.any(Function),
      fetchBytes: expect.any(Function),
    });

    const deps = mockSaveMcpResourceFile.mock.calls[0][1];
    await deps.saveBuffer({ userId: 'user-1', buffer: Buffer.from('x'), fileName: 'f' });
    expect(mockSaveBuffer).toHaveBeenCalledWith({
      userId: 'user-1',
      buffer: Buffer.from('x'),
      fileName: 'f',
    });
    await deps.createFile({ file_id: 'f1' }, true);
    expect(mockCreateFile).toHaveBeenCalledWith({ file_id: 'f1' }, true);
    await deps.fetchBytes('https://cad.example/files/model.stl');
    expect(mockFetchMcpResourceBytes).toHaveBeenCalledWith('https://cad.example/files/model.stl', {
      maxBytes: 64 * 1024 * 1024,
    });
  });

  it('returns null when the configured strategy cannot store a buffer', async () => {
    mockStrategy.saveBuffer = undefined;

    expect(
      await saveMcpResourceAttachment({
        req,
        resource: { filename: 'a.stl', mimeType: 'model/stl' },
      }),
    ).toBeNull();
    expect(mockSaveMcpResourceFile).not.toHaveBeenCalled();
  });
});
