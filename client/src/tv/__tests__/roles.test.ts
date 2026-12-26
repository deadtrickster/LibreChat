import { RoleCapability, roleCan } from 'librechat-data-provider';
import { showsTechnicalDetails } from '../roles';

describe('the TV role check', () => {
  it.each(['ADMIN', 'USER', 'KID', 'ADULT', '', null, undefined])(
    'matches the role-capability table for %s',
    (role) => {
      expect(showsTechnicalDetails(role)).toBe(roleCan(role, RoleCapability.technicalDetails));
    },
  );
});
