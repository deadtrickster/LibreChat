import { useContext } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { roleCan } from 'librechat-data-provider';
import type { RoleCapability } from 'librechat-data-provider';
import { AuthContext } from '~/hooks/AuthContext';

/** Pages a role is not offered go to a new chat, as an unknown address would. */
export default function RoleRoute({ capability }: { capability: RoleCapability }) {
  const user = useContext(AuthContext)?.user;
  if (user == null) {
    return null;
  }
  return roleCan(user.role, capability) ? <Outlet /> : <Navigate to="/c/new" replace={true} />;
}
