import remarkDirective from 'remark-directive';
import { rehypeList, replyRemark, markdownElements } from '@librechat/chat/components';
import type { MarkdownBlocksProps } from '@librechat/chat/components';
import type { MarkdownExtensions } from '@librechat/chat/react';
import type { ElementType } from 'react';
import type { RehypeModules } from './rehype';
import {
  mcpUIResourcePlugin,
  MCPUIResource,
  MCPUIResourceCarousel,
} from '~/components/MCPUIResource';
import { Citation, CompositeCitation, HighlightedText } from '~/components/Web/Citation';
import { Artifact, artifactPlugin } from '~/components/Artifacts/Artifact';
import { setAppMarkdownExtensions } from './Parts/slots';
import { unicodeCitation } from '~/components/Web';
import { remarkLibrary } from '~/components/Library/remarkLibrary';
import VerdictBadge from '~/components/Library/VerdictBadge';
import CiteChip from '~/components/Library/CiteChip';
import { toRehypePlugins } from './rehype';

/**
 * What this app adds to a reply's markdown: artifacts (and the directive syntax they are written
 * in), citations and embedded MCP resources. Built on first use and kept: the artifact, citation
 * and resource modules import one another in a cycle (through the parts that render markdown), so
 * reading them while this module loads throws under native ESM.
 */
/**
 * `latexParsing` (the user setting) gates only the ambiguous single-dollar syntax; the
 * unambiguous `$$`, `\(...\)`, and `\[...\]` delimiters always parse via `remark-math`
 * (aliased to `micromark-extension-llm-math` in vite and jest config).
 */
export const getRemarkPlugins = (latexParsing = true): PluggableList => [
  remarkApproxTilde,
  supersub,
  remarkGfm,
  remarkDirective,
  artifactPlugin,
  [remarkMath, { singleDollarTextMath: false }],
  ...(latexParsing ? [remarkSingleDollarMath] : []),
  unicodeCitation,
  remarkLibrary,
  mcpUIResourcePlugin,
];

setAppMarkdownExtensions(getMarkdownExtensions);

/**
 * The reply renderer's pipeline, as the chat package composes it from its own plugins and this
 * app's additions. Specs and benchmarks render with these so they run what a reply runs.
 */
export const getRemarkPlugins = (latexParsing = true): Plugins =>
  replyRemark(latexParsing, getMarkdownExtensions().remarkPlugins);

/** Includes bare line breaks even before KaTeX or highlight.js loads. */
export const getRehypePlugins = (modules: RehypeModules | null): Plugins => rehypeList(modules);

export const getMarkdownComponents = (): { [nodeType: string]: ElementType } => ({
  code,
  a,
  p,
  img,
  table,
  ul,
  ol,
  h1,
  h2,
  h3,
  h4,
  h5,
  h6,
  blockquote,
  artifact: Artifact,
  citation: Citation,
  'highlighted-text': HighlightedText,
  'composite-citation': CompositeCitation,
  'mcp-ui-resource': MCPUIResource,
  'mcp-ui-carousel': MCPUIResourceCarousel,
  'library-cite': CiteChip,
  'library-verdict': VerdictBadge,
});
