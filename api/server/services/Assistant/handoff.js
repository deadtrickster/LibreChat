/**
 * Tier 2 for now: the request is queued in `assistant_handoffs` and shown as a work card in the
 * Assistant chat. Running it in the person's long-lived letibot session is AS5, which drains
 * this queue in order.
 */
const mongoose = require('mongoose');

const schema = new mongoose.Schema(
  {
    user: { type: String, required: true },
    task: { type: String, required: true },
    title: { type: String, default: null },
    state: {
      type: String,
      enum: ['queued', 'running', 'done', 'failed', 'cancelled'],
      default: 'queued',
    },
    source: {
      conversationId: String,
      messageId: String,
      via: String,
    },
  },
  { collection: 'assistant_handoffs', timestamps: true },
);
schema.index({ user: 1, state: 1, createdAt: 1 });

const model = () => mongoose.models.AssistantHandoff ?? mongoose.model('AssistantHandoff', schema);

const titleOf = (task) => {
  const words = String(task).replace(/\s+/g, ' ').trim().split(' ');
  return words.slice(0, 8).join(' ') + (words.length > 8 ? '…' : '');
};

async function queueHandoff(userId, { task, title, source = {} }) {
  const text = String(task ?? '')
    .trim()
    .slice(0, 4000);
  if (!text) {
    throw Object.assign(new Error('A handoff needs a task'), { status: 400 });
  }
  const doc = await model().create({
    user: String(userId),
    task: text,
    title: title ? String(title).slice(0, 120) : titleOf(text),
    source,
  });
  const queuedAhead = await model().countDocuments({
    user: String(userId),
    state: { $in: ['queued', 'running'] },
    _id: { $ne: doc._id },
  });
  return { id: String(doc._id), title: doc.title, state: doc.state, queuedAhead };
}

async function latest(userId) {
  return model()
    .findOne({ user: String(userId) })
    .sort({ createdAt: -1 })
    .lean();
}

async function list(userId, { limit = 20 } = {}) {
  const rows = await model()
    .find({ user: String(userId) })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
  return rows.map((r) => ({
    id: String(r._id),
    title: r.title,
    state: r.state,
    createdAt: r.createdAt,
  }));
}

module.exports = { model, queueHandoff, latest, list };
