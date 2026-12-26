import { logger } from '@librechat/data-schemas';
import {
  STATEFUL_CODE_ENVIRONMENTS,
  resolveAllowedStatefulCodeEnvironments,
} from 'librechat-data-provider';
import type { StatefulCodeEnvironment } from 'librechat-data-provider';
import type { IUser } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';

export const MAX_QUIET_CHAT_ARCHIVE_DAYS = 365;

interface UserPreferencesBody {
  statefulCodeEnvironment?: unknown;
  quietChatArchiveDays?: unknown;
}

function isStatefulCodeEnvironment(value: unknown): value is StatefulCodeEnvironment {
  return (
    typeof value === 'string' &&
    STATEFUL_CODE_ENVIRONMENTS.some((environment) => environment === value)
  );
}

function isQuietChatArchiveDays(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_QUIET_CHAT_ARCHIVE_DAYS
  );
}

type UserPreferencesRequest = Omit<ServerRequest, 'body' | 'user'> & {
  body: UserPreferencesBody;
  user?: IUser;
};

export interface UserPreferencesHandlerDeps {
  updateStatefulCodeEnvironment: (
    userId: string,
    environment: StatefulCodeEnvironment,
  ) => Promise<IUser | null>;
  updateQuietChatArchiveDays: (userId: string, days: number) => Promise<IUser | null>;
}

/**
 * Partial update: each preference present in the body is validated and written, and the
 * answer names only what this request changed so a caller never reads back someone else's.
 */
export function createUserPreferencesHandler(
  deps: UserPreferencesHandlerDeps,
): (req: UserPreferencesRequest, res: Response) => Promise<Response> {
  return async (req: UserPreferencesRequest, res: Response): Promise<Response> => {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const body = (req.body ?? {}) as UserPreferencesBody;
    const hasEnvironment = body.statefulCodeEnvironment !== undefined;
    const hasArchiveDays = body.quietChatArchiveDays !== undefined;
    if (!hasEnvironment && !hasArchiveDays) {
      return res.status(400).json({
        message: 'Provide statefulCodeEnvironment or quietChatArchiveDays',
      });
    }

    let environment: StatefulCodeEnvironment | undefined;
    if (hasEnvironment) {
      if (!isStatefulCodeEnvironment(body.statefulCodeEnvironment)) {
        return res.status(400).json({
          message: `statefulCodeEnvironment must be one of: ${STATEFUL_CODE_ENVIRONMENTS.join(', ')}`,
        });
      }
      const allowedEnvironments = resolveAllowedStatefulCodeEnvironments(
        req.config?.endpoints?.agents?.statefulCodeSessions?.allowedEnvironments,
      );
      if (!allowedEnvironments.includes(body.statefulCodeEnvironment)) {
        return res.status(403).json({
          message: `statefulCodeEnvironment is not allowed by this deployment: ${body.statefulCodeEnvironment}`,
        });
      }
      environment = body.statefulCodeEnvironment;
    }

    let archiveDays: number | undefined;
    if (hasArchiveDays) {
      if (!isQuietChatArchiveDays(body.quietChatArchiveDays)) {
        return res.status(400).json({
          message: `quietChatArchiveDays must be an integer between 0 and ${MAX_QUIET_CHAT_ARCHIVE_DAYS}`,
        });
      }
      archiveDays = body.quietChatArchiveDays;
    }

    try {
      let updatedUser: IUser | null = null;
      if (environment != null) {
        updatedUser = await deps.updateStatefulCodeEnvironment(userId, environment);
      }
      if (archiveDays != null) {
        const updated = await deps.updateQuietChatArchiveDays(userId, archiveDays);
        updatedUser = updated ?? updatedUser;
      }
      if (!updatedUser) {
        return res.status(404).json({ message: 'User not found' });
      }

      const preferences: Record<string, unknown> = {};
      if (environment != null) {
        preferences.statefulCodeEnvironment =
          updatedUser.personalization?.statefulCodeEnvironment ?? environment;
      }
      if (archiveDays != null) {
        preferences.quietChatArchiveDays =
          updatedUser.personalization?.quietChatArchiveDays ?? archiveDays;
      }

      return res.status(200).json({ updated: true, preferences });
    } catch (error) {
      logger.error('[UserPreferences] Error updating preferences:', error);
      return res.status(500).json({ message: 'Failed to update user preferences' });
    }
  };
}
