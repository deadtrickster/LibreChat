const { RoleCapability } = require('librechat-data-provider');
const { requireRoleCapability } = require('./roleCapability');

function run(role, capability) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = jest.fn();
  requireRoleCapability(capability)({ user: role === null ? undefined : { role } }, res, next);
  return { res, next };
}

describe('requireRoleCapability', () => {
  it.each(Object.values(RoleCapability))('lets the admin through for %s', (capability) => {
    expect(run('ADMIN', capability).next).toHaveBeenCalled();
  });

  it.each(['USER', 'KID', 'PIP', null])('refuses %s with 403 not_offered', (role) => {
    const { res, next } = run(role, RoleCapability.deleteAccount);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'not_offered' }));
  });
});

describe('the ADULT role', () => {
  const kept = [
    RoleCapability.contacts,
    RoleCapability.projects,
    RoleCapability.technicalDetails,
    RoleCapability.importChats,
    RoleCapability.archiveAllChats,
    RoleCapability.deleteAllChats,
    RoleCapability.deleteAccount,
    RoleCapability.twoFactor,
    RoleCapability.providerKeys,
  ];

  it.each(kept)('keeps %s', (capability) => {
    expect(run('ADULT', capability).next).toHaveBeenCalled();
  });

  it.each(Object.values(RoleCapability).filter((c) => !kept.includes(c)))(
    'is refused %s',
    (capability) => {
      expect(run('ADULT', capability).next).not.toHaveBeenCalled();
    },
  );
});
