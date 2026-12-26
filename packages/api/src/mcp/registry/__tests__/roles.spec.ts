import './helpers/setupCredsEnv';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { CacheKeys, PrincipalType } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { GetAppConfigOptions } from '~/app/service';
import type { ServerRequest } from '~/types/http';
import type * as t from '~/mcp/types';

/**
 * Per-server `roles` end to end: users in a real User collection, the real config service and
 * the registry with the production policy resolver. Only server inspection is stubbed.
 */

type DataSchemas = typeof import('@librechat/data-schemas');
type Registry = import('~/mcp/registry/MCPServersRegistry').MCPServersRegistry;
type AdminConfigHandlers = ReturnType<typeof import('~/admin/config').createAdminConfigHandlers>;

const HOME_URL = 'http://home.example.com/mcp';
const YAML_SERVERS: t.MCPServers = {
  home: { type: 'streamable-http', url: HOME_URL, roles: ['ADMIN', 'ADULT'] },
  cad: { type: 'streamable-http', url: 'http://cad.example.com/mcp' },
  sealed: { type: 'streamable-http', url: 'http://sealed.example.com/mcp', roles: [] },
  shell: { type: 'stdio', command: 'node', args: ['shell.js'], roles: ['ADMIN'] },
};

let mongoServer: MongoMemoryServer;
let registry: Registry;
let handlers: AdminConfigHandlers;
let getAppConfig: (options?: GetAppConfigOptions) => Promise<AppConfig>;
let invalidation: Promise<void> = Promise.resolve();
let adultId: string;
let kidId: string;
let adminId: string;

interface AdminRes {
  statusCode: number;
  status: jest.Mock;
  json: jest.Mock;
}

function adminRes(): Response & { statusCode: number } {
  const res: AdminRes = {
    statusCode: 200,
    status: jest.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn(() => res),
  };
  return res as unknown as Response & { statusCode: number };
}

async function patchRole(role: string, fieldPath: string, value: unknown) {
  const res = adminRes();
  await handlers.patchConfigField(
    {
      user: { id: 'admin', role: 'ADMIN', _id: { toString: () => 'admin' } },
      params: { principalType: PrincipalType.ROLE, principalId: role },
      body: { entries: [{ fieldPath, value }] },
      query: {},
    } as unknown as ServerRequest,
    res,
  );
  expect(res.statusCode).toBe(200);
  await invalidation;
}

async function catalogFor(userId: string, role?: string): Promise<string[]> {
  const appConfig = await getAppConfig({ userId, role });
  const configServers = await registry.ensureConfigServers(
    (appConfig.mcpConfig ?? {}) as t.MCPServers,
  );
  return Object.keys(await registry.getAllServerConfigs(userId, configServers, role)).sort();
}

function memoryCache(namespace: string) {
  const entries = new Map<string, unknown>();
  const scoped = (key: string): string => `${namespace}:${key}`;
  return {
    get: async (key: string): Promise<unknown> => entries.get(scoped(key)),
    set: async (key: string, value: unknown): Promise<boolean> => {
      entries.set(scoped(key), value);
      return true;
    },
    delete: async (key: string): Promise<boolean> => entries.delete(scoped(key)),
    opts: { store: { keys: () => entries.keys() } },
  };
}

async function stubInspectionAndLogs(): Promise<void> {
  const { logger } = await import('@librechat/data-schemas');
  for (const level of ['error', 'warn', 'info', 'debug'] as const) {
    jest.spyOn(logger, level).mockReturnValue(logger);
  }
  const { MCPServerInspector } = await import('~/mcp/registry/MCPServerInspector');
  jest
    .spyOn(MCPServerInspector, 'inspect')
    .mockImplementation(async (_name: string, config: t.MCPOptions) => ({
      ...(config as t.ParsedServerConfig),
      requiresOAuth: false,
    }));
}

beforeEach(stubInspectionAndLogs);

