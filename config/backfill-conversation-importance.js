const path = require('path');
const mongoose = require('mongoose');
const {
  runAsSystem,
  tenantSafeBulkWrite,
  computeImportanceScore,
} = require('@librechat/data-schemas');
const models = require('@librechat/data-schemas').createModels(mongoose);
require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const { askQuestion, silentExit } = require('./helpers');
const connect = require('./connect');

const BATCH_SIZE = 200;

/**
 * One-off backfill of the conversation counters and importance score.
 *
 * The sidebar list refreshes scores lazily on its own request, bounded to a few hundred
 * rows at a time. This script does the whole collection in one pass, including archived
 * chats, so a fresh install ranks and archives correctly from the first request.
 *
 * Usage: node config/backfill-conversation-importance.js
 */
(async () => {
  await connect();

  console.purple('--------------------------');
  console.purple('Backfill Conversation Importance');
  console.purple('--------------------------');

  const Conversation = models.Conversation;
  const Message = models.Message;
  const total = await runAsSystem(() => Conversation.countDocuments({}));

  if (total === 0) {
    console.green('No conversations to backfill.');
    silentExit(0);
  }

  console.yellow(
    `Found ${total} conversation(s). Their counters and importance scores will be recomputed from their messages.`,
  );

  const confirm = await askQuestion('Are you sure you want to proceed? (y/n): ');
  if (confirm.toLowerCase() !== 'y') {
    console.yellow('Operation cancelled.');
    silentExit(0);
  }

  let updated = 0;
  try {
    await runAsSystem(async () => {
      const now = new Date();
      const cursor = Conversation.find({})
        .select('conversationId user pinned tags files updatedAt')
        .sort({ _id: 1 })
        .lean()
        .cursor();

      let batch = [];
      const flush = async (conversations) => {
        if (conversations.length === 0) {
          return;
        }
        const conversationIds = conversations.map((convo) => convo.conversationId);
        const grouped = await Message.aggregate([
          { $match: { conversationId: { $in: conversationIds } } },
          {
            $group: {
              _id: '$conversationId',
              userTurns: { $sum: { $cond: ['$isCreatedByUser', 1, 0] } },
              chars: {
                $sum: {
                  $cond: [{ $eq: [{ $type: '$text' }, 'string'] }, { $strLenCP: '$text' }, 0],
                },
              },
              attachments: {
                $sum: { $cond: [{ $isArray: '$files' }, { $size: '$files' }, 0] },
              },
            },
          },
        ]);
        const counts = new Map(grouped.map((row) => [row._id, row]));

        const operations = conversations.map((convo) => {
          const counted = counts.get(convo.conversationId);
          const userTurnCount = counted?.userTurns ?? 0;
          const totalCharCount = counted?.chars ?? 0;
          const attachmentCount =
            (counted?.attachments ?? 0) + (Array.isArray(convo.files) ? convo.files.length : 0);
          return {
            updateOne: {
              filter: { _id: convo._id },
              update: {
                $set: {
                  userTurnCount,
                  totalCharCount,
                  attachmentCount,
                  importanceScore: computeImportanceScore(
                    {
                      userTurnCount,
                      totalCharCount,
                      attachmentCount,
                      pinned: convo.pinned === true,
                      tagCount: convo.tags?.length ?? 0,
                      updatedAt: convo.updatedAt ?? now,
                    },
                    now,
                  ),
                  importanceScoredAt: now,
                },
              },
            },
          };
        });

        await tenantSafeBulkWrite(Conversation, operations, { ordered: false, timestamps: false });
        updated += operations.length;
      };

      for await (const convo of cursor) {
        batch.push(convo);
        if (batch.length >= BATCH_SIZE) {
          await flush(batch);
          batch = [];
        }
      }
      await flush(batch);
    });

    console.green(`Backfilled ${updated} conversation(s).`);
    silentExit(0);
  } catch (error) {
    console.red('Error while backfilling conversations:', error);
    silentExit(1);
  }
})();
