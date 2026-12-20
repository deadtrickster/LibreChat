import { logger } from '@librechat/data-schemas';
import type { ConversationMethods } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ConversationListConfigReader } from './filters';
import type { ServerRequest } from '../types';
import {
  CONVERSATION_SORT_FIELDS,
  normalizeSortDirection,
  normalizeSortField,
  normalizeLimit,
  queryString,
} from '../utils/query';
import { isEnabled } from '../utils/common';

export interface ListConversationsDependencies {
  getConvosByCursor: ConversationMethods['getConvosByCursor'];
  refreshConvoImportanceScores: ConversationMethods['refreshConvoImportanceScores'];
  archiveQuietConvos: ConversationMethods['archiveQuietConvos'];
  resolveConversationListFilters: (
    query: ServerRequest['query'],
    getAppConfig: ConversationListConfigReader,
  ) => Promise<{ filters: Record<string, unknown>; error?: string }>;
  getAppConfig: ConversationListConfigReader;
}

const isValidProjectFilter = (projectId?: string): boolean =>
  !projectId || projectId === 'unassigned' || /^[a-f\d]{24}$/i.test(projectId);

/**
 * The sidebar list. Ranking and quiet-chat archival run here, lazily: there is no scheduler,
 * and a failure in either is logged without failing the page the user asked for.
 */
export function createListConversationsHandler(
  deps: ListConversationsDependencies,
): (req: ServerRequest, res: Response) => Promise<Response> {
  return async function listConversationsHandler(req: ServerRequest, res: Response) {
    const limit = normalizeLimit(req.query.limit);
    const cursor = queryString(req.query.cursor);
    const isArchived = isEnabled(queryString(req.query.isArchived));
    const pinned = isEnabled(queryString(req.query.pinned));
    const search = queryString(req.query.search)?.trim() || undefined;
    const sortBy = normalizeSortField(queryString(req.query.sortBy), {
      fields: CONVERSATION_SORT_FIELDS,
      fallback: 'updatedAt',
    });
    const sortDirection = normalizeSortDirection(queryString(req.query.sortDirection));
    const projectId = queryString(req.query.projectId);

    if (!isValidProjectFilter(projectId)) {
      return res.status(400).json({ error: 'projectId must be a valid project id or unassigned' });
    }

    const tags = req.query.tags
      ? (Array.isArray(req.query.tags) ? req.query.tags : [req.query.tags]).filter(
          (tag): tag is string => typeof tag === 'string',
        )
      : undefined;

    try {
      const { filters, error: filterError } = await deps.resolveConversationListFilters(
        req.query,
        deps.getAppConfig,
      );
      if (filterError) {
        return res.status(400).json({ error: filterError });
      }

      const userId = req.user?.id;
      if (!userId) {
        return res.status(401).json({ error: 'unauthorized' });
      }

      try {
        await deps.refreshConvoImportanceScores(userId);
      } catch (error) {
        logger.error('[listConversations] Importance refresh failed', error);
      }

      const quietDays = Number(req.user?.personalization?.quietChatArchiveDays ?? 0);
      if (Number.isInteger(quietDays) && quietDays > 0) {
        try {
          await deps.archiveQuietConvos(userId, quietDays);
        } catch (error) {
          logger.error('[listConversations] Quiet chat archive failed', error);
        }
      }

      const result = await deps.getConvosByCursor(userId, {
        cursor,
        limit,
        isArchived,
        pinned,
        tags,
        search,
        sortBy,
        sortDirection,
        projectId,
        ...filters,
      });
      return res.status(200).json(result);
    } catch (error) {
      logger.error('Error fetching conversations', error);
      return res.status(500).json({ error: 'Error fetching conversations' });
    }
  };
}
