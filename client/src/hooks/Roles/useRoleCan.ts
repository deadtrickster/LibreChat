import { useCallback, useContext } from 'react';
import { roleCan } from 'librechat-data-provider';
import type { RoleCapability } from 'librechat-data-provider';
import { AuthContext } from '~/hooks/AuthContext';

/** The signed-in account's role capabilities; before the user loads, nothing is granted. */
export function useRoleCapabilities(): (capability: RoleCapability) => boolean {
  const role = useContext(AuthContext)?.user?.role;
  return useCallback((capability: RoleCapability) => roleCan(role, capability), [role]);
}

export default function useRoleCan(capability: RoleCapability): boolean {
  return useRoleCapabilities()(capability);
}
