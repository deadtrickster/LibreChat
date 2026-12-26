const { requireJwtAuth } = require('~/server/middleware');
const { familyRole } = require('~/server/services/Assistant/family');
const { updateUser } = require('~/models');
const { createThemesRouter } = require('./themes');

module.exports = {
  themes: createThemesRouter({ requireJwtAuth, familyRole, updateUser }),
};
