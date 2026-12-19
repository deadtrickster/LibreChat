/**
 * Publish an artifact panel's content to artifactd (a local self-hosted
 * artifact host) so the user can open it on any device.
 *
 * POST /api/artifacts/share { title, type, content, identifier, conversationId, messageId }
 * -> { url }
 *
 * The artifactd token never leaves the server: only ARTIFACTD_URL (a boolean)
 * is exposed through the startup config so the client knows to show the button.
 */
const crypto = require('crypto');
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { getConvo } = require('~/models');

const router = express.Router();

const PROJECT = 'librechat';
const ID_PREFIX = 'lc-';
/** artifactd's id regex is ^[a-z0-9][a-z0-9._-]{0,63}$ */
const MAX_ID_LENGTH = 64;
const CONVERSATION_TOKEN_LENGTH = 8;
const MAX_CONTENT_BYTES = 2 * 1024 * 1024;
const ARTIFACTD_TIMEOUT_MS = 30000;

/** The subset of artifact types the panel renders, folded to our five buckets. */
function normalizeType(type) {
  const value = String(type ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  switch (value) {
    case 'text/html':
    case 'html':
    case 'htm':
      return 'html';
    case 'application/vnd.react':
    case 'react':
    case 'tsx':
    case 'jsx':
    case 'text/tsx':
    case 'text/jsx':
      return 'react';
    case 'application/vnd.mermaid':
    case 'mermaid':
    case 'text/mermaid':
      return 'mermaid';
    case 'text/markdown':
    case 'markdown':
    case 'md':
      return 'markdown';
    case 'image/svg+xml':
    case 'svg':
      return 'svg';
    default:
      return 'text';
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** JSON safe to place inside a <script> element. */
function scriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028|\u2029/g, '\\u2028');
}

const REACT_IMPORT_MAP = {
  imports: {
    react: 'https://esm.sh/react@18.2.0',
    'react/jsx-runtime': 'https://esm.sh/react@18.2.0/jsx-runtime',
    'react-dom': 'https://esm.sh/react-dom@18.2.0?external=react',
    'react-dom/client': 'https://esm.sh/react-dom@18.2.0/client?external=react',
    'lucide-react': 'https://esm.sh/lucide-react@0.394.0?external=react',
    recharts: 'https://esm.sh/recharts@2.12.7?external=react,react-dom',
    three: 'https://esm.sh/three@0.160.0',
    'date-fns': 'https://esm.sh/date-fns@3.6.0',
    'react-day-picker': 'https://esm.sh/react-day-picker@8.10.1?external=react,date-fns',
  },
};

const UI_IMPORT_RE =
  /import\s+([^;'"]+?)\s+from\s+['"]\/(?:@\/)?components\/ui\/([a-z0-9-]+)['"];?/g;

/**
 * The preview resolves `/components/ui/<name>` to shadcn primitives from the
 * host bundle; a published page has no such bundle, so each import becomes a
 * `__ui` stub declaration in the shell (className still passes through).
 */
function inlineUiImports(source) {
  return source.replace(UI_IMPORT_RE, (_match, clause, name) => {
    const lines = [];
    const named = clause.match(/\{([^}]*)\}/);
    if (named) {
      const bindings = named[1]
        .split(',')
        .map((spec) => spec.trim())
        .filter(Boolean)
        .map((spec) => {
          const pair = spec.match(/^(\w+)\s+as\s+(\w+)$/);
          return pair ? `${pair[1]}: ${pair[2]}` : spec;
        });
      if (bindings.length > 0) {
        lines.push(`const { ${bindings.join(', ')} } = __ui('${name}');`);
      }
    }
    const rest = clause
      .replace(/\{[^}]*\}/, '')
      .replace(/,/g, '')
      .trim();
    if (rest) {
      lines.push(`const ${rest} = __uiDefault('${name}');`);
    }
    return lines.join('\n');
  });
}

function isRenderableReact(source) {
  return /\bexport\s+default\b/.test(source);
}

function renderReactHtml(source, title) {
  const code = scriptJson(inlineUiImports(source));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title || 'Artifact')}</title>
