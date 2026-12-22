const path = require('path');
const { logger, runAsSystem } = require('@librechat/data-schemas');

require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
const connect = require('./connect');

/**
 * One-off cleanup of the messages `POST /api/letibot/notify` used to write.
 *
 * Until the route stopped turning a pushed card into a chat message, every card head-api pushed —
 * a board question of another seat included — landed as an assistant row in the conversation and
 * stamped it as having a new reply. Those rows are junk now: the card itself lives in head-api and
 * shows in the dock. This prints them per conversation and, with `--apply`, deletes them and moves
 * the conversation's reply pointer off the row it named.
 *
 * Run it inside the api container:
 *   node config/letibot-cleanup-notify-messages.js            # dry run, the default
 *   node config/letibot-cleanup-notify-messages.js --apply
 *   node config/letibot-cleanup-notify-messages.js --endpoint=letibot --apply
 */

const DEFAULT_ENDPOINT = 'letibot';

/**
 * How the route saved the row, exactly: an assistant message on the notify endpoint carrying the
 * decision id only that route wrote. A card that arrived inside a completion is saved by the
 * completion path and carries no decision id, so it is never matched here.
 */
function notifyMessageFilter(endpoint = DEFAULT_ENDPOINT) {
  return {
    isCreatedByUser: false,
    sender: 'Assistant',
    endpoint,
    'metadata.letibotDecisionId': { $exists: true },
  };
}

/** One conversation's rows, and what its reply pointer needs once they are gone. */
async function planConversation({ Message, Conversation }, conversationId, user, messageIds) {
  const conversation = await Conversation.findOne({ conversationId })
    .select('title lastResponseMessageId')
    .lean();
  const pointed = conversation?.lastResponseMessageId;
  const named = pointed != null && messageIds.includes(pointed);
  const newest = named
    ? await Message.findOne({
        conversationId,
        isCreatedByUser: false,
        messageId: { $nin: messageIds },
      })
        .select('messageId createdAt')
        .sort({ createdAt: -1 })
        .lean()
    : null;
  return {
    conversationId,
    user,
    messageIds,
    title: conversation?.title ?? '',
    lastResponseMessageId: pointed ?? null,
    // Only a pointer naming a deleted row needs moving; `undefined` means leave it alone.
    repointTo: named ? (newest?.messageId ?? null) : undefined,
    repointAt: named ? (newest?.createdAt ?? null) : undefined,
  };
}

/** Every conversation holding such a row, oldest row first. */
async function planNotifyMessageCleanup({ endpoint = DEFAULT_ENDPOINT } = {}) {
  const models = require('~/db/models');
  const found = await models.Message.find(notifyMessageFilter(endpoint))
    .select('messageId conversationId user createdAt')
    .sort({ createdAt: 1 })
    .lean();

  const grouped = new Map();
  for (const row of found) {
    const entry = grouped.get(row.conversationId);
    if (entry) {
      entry.ids.push(row.messageId);
    } else {
      grouped.set(row.conversationId, { user: row.user, ids: [row.messageId] });
    }
  }

  const plans = [];
  for (const [conversationId, entry] of grouped) {
    plans.push(await planConversation(models, conversationId, entry.user, entry.ids));
  }
  return plans;
}

/**
 * Delete the rows, then move each conversation's reply stamp off a row it named: to the newest
 * reply still there, or unset when none is left — with no reply there is nothing unread to read.
 */
async function applyNotifyMessageCleanup({ endpoint = DEFAULT_ENDPOINT } = {}) {
  const { Message, Conversation } = require('~/db/models');
  const plans = await planNotifyMessageCleanup({ endpoint });
  let deleted = 0;
  for (const plan of plans) {
    const result = await Message.deleteMany({
      conversationId: plan.conversationId,
      messageId: { $in: plan.messageIds },
    });
    deleted += result.deletedCount ?? 0;
    if (plan.repointTo === undefined) {
      continue;
    }
    const update = plan.repointTo
      ? {
          $set: {
            lastResponseMessageId: plan.repointTo,
            lastResponseAt: plan.repointAt ?? new Date(),
          },
        }
      : {
          $unset: { lastResponseMessageId: '', lastResponseAt: '' },
          $set: { lastSeenAt: new Date() },
        };
    await Conversation.updateOne({ conversationId: plan.conversationId }, update, {
      timestamps: false,
    });
  }
  return { plans, deleted, endpoint };
}

function formatPlan(plan) {
  const rows = plan.messageIds.length === 1 ? '1 message' : `${plan.messageIds.length} messages`;
  const who = plan.title || plan.conversationId;
  if (plan.repointTo === undefined) {
    return `  ${who} (${plan.conversationId}) — ${rows}`;
  }
  if (plan.repointTo === null) {
    return `  ${who} (${plan.conversationId}) — ${rows}, no reply left: the reply stamp clears`;
  }
  return `  ${who} (${plan.conversationId}) — ${rows}, reply pointer → ${plan.repointTo}`;
}

async function main(argv = []) {
  const apply = argv.includes('--apply');
  const endpointArg = argv.find((arg) => arg.startsWith('--endpoint='));
  const endpoint = endpointArg ? endpointArg.slice('--endpoint='.length) : DEFAULT_ENDPOINT;
  await connect();
  const result = apply
    ? await applyNotifyMessageCleanup({ endpoint })
    : { plans: await planNotifyMessageCleanup({ endpoint }), deleted: 0 };
  const total = result.plans.reduce((sum, plan) => sum + plan.messageIds.length, 0);

  console.log(`letibot card messages written by the old notify route (endpoint "${endpoint}")`);
  for (const plan of result.plans) {
    console.log(formatPlan(plan));
  }
  if (total === 0) {
    console.log('  none');
  }
  const conversations =
    result.plans.length === 1 ? '1 conversation' : `${result.plans.length} conversations`;
  const rows = total === 1 ? '1 message' : `${total} messages`;
  const gone = result.deleted === 1 ? '1 deleted' : `${result.deleted} deleted`;
  const outcome = apply ? `, ${gone}` : ' (dry run: nothing deleted — re-run with --apply)';
  console.log(`\n${rows} in ${conversations}${outcome}`);
  logger.info('[letibot-cleanup] notify card messages', {
    endpoint,
    apply,
    total,
    deleted: result.deleted,
  });
  return result;
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then(() => process.exit(0))
    .catch((error) => {
      console.error('letibot notify message cleanup failed:', error);
      process.exit(1);
    });
}

module.exports = {
  notifyMessageFilter,
  planNotifyMessageCleanup: (options) => runAsSystem(() => planNotifyMessageCleanup(options)),
  applyNotifyMessageCleanup: (options) => runAsSystem(() => applyNotifyMessageCleanup(options)),
  main,
};
