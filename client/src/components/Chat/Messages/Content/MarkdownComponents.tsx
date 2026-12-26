import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { markdownElements, markdownPreviewElements } from '@librechat/chat/components';
import type { MarkdownCodeBlockProps } from '@librechat/chat/react';
import { memo } from 'react';
import type { ElementType, ReactNode } from 'react';
import Mermaid, { MermaidErrorBoundary } from '~/components/Messages/Content/Mermaid';
import ProposalCard from '~/components/Messages/Content/Proposal/ProposalCard';
import SvgCard from '~/components/Messages/Content/Svg/SvgCard';
import DrawioCard from '~/components/Messages/Content/Drawio';
import CodeBlock from '~/components/Messages/Content/CodeBlock';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { setAppMarkdownSlots } from './Parts/slots';
import LogLink from './Parts/LogLink';
import { isDrawioLang } from '~/utils/drawio';

type BlockProps = Omit<MarkdownCodeBlockProps, 'executable'>;

/** A reply's code block: it can run where the user's role may run code. */
function ExecutableCodeBlock(props: BlockProps) {
  const canRunCode = useHasAccess({
    permissionType: PermissionTypes.RUN_CODE,
    permission: Permissions.USE,
  });
  return <CodeBlock {...props} allowExecution={canRunCode} />;
}

setAppMarkdownSlots({
  renderFileLink: ({ children, ...props }) => <LogLink {...props}>{children}</LogLink>,
  renderCodeBlock: ({ executable, ...props }) =>
    executable ? (
      <ExecutableCodeBlock {...props} />
    ) : (
      <CodeBlock {...props} allowExecution={false} />
    ),
  renderMermaid: ({ code, id, guarded }) =>
    guarded ? (
      <MermaidErrorBoundary code={code}>
        <Mermaid id={id}>{code}</Mermaid>
      </MermaidErrorBoundary>
    ) : (
      <Mermaid>{code}</Mermaid>
    ),
});

type FenceProps = {
  className?: string;
  children: ReactNode;
  /** The hast element; a fence's info string after the language is `node.data.meta`. */
  node?: { data?: { meta?: string | null } };
};

const fenceText = (children: ReactNode): string =>
  Array.isArray(children)
    ? children.map((child) => String(child ?? '')).join('')
    : String(children ?? '');

/** The words of a fence whose children the highlighter may have split into spans. */
const nodeText = (node: ReactNode): string => {
  if (node == null || typeof node === 'boolean') {
    return '';
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(nodeText).join('');
  }
  const props = (node as { props?: { children?: ReactNode } }).props;
  return props ? nodeText(props.children) : '';
};

/** draw.io, proposal and svg fences are cards of this app; every other fence is the package's. */
function withFenceCards(Base: ElementType, name: string): ElementType {
  const Fence = memo(function Fence(props: FenceProps) {
    const lang = /language-(\w+)/.exec(props.className ?? '')?.[1];
    if (isDrawioLang(lang)) {
      return <DrawioCard xml={fenceText(props.children)} />;
    }
    if (lang === 'proposal') {
      return <ProposalCard text={fenceText(props.children)} meta={props.node?.data?.meta ?? null} />;
    }
    if (lang === 'svg') {
      return <SvgCard source={nodeText(props.children).replace(/\n$/, '')} />;
    }
    return <Base {...props} />;
  });
  Fence.displayName = name;
  return Fence;
}

/** The chat package's markdown elements, named as this app's renderers import them. Importing
 *  them from here is what registers the slots above. */
export const code: ElementType = withFenceCards(markdownElements.code, 'MarkdownCode');
export const codeNoExecution: ElementType = withFenceCards(
  markdownPreviewElements.code,
  'MarkdownCodeNoExecution',
);
export const a: ElementType = markdownElements.a;
export const p: ElementType = markdownElements.p;
export const img: ElementType = markdownElements.img;
export const table: ElementType = markdownElements.table;
export const ul: ElementType = markdownElements.ul;
export const ol: ElementType = markdownElements.ol;
export const h1: ElementType = markdownElements.h1;
export const h2: ElementType = markdownElements.h2;
export const h3: ElementType = markdownElements.h3;
export const h4: ElementType = markdownElements.h4;
export const h5: ElementType = markdownElements.h5;
export const h6: ElementType = markdownElements.h6;
export const blockquote: ElementType = markdownElements.blockquote;