<script type="importmap">${scriptJson(REACT_IMPORT_MAP)}</script>
<script src="https://cdn.tailwindcss.com"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/babel-standalone/7.25.6/babel.min.js"></script>
<style>
html,body,#root{margin:0;min-height:100%}
body{background:#fff;color:#1c1c1e;font-family:-apple-system,"Segoe UI",Roboto,sans-serif}
@media(prefers-color-scheme:dark){body{background:#14161a;color:#e6e8ec}}
</style>
</head>
<body>
<div id="root"></div>
<script type="module">
import React from 'react';
import { createRoot } from 'react-dom/client';
const kebab = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const tags = { Button: 'button', Input: 'input', Textarea: 'textarea', Label: 'label', Badge: 'span' };
const uiComponent = (name) => {
  const Component = (props) => {
    const { children, className, ...rest } = props || {};
    const cls = ['ui-' + kebab(name), className].filter(Boolean).join(' ');
    return React.createElement(tags[name] || 'div', { className: cls, ...rest }, children);
  };
  Component.displayName = name;
  return Component;
};
globalThis.__ui = () => new Proxy({}, { get: (_target, prop) => uiComponent(String(prop)) });
globalThis.__uiDefault = (name) => uiComponent(name);
const source = ${code};
const root = document.getElementById('root');
try {
  const transformed = Babel.transform(source, {
    filename: 'App.tsx',
    presets: [['typescript'], ['react', { runtime: 'automatic' }]],
  });
  const url = URL.createObjectURL(new Blob([transformed.code], { type: 'text/javascript' }));
  const mod = await import(url);
  const Component = mod.default || Object.values(mod).find((value) => typeof value === 'function');
  if (!Component) {
    throw new Error('the artifact has no default export');
  }
  createRoot(root).render(React.createElement(Component));
} catch (err) {
  const pre = document.createElement('pre');
  pre.style.cssText = 'white-space:pre-wrap;padding:24px;font:14px/1.5 ui-monospace,Menlo,monospace';
  pre.textContent = 'Could not render the artifact: ' + (err && err.message ? err.message : err);
  root.replaceChildren(pre);
}
</script>
</body>
</html>`;
}

function renderMermaidHtml(source, title) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title || 'Diagram')}</title>
<style>
body{margin:0;padding:24px;display:flex;justify-content:center;background:#fff}
@media(prefers-color-scheme:dark){body{background:#14161a}}
.mermaid{max-width:100%}
</style>
<script src="https://cdnjs.cloudflare.com/ajax/libs/mermaid/10.9.1/mermaid.min.js"></script>
</head>
<body>
<pre class="mermaid">${escapeHtml(source)}</pre>
<script>mermaid.initialize({ startOnLoad: true, theme: 'default', securityLevel: 'strict' });</script>
</body>
</html>`;
}

/** artifact type -> the file(s) artifactd is asked to store. */
function artifactFiles(type, content, title) {
  const source = typeof content === 'string' ? content : '';
  switch (normalizeType(type)) {
    case 'html':
      return [{ name: 'index.html', content: source }];
    case 'react':
      return isRenderableReact(source)
        ? [{ name: 'index.html', content: renderReactHtml(source, title) }]
        : [{ name: 'App.tsx', content: source }];
    case 'mermaid':
      return [
        { name: 'index.html', content: renderMermaidHtml(source, title) },
        { name: 'diagram.mmd', content: source },
      ];
    case 'markdown':
      return [{ name: 'artifact.md', content: source }];
    case 'svg':
      return [{ name: 'artifact.svg', content: source }];
    default:
      return [{ name: 'artifact.txt', content: source }];
  }
}

function slugify(value, maxLength) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, Math.max(0, maxLength))
    .replace(/-+$/, '');
}

/** First 8 [a-z0-9] characters of the conversation id, so two conversations'
 *  artifacts with the same identifier stay two links. */
function conversationToken(conversationId, hashSource) {
  const token = String(conversationId ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, CONVERSATION_TOKEN_LENGTH);
  if (token) {
    return token;
  }
  return crypto
    .createHash('sha1')
    .update(String(hashSource ?? ''))
    .digest('hex')
    .slice(0, CONVERSATION_TOKEN_LENGTH);
}

/**
 * `lc-<slug(identifier)>-<conversation token>`, the CDC importer's scheme, so
 * one LibreChat artifact maps to one artifactd link and re-sharing updates it.
 * The identifier is client-supplied, so it is reduced to [a-z0-9-]; without
 * one, a hash of the content keeps the slug stable across re-shares.
 */
