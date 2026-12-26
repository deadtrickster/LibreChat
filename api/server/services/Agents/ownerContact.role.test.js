/** A child's role keeps an agent's contact only when the agent's owner is its guardian. */
jest.mock('~/models', () => ({
  getFirstOwnerIdsByResource: jest.fn(
    async () =>
      new Map([
        ['a1', 'alex'],
        ['a2', 'sam'],
      ]),
  ),
}));
jest.mock('~/server/services/Assistant/family', () => ({
  guardiansOf: jest.fn(async () => ['alex']),
}));

const { keepGuardianContacts } = require('./ownerContact');

const agents = () => [
  { _id: 'a1', owner_contact: { name: 'Alex' } },
  { _id: 'a2', owner_contact: { name: 'Sam' }, support_contact: { name: 'Help' } },
];

describe('keepGuardianContacts', () => {
  it("keeps only the guardian's contact for a child", async () => {
    const out = await keepGuardianContacts(agents(), { id: 'kid', role: 'KID' });
    expect(out[0].owner_contact).toEqual({ name: 'Alex' });
    expect(out[1].owner_contact).toBeUndefined();
    expect(out[1].support_contact).toBeUndefined();
  });

  it('leaves every contact to the admin', async () => {
    const out = await keepGuardianContacts(agents(), { id: 'alex', role: 'ADMIN' });
    expect(out[1].owner_contact).toEqual({ name: 'Sam' });
  });
});
