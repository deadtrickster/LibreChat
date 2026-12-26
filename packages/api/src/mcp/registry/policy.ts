import { isMCPServerAllowedForRole, resolveMCPAppsPolicy } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { MCPAllowlistResolver } from './MCPServersRegistry';
import type { GetAppConfigOptions } from '~/app/service';

/**
 * Builds the registry's per-request MCP policy resolver from the merged, tenant-scoped config:
 * the `mcpSettings` allowlists, the apps policy, and the server names the principal's config
 * keeps, which decide the librechat.yaml servers hidden for that principal. A server whose
 * `roles` leaves out the principal's role is not kept.
 *
 * The read is strict, so a principal or override failure rejects instead of answering with
 * the broader base config, and it skips runtime augmentation, which none of these values read.
 * A caller that supplies the role and `idOnTheSource` its request already loaded spares the read
 * a user lookup and shares the request's merged-config cache entry. Tenant comes from the ALS
 * context inside `getAppConfig`. A caller without the role has it read with `findUserRole`; when
 * the role stays unknown, every role-gated server is withheld.
 */
export function createMCPPolicyResolver(
  getAppConfig: (options: GetAppConfigOptions) => Promise<AppConfig | undefined>,
  findUserRole?: (userId: string) => Promise<string | null | undefined>,
): MCPAllowlistResolver {
  return async (ctx) => {
    const mcpRole = async (): Promise<string | null | undefined> =>
      ctx?.role ?? (ctx?.userId && findUserRole ? await findUserRole(ctx.userId) : undefined);
    const appConfig = await getAppConfig({
      role: ctx?.role,
      userId: ctx?.userId,
      idOnTheSource: ctx?.idOnTheSource,
      failClosed: true,
      skipRuntimeAugmentation: true,
    });
    const sandbox = appConfig?.mcpAppSandbox;
    const servers = Object.entries(appConfig?.mcpConfig ?? {});
    /* Unlisted servers are withheld from restricted roles too, so the role is always read. */
    const role = servers.length > 0 ? await mcpRole() : undefined;
    return {
      serverNames: servers
        .filter(([, config]) => isMCPServerAllowedForRole(config, role))
        .map(([name]) => name),
      allowedDomains: appConfig?.mcpSettings?.allowedDomains,
      allowedAddresses: appConfig?.mcpSettings?.allowedAddresses,
      mcpApps: resolveMCPAppsPolicy(
        appConfig?.mcpSettings?.apps,
        undefined,
        sandbox?.maxPersistedAppBytes,
        sandbox?.maxAdmissionRequestsPerMinute,
        sandbox?.url,
        sandbox?.maxActiveViews,
        sandbox?.maxActionPreviewChars,
        sandbox?.operationLimits,
      ),
    };
  };
}
