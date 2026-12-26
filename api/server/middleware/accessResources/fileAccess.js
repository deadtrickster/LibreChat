const { logger } = require('@librechat/data-schemas');
const { canReadFile } = require('@librechat/api');
const { getResourcePermissionsMap } = require('~/server/services/PermissionService');
const { getAgents, getFiles } = require('~/models');
const Collab = require('~/server/services/Collab');

const denyFileAccess = (res) =>
  res.status(403).json({
    error: 'Forbidden',
    message: 'Insufficient permissions to access this file',
  });

/**
 * Middleware to check if user can access a file
 * Checks: 1) File ownership, 2) Agent-based access through attached agents
 */
const fileAccess = async (req, res, next) => {
  try {
    const fileId = req.params.file_id;
    const userId = req.user?.id;
    const userRole = req.user?.role;
    if (!fileId) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'file_id is required',
      });
    }

    if (!userId) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Authentication required',
      });
    }

    const [file] = await getFiles({ file_id: fileId });
    if (!file) {
      return res.status(404).json({
        error: 'Not Found',
        message: 'File not found',
      });
    }

    const canRead = await canReadFile(
      { id: userId, role: userRole, tenantId: req.user?.tenantId },
      file,
      { getAgents, getResourcePermissionsMap },
    );
    if (canRead) {
      req.fileAccess = { file };
      return next();
    }

    /** Shared conversations never cross a tenant: canReadFile refused those for the reason above. */
    const fileTenantId = file.tenantId?.toString();
    const sameTenant = !fileTenantId || fileTenantId === req.user?.tenantId?.toString();

    /** A file uploaded into a shared conversation is readable by its participants. */
    if (sameTenant && file.conversationId && Collab.enabled()) {
      const access = await Collab.resolveAccess(file.conversationId, userId);
      const authorIds = [...Collab.getAuthorIds(access.ownerConvo), userId];
      if (access.role != null && access.shared && authorIds.includes(String(file.user))) {
        req.fileAccess = { file };
        return next();
      }
    }

    /** Generated images and chat uploads carry no conversation id: the message they are
     * attached to in a shared conversation is the claim on them, for every participant. */
    if (sameTenant && Collab.enabled()) {
      const filepath = typeof file.filepath === 'string' ? file.filepath : undefined;
      const shared = await Collab.sharedFileAccess({
        userId,
        ownerId: file.user == null ? undefined : String(file.user),
        fileId,
        filepaths: [...new Set([filepath, filepath?.split('?')[0]])].filter(Boolean),
      });
      if (shared) {
        req.fileAccess = { file };
        return next();
      }
    }

    logger.warn(
      `[fileAccess] User ${userId} denied access to file ${fileId} (route ${req.originalUrl})`,
    );
    return denyFileAccess(res);
  } catch (error) {
    logger.error('[fileAccess] Error checking file access:', error);
    return res.status(500).json({
      error: 'Internal Server Error',
      message: 'Failed to check file access permissions',
    });
  }
};

module.exports = {
  fileAccess,
};