beforeAll(async () => {
  await stubInspectionAndLogs();
  const dataSchemas: DataSchemas = await import('@librechat/data-schemas');

  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  dataSchemas.createModels(mongoose);
  const methods = dataSchemas.createMethods(mongoose);

  const [adult, kid, admin] = await mongoose.models.User.create([
    { email: 'adult@example.com', provider: 'local', role: 'ADULT' },
    { email: 'kid@example.com', provider: 'local', role: 'USER' },
    { email: 'admin@example.com', provider: 'local', role: 'ADMIN' },
  ]);
  adultId = adult._id.toString();
  kidId = kid._id.toString();
  adminId = admin._id.toString();

  const { createAppConfigService } = await import('~/app/service');
  const overrideCache = memoryCache(CacheKeys.APP_CONFIG);
  const configService = createAppConfigService({
    loadBaseConfig: () => dataSchemas.AppService({ config: { mcpServers: YAML_SERVERS } }),
    setCachedTools: async () => undefined,
    getCache: () => overrideCache,
    cacheKeys: CacheKeys,
    getApplicableConfigs: methods.getApplicableConfigs,
    getUserPrincipals: methods.getUserPrincipals,
  });
  getAppConfig = configService.getAppConfig;

  const { MCPServersRegistry } = await import('~/mcp/registry/MCPServersRegistry');
  const { MCPServersInitializer } = await import('~/mcp/registry/MCPServersInitializer');
  const { createMCPPolicyResolver } = await import('~/mcp/registry/policy');
  registry = MCPServersRegistry.createInstance(
    mongoose,
    null,
    null,
    createMCPPolicyResolver(
      configService.getAppConfig,
      async (userId) => (await methods.getUserById(userId, 'role'))?.role,
    ),
  );
  const baseConfig = await configService.getAppConfig({ baseOnly: true });
  await MCPServersInitializer.initialize((baseConfig.mcpConfig ?? {}) as t.MCPServers);

  const { createAdminConfigHandlers } = await import('~/admin/config');
  handlers = createAdminConfigHandlers({
    listAllConfigs: methods.listAllConfigs,
    findConfigByPrincipal: methods.findConfigByPrincipal,
    writeConfigDocument: methods.writeConfigDocument,
    unsetConfigField: methods.unsetConfigField,
    deleteConfig: methods.deleteConfig,
    toggleConfigActiveTracked: methods.toggleConfigActiveTracked,
    hasConfigCapability: async () => true,
    hasAnyConfigReadAccess: async () => true,
    hasCapability: async () => true,
    invalidateConfigCaches: () => {
      invalidation = (async () => {
        await configService.clearOverrideCache();
        await registry.invalidateConfigCache();
      })();
      return invalidation;
    },
  });
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

describe('a server with roles', () => {
  it('is listed for the roles it names and for no other', async () => {
    expect(await catalogFor(adultId, 'ADULT')).toEqual(['home']);
    expect(await catalogFor(adminId, 'ADMIN')).toEqual(['cad', 'home', 'shell']);
    expect(await catalogFor(kidId, 'USER')).toEqual([]);
  });

  it("that names no roles is the admin's alone", async () => {
    await expect(
      registry.getServerConfig('cad', kidId, undefined, 'USER'),
    ).resolves.toBeUndefined();
    await expect(
      registry.getServerConfig('cad', adultId, undefined, 'ADULT'),
    ).resolves.toBeUndefined();
    await expect(registry.getServerConfig('cad', adminId, undefined, 'ADMIN')).resolves.toEqual(
      expect.objectContaining({ url: 'http://cad.example.com/mcp' }),
    );
  });

  it('gates a process-backed server, which a profile cannot hide', async () => {
    await expect(
      registry.getServerConfig('shell', kidId, undefined, 'USER'),
    ).resolves.toBeUndefined();
    await expect(registry.getServerConfig('shell', adminId, undefined, 'ADMIN')).resolves.toEqual(
      expect.objectContaining({ command: 'node' }),
    );
  });

  it('cannot be resolved by name for a role it leaves out, so checkout refuses it', async () => {
    await expect(
      registry.getServerConfig('home', kidId, undefined, 'USER'),
    ).resolves.toBeUndefined();
    const config = await registry.getServerConfig('home', adultId, undefined, 'ADULT');
    expect(config).toEqual(expect.objectContaining({ url: HOME_URL }));
    await expect(
      registry.isHiddenFromPrincipal('home', config as t.ParsedServerConfig, {
        id: kidId,
        role: 'USER',
      }),
    ).resolves.toBe(true);
    await expect(
      registry.isHiddenFromPrincipal('home', config as t.ParsedServerConfig, {
        id: adultId,
        role: 'ADULT',
      }),
    ).resolves.toBe(false);
  });

  it("follows the user's stored role when the caller does not pass one", async () => {
    await expect(registry.getServerConfig('home', kidId)).resolves.toBeUndefined();
    await expect(registry.getServerConfig('home', adultId)).resolves.toEqual(
      expect.objectContaining({ url: HOME_URL }),
    );
    expect(Object.keys(await registry.getAllServerConfigs(kidId)).sort()).toEqual([]);
  });

  it('is withheld from instructions read on behalf of a left-out role', async () => {
    const hidden = await registry.getUserHiddenServerNames({ id: kidId, role: 'USER' });
    expect([...hidden].sort()).toEqual(['cad', 'home', 'sealed', 'shell']);
  });

  it('with an empty list is hidden from every role', async () => {
    for (const [id, role] of [
      [adultId, 'ADULT'],
      [adminId, 'ADMIN'],
      [kidId, 'USER'],
    ]) {
      await expect(
        registry.getServerConfig('sealed', id, undefined, role),
      ).resolves.toBeUndefined();
    }
  });

  it('follows a role profile that rewrites its roles', async () => {
    await patchRole('USER', 'mcpServers.home.roles', ['ADMIN', 'ADULT', 'USER']);
    expect(await catalogFor(kidId, 'USER')).toEqual(['home']);
    expect(await catalogFor(adultId, 'ADULT')).toEqual(['home']);
  });
});
