/**
 * Conversation summaries and topic names: a model on MINDMAP_SUMMARY_ENDPOINT, resolved with
 * the owner's keys as title generation does, or an extractive fallback with no model.
 */
const { logger } = require('@librechat/data-schemas');

const MAX_TRANSCRIPT = 12000;

function messageText(message) {
  if (typeof message?.text === 'string' && message.text.trim()) {
    return message.text.trim();
  }
  if (!Array.isArray(message?.content)) {
    return '';
  }
  return message.content
    .filter((part) => part?.type === 'text')
    .map((part) => (typeof part.text === 'string' ? part.text : (part.text?.value ?? '')))
    .join('\n')
    .trim();
}

/** Role-tagged transcript; keeps the head and tail when it is too long. */
function transcript(messages, max = MAX_TRANSCRIPT) {
  const lines = messages
    .map((m) => ({
      role: m.isCreatedByUser ? 'User' : m.sender || 'Assistant',
      text: messageText(m),
    }))
    .filter((m) => m.text)
    .map((m) => `${m.role}: ${m.text}`);
  const full = lines.join('\n\n');
  if (full.length <= max) {
    return full;
  }
  const half = Math.floor(max / 2);
  return `${full.slice(0, half)}\n\n[...]\n\n${full.slice(-half)}`;
}

function clip(text, n) {
  const s = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** First JSON object or array in a model reply, or null. */
function parseJson(text) {
  const s = String(text ?? '');
  const start = s.search(/[[{]/);
  if (start < 0) {
    return null;
  }
  const close = s[start] === '{' ? '}' : ']';
  const end = s.lastIndexOf(close);
  if (end <= start) {
    return null;
  }
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

function extractiveSummariser() {
  return {
    id: 'extractive',
    async summarise({ conversation, messages }) {
      const asks = messages
        .filter((m) => m.isCreatedByUser)
        .map(messageText)
        .filter(Boolean);
      const title = conversation.title || 'Untitled';
      return {
        summary: clip(asks.length ? `${title}: ${asks[0]}` : title, 240),
        keyPoints: asks.slice(0, 3).map((a) => clip(a, 120)),
      };
    },
    async nameTopics({ clusters }) {
      return clusters.map((cluster) => ({
        name: clip(cluster.conversations[0]?.title || 'Topic', 60),
        summary: clip(cluster.conversations.map((c) => c.title).join('; '), 240),
      }));
    },
  };
}

async function resolveLlm(user, endpoint, model) {
  const { getProviderConfig } = require('@librechat/api');
  const { getAppConfig } = require('~/server/services/Config');
  const db = require('~/models');
  const appConfig = await getAppConfig({ role: user?.role, tenantId: user?.tenantId });
  const providerConfig = getProviderConfig({ provider: endpoint, appConfig });
  const options = await providerConfig.getOptions({
    req: { user, config: appConfig, body: {} },
    endpoint,
    model_parameters: { model },
    db: { getUserKey: db.getUserKey, getUserKeyValues: db.getUserKeyValues },
    /** A mind-map summary is built while nobody is reading it. */
    background: true,
  });
  const llmConfig = {
    ...options.llmConfig,
    provider: options.provider ?? providerConfig.overrideProvider ?? endpoint,
  };
  if (options.configOptions) {
    llmConfig.configuration = options.configOptions;
  }
  return llmConfig;
}

/** One non-streaming completion through the agents SDK, as the memory agent runs. */
async function complete(llmConfig, instructions, prompt, user) {
  const { Run } = require('@librechat/agents');
  const { HumanMessage } = require('@librechat/agents/langchain/messages');
  const run = await Run.create({
    runId: `mindmap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    graphConfig: {
      type: 'standard',
      llmConfig: { ...llmConfig, streaming: false, disableStreaming: true, maxRetries: 1 },
      tools: [],
      instructions,
    },
    returnContent: true,
  });
  const content = await run.processStream(
    { messages: [new HumanMessage(prompt)] },
    {
      runName: 'MindMapSummary',
      configurable: { user_id: String(user?.id ?? '') },
      streamMode: 'values',
      recursionLimit: 3,
      version: 'v2',
    },
  );
  return messageText({
    content: Array.isArray(content) ? content : [{ type: 'text', text: content }],
  });
}

const SUMMARY_INSTRUCTIONS =
  'You summarise one chat conversation for a personal mind map. Reply with JSON only: ' +
  '{"summary": "<one or two sentences, what the user worked on and the outcome>", ' +
  '"keyPoints": ["<at most 4 short points>"]}. Write in the language of the conversation.';

const TOPIC_INSTRUCTIONS =
  'You name topics in a personal mind map. Each numbered topic lists summaries of the ' +
  'conversations it groups. Reply with JSON only: an array with one object per topic, in ' +
  'order: [{"name": "<2-5 words>", "summary": "<one sentence on what ties them together>"}].';

function llmSummariser({ endpoint, model }) {
  const fallback = extractiveSummariser();
  return {
    id: `llm:${endpoint}:${model}`,
    async summarise({ user, conversation, messages }) {
      const llm = await resolveLlm(user, endpoint, model);
      const prompt = `Title: ${conversation.title || 'Untitled'}\n\n${transcript(messages)}`;
      const reply = parseJson(await complete(llm, SUMMARY_INSTRUCTIONS, prompt, user));
      if (!reply?.summary) {
        logger.warn('[MindMap] summary reply was not JSON; using the extractive summary');
        return fallback.summarise({ conversation, messages });
      }
      return {
        summary: clip(reply.summary, 400),
        keyPoints: (Array.isArray(reply.keyPoints) ? reply.keyPoints : [])
          .slice(0, 4)
          .map((p) => clip(p, 160)),
      };
    },
    async nameTopics({ user, clusters }) {
      const llm = await resolveLlm(user, endpoint, model);
      const prompt = clusters
        .map(
          (cluster, i) =>
            `Topic ${i + 1}:\n` +
            cluster.conversations.map((c) => `- ${c.title}: ${c.summary}`).join('\n'),
        )
        .join('\n\n');
      const reply = parseJson(await complete(llm, TOPIC_INSTRUCTIONS, prompt, user));
      const named = await fallback.nameTopics({ clusters });
      return named.map((base, i) => ({
        name: reply?.[i]?.name ? clip(reply[i].name, 60) : base.name,
        summary: reply?.[i]?.summary ? clip(reply[i].summary, 300) : base.summary,
      }));
    },
  };
}

function resolveSummariser(env = process.env) {
  const endpoint = env.MINDMAP_SUMMARY_ENDPOINT?.trim();
  const model = env.MINDMAP_SUMMARY_MODEL?.trim();
  return endpoint && model ? llmSummariser({ endpoint, model }) : extractiveSummariser();
}

module.exports = {
  transcript,
  parseJson,
  messageText,
  extractiveSummariser,
  llmSummariser,
  resolveSummariser,
};
