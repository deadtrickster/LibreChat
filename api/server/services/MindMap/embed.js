/**
 * Summary embedders: an OpenAI-compatible /embeddings endpoint (MINDMAP_EMBEDDINGS_*, else the
 * RAG API's OpenAI settings), otherwise a local hashed bag of words.
 */
const STOPWORDS = new Set(
  (
    'the and for are but not you your with this that have from they will would there their what ' +
    'about which when make like time just know take into year some could them than then look ' +
    'only come over also back after use two how our work first well way even new want because ' +
    "any these give most was were been has had did does can its it's i'm don't how why who " +
    'user assistant please thanks thank help need using used get got let should here very more'
  ).split(/\s+/),
);

function tokens(text) {
  return (
    String(text ?? '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu) ?? []
  ).filter((t) => !STOPWORDS.has(t));
}

function hash(token) {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function lexicalEmbedder(dims = 512) {
  return {
    id: `lexical-${dims}`,
    threshold: 0.2,
    relatedThreshold: 0.08,
    async embed(texts) {
      return texts.map((text) => {
        const v = new Array(dims).fill(0);
        for (const token of tokens(text)) {
          const h = hash(token);
          v[h % dims] += h & 0x80000000 ? 1 : -1;
        }
        const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
        return n === 0 ? v : v.map((x) => x / n);
      });
    },
  };
}

function openAiEmbedder({ url, apiKey, model, batchSize = 64 }) {
  const base = url.replace(/\/+$/, '');
  return {
    id: `openai:${model}`,
    threshold: 0.55,
    relatedThreshold: 0.35,
    async embed(texts) {
      const out = [];
      for (let i = 0; i < texts.length; i += batchSize) {
        const input = texts.slice(i, i + batchSize);
        const res = await fetch(`${base}/embeddings`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify({ model, input }),
        });
        if (!res.ok) {
          throw new Error(`embeddings request failed: ${res.status}`);
        }
        const body = await res.json();
        const data = [...(body?.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        if (data.length !== input.length) {
          throw new Error('embeddings response size mismatch');
        }
        out.push(...data.map((d) => d.embedding));
      }
      return out;
    },
  };
}

/** Picks the embedder from env; thresholds can be overridden for any of them. */
function resolveEmbedder(env = process.env) {
  let embedder;
  const model = env.MINDMAP_EMBEDDINGS_MODEL?.trim();
  if (env.MINDMAP_EMBEDDINGS_URL?.trim()) {
    embedder = openAiEmbedder({
      url: env.MINDMAP_EMBEDDINGS_URL.trim(),
      apiKey: env.MINDMAP_EMBEDDINGS_API_KEY?.trim(),
      model: model || 'text-embedding-3-small',
    });
  } else if (
    (env.EMBEDDINGS_PROVIDER ?? 'openai') === 'openai' &&
    (env.RAG_OPENAI_BASEURL || env.RAG_OPENAI_API_KEY) &&
    env.MINDMAP_EMBEDDINGS !== 'lexical'
  ) {
    embedder = openAiEmbedder({
      url: env.RAG_OPENAI_BASEURL?.trim() || 'https://api.openai.com/v1',
      apiKey: env.RAG_OPENAI_API_KEY || env.OPENAI_API_KEY,
      model: model || env.EMBEDDINGS_MODEL?.trim() || 'text-embedding-3-small',
    });
  } else {
    embedder = lexicalEmbedder();
  }
  const threshold = Number(env.MINDMAP_TOPIC_THRESHOLD);
  if (Number.isFinite(threshold) && threshold > 0) {
    embedder.threshold = threshold;
    embedder.relatedThreshold = Math.min(embedder.relatedThreshold, threshold * 0.6);
  }
  return embedder;
}

module.exports = { lexicalEmbedder, openAiEmbedder, resolveEmbedder, tokens };
