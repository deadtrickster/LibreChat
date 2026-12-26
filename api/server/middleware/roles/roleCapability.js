const { roleCan } = require('librechat-data-provider');

/**
 * Refuses a request whose account's role lacks `capability` in the role-capability table. The
 * client hides the same control; this is the answer to a hand-made request.
 */
function requireRoleCapability(capability) {
  return (req, res, next) => {
    if (roleCan(req.user?.role, capability)) {
      return next();
    }
    return res.status(403).json({ message: 'Not available for this account', code: 'not_offered' });
  };
}

module.exports = { requireRoleCapability };
