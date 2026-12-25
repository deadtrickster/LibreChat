import { memo, useMemo } from 'react';
import type { ElementType, ReactNode } from 'react';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import ReactMarkdown from 'react-markdown';
import type { Plugin, PluggableList } from 'unified';
import {
  codeNoExecution,
  p,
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
} from '~/components/Chat/Messages/Content/MarkdownComponents';
import { toRehypePlugins, useRehypeModules } from '~/components/Chat/Messages/Content/rehype';
import MarkdownErrorBoundary from '~/components/Chat/Messages/Content/MarkdownErrorBoundary';
import { CodeBlockProvider, ArtifactProvider } from '~/Providers';
import remarkRoom from './remarkRoom';

/** A link out of a room opens beside the chat and tells the far end nothing about it. */
function RoomLink({ href, children }: { href?: string; children?: ReactNode }) {
  const safe = href != null && /^(https?:|mailto:)/i.test(href) ? href : undefined;
  if (safe == null) {
    return <span>{children}</span>;
  }
  return (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="break-words underline underline-offset-2"
    >
      {children}
    </a>
  );
}

/** An image a line links by address: drawn lazily, no referrer, never wider than the column. */
function RoomImage({ src, alt }: { src?: string; alt?: string }) {
  if (src == null || !/^https?:/i.test(src)) {
    return alt ? <span>{alt}</span> : null;
  }
  return (
    <img
      src={src}
      alt={alt ?? ''}
      loading="lazy"
      referrerPolicy="no-referrer"
      className="max-h-64 max-w-full rounded-lg"
    />
  );
}

/**
 * A room line in the chat view's markdown: the same paragraphs, lists, tables and highlighted
 * code, with no raw HTML. `remarkRoom` adds line breaks, mentions and emoji on top.
 */
const RoomMarkdown = memo(function RoomMarkdown({
  text,
  you,
}: {
  text: string;
  /** Every handle the reader answers to, so a mention of them stands out. */
  you: string[];
}) {
  const rehypePlugins: PluggableList = toRehypePlugins(useRehypeModules(text));
  const youKey = you.join('\n');
  const remarkPlugins = useMemo<PluggableList>(
    () => [
      remarkGfm,
      [remarkMath, { singleDollarTextMath: false }],
      [remarkRoom as unknown as Plugin, { you: youKey.split('\n') }],
    ],
    [youKey],
  );
  return (
    <MarkdownErrorBoundary content={text} codeExecution={false}>
      <ArtifactProvider>
        <CodeBlockProvider>
          <ReactMarkdown
            /** @ts-ignore unified's PluggableList is not react-markdown's copy of it */
            remarkPlugins={remarkPlugins}
            /** @ts-ignore */
            rehypePlugins={rehypePlugins}
            components={
              {
                code: codeNoExecution,
                a: RoomLink,
                img: RoomImage,
                p,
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
              } as { [nodeType: string]: ElementType }
            }
          >
            {text}
          </ReactMarkdown>
        </CodeBlockProvider>
      </ArtifactProvider>
    </MarkdownErrorBoundary>
  );
});

export default RoomMarkdown;
