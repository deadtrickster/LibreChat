/**
 * The server's half of each selectable type: load one piece of content from its message,
 * describe a selected element, apply an edit and re-anchor a ref onto the new version. A type
 * the server does not know is described by the label it was selected under and cannot be edited.
 */
const {
  MERMAID_OPS,
  applyMermaidEdits,
  describeMermaidElement,
  mermaidFence,
  mermaidHeading,
  messagePartText,
  parseElementPath,
  parseProposalMeta,
  proposalKindLabel,
  proposalSelectable,
  reanchorMermaidRef,
  SVG_OPS,
  applySvgEdits,
  describeSvgElement,
  reanchorSvgPath,
  svgFence,
  svgHeading,
} = require('librechat-data-provider');

const types = new Map();

/** Registers a type's server half: `{ load, describe, heading, ops, apply, reanchor }`. */
function registerServerType(type, impl) {
  types.set(type, impl);
}

const getServerType = (type) => types.get(type) ?? null;

const metaOf = (message) =>
  message?.metadata && typeof message.metadata === 'object' ? message.metadata : {};

/* ---------- mermaid: versions after v1 live in metadata.mermaidVersions["<part>:<block>"] ---------- */

const mermaidSlot = (container) => `${container.part}:${container.block ?? 0}`;

registerServerType('mermaid', {
  ops: MERMAID_OPS,
  load(message, container) {
    const v1 = mermaidFence(messagePartText(message, container.part), container.block ?? 0);
    if (v1 == null) {
      return null;
    }
    const slot = mermaidSlot(container);
    const stored = metaOf(message).mermaidVersions?.[slot];
    const versions = Array.isArray(stored?.versions) ? stored.versions : [];
    const latest = versions[versions.length - 1];
    return {
      type: 'mermaid',
      container,
      v1,
      versions,
      version: versions.length + 1,
      text: latest?.text ?? v1,
      /** The metadata that stores `versions` in place of the current list. */
      withVersions: (next) => ({
        ...metaOf(message),
        mermaidVersions: { ...(metaOf(message).mermaidVersions ?? {}), [slot]: { versions: next } },
      }),
    };
  },
  heading: (doc) => mermaidHeading(doc.text),
  describe(doc, entry) {
    return describeMermaidElement(doc.text, entry.ref, entry.label);
  },
  apply: (doc, edits, selected) => {
    const result = applyMermaidEdits(doc.text, edits, selected);
    return { text: result.source, changed: result.changed, also: result.also };
  },
  reanchor: (ref, doc, label) => reanchorMermaidRef(ref, doc.text, doc.version, label),
});

/* ---------- svg: versions after v1 live in metadata.svgVersions["<part>:<block>"] ---------- */

let svgWindow = null;
/** jsdom's parser, made once: the svg type edits a DOM, here as in the page. */
const svgParser = {
  parse: (source) => {
    svgWindow ??= new (require('jsdom').JSDOM)('').window;
    return new svgWindow.DOMParser().parseFromString(source, 'image/svg+xml');
  },
  serialize: (node) => new svgWindow.XMLSerializer().serializeToString(node),
};

registerServerType('svg', {
  ops: SVG_OPS,
  load(message, container) {
    const v1 = svgFence(messagePartText(message, container.part), container.block ?? 0);
    if (v1 == null) {
      return null;
    }
    const slot = mermaidSlot(container);
    const stored = metaOf(message).svgVersions?.[slot];
    const versions = Array.isArray(stored?.versions) ? stored.versions : [];
    const latest = versions[versions.length - 1];
    return {
      type: 'svg',
      container,
      v1,
      versions,
      version: versions.length + 1,
      text: latest?.text ?? v1,
      withVersions: (next) => ({
        ...metaOf(message),
        svgVersions: { ...(metaOf(message).svgVersions ?? {}), [slot]: { versions: next } },
      }),
    };
  },
  heading: (doc) => svgHeading(doc.text, svgParser),
  describe: (doc, entry) => describeSvgElement(doc.text, entry.ref.path, svgParser),
  apply: (doc, edits) => {
    const result = applySvgEdits(doc.text, edits, svgParser);
    return { text: result.source, changed: result.changed };
  },
  reanchor: (ref, doc) =>
    reanchorSvgPath(doc.text, ref.path, svgParser) ? { ...ref, version: doc.version } : 'stale',
});

