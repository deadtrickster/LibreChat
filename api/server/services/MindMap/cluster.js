/** Topic clustering over conversation-summary embeddings. Pure and deterministic. */

function dot(a, b) {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

function norm(a) {
  return Math.sqrt(dot(a, a));
}

function cosine(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) {
    return 0;
  }
  const n = norm(a) * norm(b);
  return n === 0 ? 0 : dot(a, b) / n;
}

function centroid(vectors) {
  if (vectors.length === 0) {
    return [];
  }
  const out = new Array(vectors[0].length).fill(0);
  for (const v of vectors) {
    for (let i = 0; i < out.length; i++) {
      out[i] += v[i] / vectors.length;
    }
  }
  return out;
}

/**
 * Average-linkage agglomerative clustering: merge the most similar pair while their mean
 * pairwise cosine is at least `threshold`. Items are `{ id, embedding }`; returns id groups,
 * largest first, ties by first id, so the same input always yields the same topics.
 */
function clusterItems(items, threshold) {
  const sorted = [...items].sort((a, b) => a.id.localeCompare(b.id));
  const sim = sorted.map((a) => sorted.map((b) => cosine(a.embedding, b.embedding)));
  let clusters = sorted.map((item, i) => ({ ids: [item.id], index: i, size: 1 }));
  /** linkage[i][j] holds the mean similarity between live clusters i and j */
  const linkage = sim.map((row) => [...row]);

  while (clusters.length > 1) {
    let best = null;
    for (let x = 0; x < clusters.length; x++) {
      for (let y = x + 1; y < clusters.length; y++) {
        const value = linkage[clusters[x].index][clusters[y].index];
        if (value >= threshold && (best == null || value > best.value + 1e-12)) {
          best = { x, y, value };
        }
      }
    }
    if (!best) {
      break;
    }
    const a = clusters[best.x];
    const b = clusters[best.y];
    for (const c of clusters) {
      if (c === a || c === b) {
        continue;
      }
      const merged =
        (linkage[a.index][c.index] * a.size + linkage[b.index][c.index] * b.size) /
        (a.size + b.size);
      linkage[a.index][c.index] = merged;
      linkage[c.index][a.index] = merged;
    }
    a.ids = [...a.ids, ...b.ids].sort();
    a.size += b.size;
    clusters = clusters.filter((c) => c !== b);
  }
  return clusters.map((c) => c.ids).sort((p, q) => q.length - p.length || (p[0] < q[0] ? -1 : 1));
}

function jaccard(a, b) {
  const setA = new Set(a);
  const shared = b.filter((x) => setA.has(x)).length;
  const union = new Set([...a, ...b]).size;
  return union === 0 ? 0 : shared / union;
}

/**
 * Builds topics from clusters: primary members, plus secondary mentions of conversations
 * close to another topic's centroid, and `related` topic pairs weighted by centroid
 * similarity and shared conversations (top `maxRelated` per topic).
 */
function buildTopics(items, groups, { threshold, relatedThreshold, maxRelated = 3 }) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const topics = groups.map((ids) => ({
    members: ids,
    centroid: centroid(ids.map((id) => byId.get(id).embedding)),
  }));
  for (const topic of topics) {
    topic.mentions = topic.members.map((id) => ({
      id,
      primary: true,
      weight: round(cosine(byId.get(id).embedding, topic.centroid)),
    }));
  }
  if (topics.length > 1) {
    for (const item of items) {
      for (const topic of topics) {
        if (topic.members.includes(item.id)) {
          continue;
        }
        const weight = cosine(item.embedding, topic.centroid);
        if (weight >= threshold) {
          topic.mentions.push({ id: item.id, primary: false, weight: round(weight) });
        }
      }
    }
  }

  const candidates = [];
  for (let i = 0; i < topics.length; i++) {
    for (let j = i + 1; j < topics.length; j++) {
      const similarity = cosine(topics[i].centroid, topics[j].centroid);
      const shared = jaccard(
        topics[i].mentions.map((m) => m.id),
        topics[j].mentions.map((m) => m.id),
      );
      const weight = round(0.7 * similarity + 0.3 * shared);
      if (weight >= relatedThreshold) {
        candidates.push({
          from: i,
          to: j,
          weight,
          similarity: round(similarity),
          shared: round(shared),
        });
      }
    }
  }
  candidates.sort((a, b) => b.weight - a.weight || a.from - b.from || a.to - b.to);
  const degree = new Array(topics.length).fill(0);
  const related = [];
  for (const edge of candidates) {
    if (degree[edge.from] < maxRelated && degree[edge.to] < maxRelated) {
      related.push(edge);
      degree[edge.from]++;
      degree[edge.to]++;
    }
  }
  return { topics, related };
}

function round(x) {
  return Math.round(x * 1000) / 1000;
}

module.exports = { cosine, centroid, clusterItems, buildTopics, jaccard };
