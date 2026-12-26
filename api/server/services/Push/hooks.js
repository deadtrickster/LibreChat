/**
 * What a saved message earns in a shared conversation: a mention of someone is a mention, any
 * other message is the chat's own traffic, and the reader looking at that chat hears neither.
 * Runs off the save path, like the live bus and the persona floor.
 *
 * A letibot card earns nothing as a message: it is announced once by its own `card-opened` event.
 * A system line or an error is not news either.
 */
const mongoose = require('mongoose');
const { resolveMentions } = require('librechat-data-provider');
const { cardOpenedNotification, letibotEvents, LETIBOT_CARD_OPENED } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { getPush } = require('./service');
const Collab = require('~/server/services/Collab');

const PREVIEW_LIMIT = 140;
const DEFAULT_TITLE = 'New message';

function messageText(message) {
  if (typeof message.text === 'string' && message.text.trim() !== '') {
    return message.text;
  }
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
      .join('\n');
  }
  return '';
}

/** One line of what the message says: fences and markdown noise dropped, cut to a lock screen. */
function preview(text) {
  const flat = String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= PREVIEW_LIMIT) {
    return flat;
  }
  return `${flat.slice(0, PREVIEW_LIMIT - 1)}…`;
}

function ignored(message) {
  if (!message || !message.conversationId) {
    return true;
  }
  if (
    message.metadata?.letibotDecisionId ||
    message.metadata?.letibotReqId ||
    message.metadata?.collabSystem
  ) {
    return true;
  }
  if (message.sender === 'System' || message.error === true) {
    return true;
  }
  return false;
}

/** The owner's document marks a shared conversation; a private chat has no `collabOwner`. */
async function sharedConversation(conversationId) {
  const Conversation = mongoose.models?.Conversation;
  if (!Conversation) {
    return null;
  }
  return Conversation.findOne(
    { conversationId, collabOwner: { $exists: true, $ne: null } },
    'title',
  ).lean();
}

/** Whose words the notification quotes: a member's name, or the persona or assistant that replied. */
function authorNameOf(message, author) {
  if (message.isCreatedByUser) {
    return author?.name || author?.username || 'Someone';
  }
  return typeof message.sender === 'string' && message.sender !== 'User'
    ? message.sender
    : 'Assistant';
}

/**
 * Tells every other person in a shared conversation that something was said, unless they are
 * looking at it. Returns one result per person notified, or null when there was nobody to tell.
 */
async function notifySavedMessage(message, { push = getPush() } = {}) {
  if (!push.isEnabled() || ignored(message)) {
    return null;
  }
  if (typeof Collab.enabled !== 'function' || !Collab.enabled()) {
    return null;
  }
  const conversation = await sharedConversation(message.conversationId);
  if (!conversation) {
    return null;
  }
  const members = (await Collab.listMembers(message.conversationId)) ?? [];
  const people = members.filter(
    (member) => member && member.userId && (member.role === 'owner' || member.role === 'member'),
  );
  if (people.length === 0) {
    return null;
  }

  const text = messageText(message);
  const mentioned = new Set(
    resolveMentions(text, {
      people: people.map((person) => ({
        userId: String(person.userId),
        name: person.name,
        username: person.username,
      })),
    }).people.map((person) => String(person.userId)),
  );

  const authorId = message.isCreatedByUser ? String(message.user ?? '') : '';
  const author = people.find((person) => String(person.userId) === authorId);
  const authorName = authorNameOf(message, author);
  const title = (conversation.title || DEFAULT_TITLE).trim();
  const body = preview(text) || DEFAULT_TITLE;
  const results = [];

  for (const person of people) {
    const userId = String(person.userId);
    if (message.isCreatedByUser && userId === authorId) {
      continue;
    }
    const kind = mentioned.has(userId) ? 'mention' : 'shared_chat';
    results.push(
      await push.notifyUser(userId, {
        kind,
        title: kind === 'mention' ? `${authorName} mentioned you` : title,
        body: `${authorName}: ${body}`,
        url: `/c/${message.conversationId}`,
        /* A burst of chat in one conversation is one notification; a mention keeps its own so
         * later chatter cannot replace it. */
        tag: kind === 'mention' ? `mention:${message.conversationId}` : message.conversationId,
        conversationId: message.conversationId,
      }),
    );
  }
  return results;
}

/** An opened letibot card tells its user's devices once, wherever in this process the card landed. */
async function notifyCardOpened(event, { push = getPush() } = {}) {
  if (!event?.userId || !event?.conversationId || !push.isEnabled()) {
    return null;
  }
  return push.notifyUser(event.userId, cardOpenedNotification(event));
}

let hearingCards = false;

/** One listener per process, whoever else subscribes to the bus (the browser's event stream does). */
function hearCards() {
  if (hearingCards) {
    return;
  }
  hearingCards = true;
  letibotEvents.on(LETIBOT_CARD_OPENED, (event) => {
    notifyCardOpened(event).catch((error) =>
      logger.warn('[push] card notification failed', error?.message),
    );
  });
}

/** Feeds every saved message, and every opened letibot card, to the notifier. */
function installPushHooks(methods) {
  hearCards();
  if (!methods || typeof methods.saveMessage !== 'function' || methods.saveMessage.__pushHook) {
    return methods;
  }
  const saveMessage = methods.saveMessage;
  const wrapped = async function (ctx, params, metadata) {
    const saved = await saveMessage.call(this, ctx, params, metadata);
    if (saved) {
      const message = {
        ...params,
        ...(typeof saved.toObject === 'function' ? saved.toObject() : saved),
      };
      setImmediate(() => {
        notifySavedMessage(message).catch((error) =>
          logger.warn('[push] notification failed', error?.message),
        );
      });
    }
    return saved;
  };
  wrapped.__pushHook = true;
  methods.saveMessage = wrapped;
  return methods;
}

module.exports = {
  hearCards,
  installPushHooks,
  notifyCardOpened,
  notifySavedMessage,
  preview,
  ignored,
};