/* ---------- proposals: versions after v1 live in metadata.proposals[id].versions ---------- */

const PROPOSAL_FENCE = /^ {0,3}(`{3,}|~{3,})proposal\b([^\n]*)\n([\s\S]*?)\n {0,3}\1[ \t]*$/gm;

function proposalFence(text, id) {
  for (const match of text.matchAll(PROPOSAL_FENCE)) {
    const info = parseProposalMeta(match[2]);
    if ((info.id ?? 'p1') === id) {
      return { info, body: match[3] };
    }
  }
  return null;
}

registerServerType('proposal', {
  ops: proposalSelectable.ops,
  load(message, container, local) {
    if (!local) {
      return null;
    }
    const fence = proposalFence(messagePartText(message, container.part), local);
    if (!fence) {
      return null;
    }
    const stored = metaOf(message).proposals?.[local];
    const versions = Array.isArray(stored?.versions)
      ? stored.versions.filter((one) => typeof one === 'string')
      : [];
    const version = Number.isInteger(stored?.current) ? stored.current : versions.length + 1;
    const text = version === 1 ? fence.body : (versions[version - 2] ?? fence.body);
    return {
      type: 'proposal',
      container,
      local,
      kind: fence.info.kind,
      title: fence.info.title,
      version,
      text,
      versions,
      latest: versions.length + 1,
      withText: (nextText) => ({
        ...metaOf(message),
        proposals: {
          ...(metaOf(message).proposals ?? {}),
          [local]: {
            kind: fence.info.kind,
            versions: [...versions, nextText],
            current: versions.length + 2,
          },
        },
      }),
    };
  },
  heading: (doc) => {
    const name = doc.title || `${proposalKindLabel(doc.kind)} ${doc.local}`;
    return { name, title: `proposal ${doc.local} "${name}" (${doc.kind})` };
  },
  describe(doc, entry) {
    const pdoc = {
      message: doc.container.message,
      part: doc.container.part,
      id: doc.local,
      kind: doc.kind,
      version: doc.version,
      text: doc.text,
    };
    const moved = proposalSelectable.reanchor(entry.ref, pdoc, pdoc);
    if (moved === 'stale') {
      return null;
    }
    const element = proposalSelectable.describe(pdoc, moved);
    if (!element) {
      return null;
    }
    const lines = element.props.text?.split('\n') ?? [];
    const first = /\/span\/L(\d+)-L\d+$/.exec(moved.path);
    const offset = first ? Number(first[1]) : 1;
    return {
      kind: 'span',
      label: element.label,
      excerpt: lines.slice(0, 12).map((line, i) => [offset + i, line]),
    };
  },
  apply(doc, edits) {
    const pdoc = {
      message: doc.container.message,
      part: doc.container.part,
      id: doc.local,
      kind: doc.kind,
      version: doc.version,
      text: doc.text,
    };
    const local = (path) =>
      path && !path.startsWith(`${doc.local}/`) ? `${doc.local}/${path}` : path;
    const result = proposalSelectable.apply(
      pdoc,
      edits.map((edit) => ({ op: edit.op, path: local(edit.path), text: edit.text ?? '' })),
    );
    return { text: result.doc.text, changed: result.changed, also: [] };
  },
  reanchor(ref, doc) {
    const pdoc = {
      message: doc.container.message,
      part: doc.container.part,
      id: doc.local,
      kind: doc.kind,
      version: doc.version,
      text: doc.text,
    };
    return proposalSelectable.reanchor(ref, pdoc, pdoc);
  },
});

/** The local prefix of a ref's path (a proposal id), if any. */
const localOf = (ref) => parseElementPath(ref.path)?.local;

/* CAD registers itself here: its half calls cad-mcp's tools, which the other types never do. */
require('./cadType').registerCadServerType(registerServerType);

module.exports = { registerServerType, getServerType, localOf };
