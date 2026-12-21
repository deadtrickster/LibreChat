import type { TStartupConfig } from 'librechat-data-provider';

/** What `client/vite.config.ts` bakes into the bundle: the image's BUILD_* env, or the checkout's
 *  HEAD for a local build. The server reports its own `buildInfo` from `/api/config`, so the two
 *  together say whether this page is running the build the server is serving. */
export interface ClientBuildInfo {
  commit: string | null;
  commitShort: string | null;
  branch: string | null;
  buildDate: string | null;
}

declare const __APP_BUILD__: ClientBuildInfo | undefined;

const injected: ClientBuildInfo | undefined =
  typeof __APP_BUILD__ === 'undefined' ? undefined : __APP_BUILD__;

export const clientBuildInfo: ClientBuildInfo = {
  commit: injected?.commit ?? null,
  commitShort: injected?.commitShort ?? null,
  branch: injected?.branch ?? null,
  buildDate: injected?.buildDate ?? null,
};

/** True when the server answered with a different build than the one this page was built from —
 *  the page is stale even if no service worker is involved. Unknown on either side is not a
 *  mismatch: a build without BUILD_COMMIT cannot tell. */
export function isClientBehindServer(
  buildInfo: TStartupConfig['buildInfo'] | undefined | null,
): boolean {
  const serverCommit = buildInfo?.commit;
  if (!serverCommit || !clientBuildInfo.commit) {
    return false;
  }
  return serverCommit !== clientBuildInfo.commit;
}