function buildArtifactId(identifier, conversationId, hashSource) {
  const room = MAX_ID_LENGTH - ID_PREFIX.length - 1 - CONVERSATION_TOKEN_LENGTH;
  const digest = crypto
    .createHash('sha1')
    .update(String(hashSource ?? ''))
    .digest('hex');
  const slug = slugify(identifier, room) || digest.slice(0, 12);
  return `${ID_PREFIX}${slug}-${conversationToken(conversationId, hashSource)}`;
}

function buildPublishMeta({ title, identifier, conversationId, tags, files, hashSource }) {
  const cleanTitle = String(title ?? '').trim();
  const cleanTags = Array.isArray(tags)
    ? tags.map((tag) => String(tag ?? '').trim()).filter(Boolean)
    : [];
  const meta = {
    id: buildArtifactId(identifier, conversationId, hashSource),
    project: PROJECT,
    /* Unlisted: off the gallery, the direct link still opens. */
    private: true,
    tags: cleanTags,
    files: files.map((file, index) => ({ name: file.name, field: `f${index}` })),
  };
  if (cleanTitle) {
    meta.title = cleanTitle;
  }
  return meta;
}

async function publishToArtifactd({ baseUrl, token, meta, files }) {
  const form = new FormData();
  form.append('meta', JSON.stringify(meta));
  files.forEach((file, index) => {
    const field = meta.files[index].field;
    form.append(field, new Blob([file.content], { type: 'text/plain;charset=utf-8' }), file.name);
  });
  const endpoint = `${String(baseUrl).replace(/\/+$/, '')}/api/publish`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
    signal: AbortSignal.timeout(ARTIFACTD_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`artifactd publish failed (${response.status}): ${text.slice(0, 300)}`);
  }
  let published;
  try {
    published = JSON.parse(text);
  } catch {
    throw new Error('artifactd returned a non-JSON response');
  }
  if (!published?.url) {
    throw new Error('artifactd response had no url');
  }
  return published;
}

async function conversationTags(userId, conversationId) {
  if (!userId || !conversationId) {
    return [];
  }
  try {
    const convo = await getConvo(userId, conversationId);
    return Array.isArray(convo?.tags) ? convo.tags : [];
  } catch (error) {
    logger.warn('[artifactsShare] could not read conversation tags', error);
    return [];
  }
}

router.post('/share', requireJwtAuth, async (req, res) => {
  const baseUrl = process.env.ARTIFACTD_URL?.trim();
  const token = process.env.ARTIFACTD_TOKEN?.trim();
  if (!baseUrl || !token) {
    return res.status(503).json({ error: 'artifactd is not configured on this server' });
  }

  const { title, type, content, identifier, conversationId, messageId } = req.body ?? {};
  if (typeof content !== 'string' || content.trim() === '') {
    return res.status(400).json({ error: 'content is required' });
  }
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) {
    return res.status(413).json({ error: 'artifact is too large to share' });
  }

  try {
    const userId = req.user?.id ?? req.user?._id?.toString();
    const tags = await conversationTags(userId, conversationId);
    const files = artifactFiles(type, content, title);
    const meta = buildPublishMeta({
      title,
      identifier: identifier || messageId,
      conversationId,
      tags,
      files,
      hashSource: `${title ?? ''}\n${content}`,
    });
    const published = await publishToArtifactd({ baseUrl, token, meta, files });
    return res.status(200).json({
      url: published.url,
      raw_url: published.raw_url,
      id: published.id,
      version: published.version,
      kind: published.kind,
    });
  } catch (error) {
    logger.error('[artifactsShare] failed to publish artifact', error);
    return res.status(502).json({ error: error?.message ?? 'artifactd publish failed' });
  }
});

module.exports = router;
module.exports.normalizeType = normalizeType;
module.exports.artifactFiles = artifactFiles;
module.exports.buildArtifactId = buildArtifactId;
module.exports.conversationToken = conversationToken;
module.exports.buildPublishMeta = buildPublishMeta;
module.exports.publishToArtifactd = publishToArtifactd;
module.exports.renderReactHtml = renderReactHtml;
module.exports.renderMermaidHtml = renderMermaidHtml;
module.exports.inlineUiImports = inlineUiImports;
